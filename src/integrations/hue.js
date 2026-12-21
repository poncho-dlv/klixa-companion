import https from 'node:https';
import net from 'node:net';
import { createLogger } from '../logger.js';
import { t } from '../i18n/core.js';
import { userError } from '../public-error.js';
import { invalidPayload } from '../payload.js';
import { clamp, createRateLimiter, forEachLightTolerant, isHexColor, mapWithConcurrency, MAX_HOLD_MS, normalizeLightIds } from './light-utils.js';
import { createLightEffectCoordinator } from './light-effects.js';

// Identifiant de lampe accepté dans un chemin CLIP v2 : un UUID, soit lettres, chiffres et
// tirets — jamais `.`, `/` ou `%` (sortir de /resource/light/<id>).
const HUE_LIGHT_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

const log = createLogger('hue');

// Défauts repris de l'ancienne action Streamer.bot HueAlert.cs (comportement identique).
const DEFAULTS = {
  brightness: 85,
  transitionMs: 350,
  durationMs: 1200
};

// Conversion couleur (pure + testée)
function gammaCorrect(value) {
  return value > 0.04045 ? Math.pow((value + 0.055) / 1.055, 2.4) : value / 12.92;
}

function round4(value) {
  return Math.round(value * 10000) / 10000;
}

// Réexportés pour compatibilité (utilisés par tests/hue.test.js et par du code qui
// importait ces utilitaires génériques depuis hue.js) — la définition canonique vit
// désormais dans light-utils.js, partagée avec les autres intégrations de lumières.
export { clamp, isHexColor, mapWithConcurrency, normalizeLightIds };

// Conversion Hex #RRGGBB vers coordonnées CIE xy (gamma sRGB), identique à HueAlert.cs.
export function hexToXy(hex) {
  const r = gammaCorrect(parseInt(hex.slice(1, 3), 16) / 255);
  const g = gammaCorrect(parseInt(hex.slice(3, 5), 16) / 255);
  const b = gammaCorrect(parseInt(hex.slice(5, 7), 16) / 255);

  const x = r * 0.664511 + g * 0.154324 + b * 0.162028;
  const y = r * 0.283881 + g * 0.668433 + b * 0.047685;
  const z = r * 0.000088 + g * 0.072310 + b * 0.986039;
  const total = x + y + z;

  if (total <= 0) return { x: 0.3127, y: 0.3290 };
  return { x: round4(x / total), y: round4(y / total) };
}

// Plage de mirek acceptée par l'API CLIP v2 (153 ≈ 6500 K, 500 = 2000 K).
const MIREK_MIN = 153;
const MIREK_MAX = 500;

// Durée de transition à envoyer au bridge : omise quand elle vaut 0. Klixa envoie 0 pour une
// lampe on/off seule (prise) — inutile pour elle, et l'omettre évite qu'un bridge refuse un
// paramètre que la ressource n'expose pas. Pur + testé.
export function dynamicsFor(transitionMs) {
  return transitionMs > 0 ? { dynamics: { duration: transitionMs } } : {};
}

// Kelvin → mirek borné à la plage Hue (pur + testé).
export function kelvinToMirek(kelvin) {
  return clamp(Math.round(1000000 / Number(kelvin)), MIREK_MIN, MIREK_MAX, 366);
}

// Type d'une lampe d'après les capacités de sa ressource `light` (API CLIP v2) — pas
// d'après la marque ni l'archétype : une prise Zigbee tierce appairée au bridge
// apparaît comme une `light` qui n'expose que `on`, avec un archétype souvent inconnu.
// `color` avant `color_temperature` : une lampe couleur expose aussi la température.
// Pur + testé.
export function classifyHueLight(light) {
  // Plage de température annoncée par le bridge (mirek_schema → Kelvin), `{}` si absente.
  const temperatureRange = () => {
    const schema = light?.color_temperature?.mirek_schema || {};
    const lowestMirek = Number(schema.mirek_minimum);
    const highestMirek = Number(schema.mirek_maximum);
    return Number.isFinite(lowestMirek) && Number.isFinite(highestMirek) && lowestMirek > 0 && highestMirek > 0
      ? { minKelvin: Math.round(1000000 / highestMirek), maxKelvin: Math.round(1000000 / lowestMirek) }
      : {};
  };

  // Une lampe couleur expose aussi sa température : on remonte sa plage RÉELLE pour que Klixa
  // propose le réglage en Kelvin (envoyé en température native, sans conversion RVB).
  if (light?.color) return { kind: 'color', ...(light.color_temperature ? temperatureRange() : {}) };

  if (light?.color_temperature) return { kind: 'tunable_white', ...temperatureRange() };

  if (light?.dimming) return { kind: 'dimmable' };
  return { kind: 'onoff' };
}

// Lampe du bridge telle que remontée à Klixa : id, nom, type (cf. classifyHueLight) et,
// pour un blanc réglable, sa plage de température. Pur + testé.
export function toBridgeLight(resource) {
  return { id: resource.id, name: resource.metadata?.name || resource.id, ...classifyHueLight(resource) };
}

// Sous-ensemble des lampes du bridge choisi dans l'assistant du compagnon — c'est ce
// que Klixa reçoit (« ne remonte que les utiles »). Les identifiants sélectionnés qui
// n'existent plus sur le bridge sont ignorés. Pur + testé.
export function selectHueLights(bridgeLights, selectedIds) {
  const selected = new Set(selectedIds);
  return bridgeLights.filter((light) => selected.has(light.id));
}

export function isPrivateBridgeIp(value) {
  const ip = String(value || '').trim();
  const version = net.isIP(ip);
  if (version === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10
      || a === 127
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168);
  }
  if (version === 6) {
    const normalized = ip.toLowerCase();
    return normalized === '::1'
      || normalized.startsWith('fc')
      || normalized.startsWith('fd')
      || /^fe[89ab]/.test(normalized);
  }
  return false;
}

function assertPrivateBridgeIp(bridgeIp) {
  if (!isPrivateBridgeIp(bridgeIp)) {
    throw userError(t('errors.hueBridgeIpMustBePrivate'));
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Client HTTP du bridge (API CLIP v2, HTTPS auto-signé)
function hueRequest(bridgeIp, bridgePort, appKey, method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = https.request(
      {
        host: String(bridgeIp).trim().replace(/\/+$/, ''),
        port: bridgePort || 443,
        path,
        method,
        // Le bridge Hue présente un certificat auto-signé, donc on ne valide pas la chaîne
        // (équivalent du ServerCertificateValidationCallback => true du C#).
        rejectUnauthorized: false,
        headers: {
          ...(appKey ? { 'hue-application-key': appKey } : {}),
          ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {})
        },
        timeout: 4000
      },
      (res) => {
        let content = '';
        res.on('data', (chunk) => { content += chunk; });
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            try { resolve(content ? JSON.parse(content) : {}); } catch { resolve(content); }
          } else {
            reject(userError(t('errors.hueHttpError', { status: res.statusCode, text: content })));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(userError(t('errors.hueTimeout'))));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

// hue.register — création d'une clé d'application (appuyer sur le bouton du bridge
// dans les ~30 s avant l'appel). API v1 sans auth. Fonction indépendante de
// createHueIntegration : appelée aussi bien par la commande `hue.register` (via
// local-server.js) que directement par le process Electron `main` (IPC `hue:register`,
// appairage déclenché depuis l'UI desktop — l'appKey résultante n'est JAMAIS envoyée
// au cloud, uniquement persistée localement par l'appelant).
export async function registerHueBridge(bridgeIp, bridgePort = 443, devicetype = 'Klixa#companion') {
  const ip = String(bridgeIp || '').trim();
  if (!ip) throw userError(t('errors.hueBridgeIpMissing'));
  assertPrivateBridgeIp(ip);

  const res = await hueRequest(ip, bridgePort, '', 'POST', '/api', { devicetype: String(devicetype || 'Klixa#companion').trim() });
  const entries = Array.isArray(res) ? res : [];

  const success = entries.find((e) => e?.success?.username);
  if (success) {
    log.info('Clé d\'application Hue créée');
    return { appKey: success.success.username };
  }

  const failure = entries.find((e) => e?.error);
  if (failure?.error?.type === 101) {
    throw userError(t('errors.huePressButton'));
  }
  throw userError(t('errors.hueUnexpectedResponse'));
}

/**
 * Intégration Philips Hue NATIVE : le compagnon parle directement au bridge sur le
 * LAN (plus de passage par Streamer.bot/HueAlert.cs/HueDiscover.cs). Les credentials
 * (IP du bridge, clé d'application) viennent EXCLUSIVEMENT de la config locale
 * (`.env` ou config desktop chiffrée) — plus aucune surcharge par le payload cloud
 * (retiré avec `allowPayloadCredentials` : le cloud ne doit structurellement plus
 * jamais pouvoir fournir une IP/clé de bridge).
 */
export function createHueIntegration(hueConfig = {}, { emitEvent, request = hueRequest, sleepFn = sleep } = {}) {
  const maxLights = Math.max(1, Math.min(200, Math.trunc(hueConfig.maxLights) || 50));
  const requestConcurrency = Math.max(1, Math.min(20, Math.trunc(hueConfig.concurrency) || 5));
  // Débit des ÉCRITURES vers le bridge, partagé par toutes les commandes de l'intégration :
  // Philips conseille ~10 commandes/s sur les lampes (le bridge sérialise l'émission Zigbee,
  // au-delà il met en file ou répond 429). Les lectures n'émettent rien en Zigbee : non limitées.
  const commandsPerSecond = Math.max(1, Math.min(50, Number(hueConfig.maxCommandsPerSecond) || 10));
  const writeLimiter = createRateLimiter({ ratePerSecond: commandsPerSecond, sleepFn });

  // Opération sur chaque lampe ; l'échec de l'une n'interrompt pas les autres.
  function eachLight(lightIds, operation) {
    return forEachLightTolerant(lightIds, requestConcurrency, operation);
  }

  // Écriture d'un état : échoue seulement si AUCUNE lampe n'a pu être écrite.
  async function writeLights(lightIds, operation) {
    const outcome = await eachLight(lightIds, operation);
    for (const { id, error } of outcome.failed) log.warn(`Commande impossible pour ${id}`, error.message);
    if (outcome.ok.length === 0 && outcome.failed.length > 0) throw outcome.failed[0].error;
    return outcome;
  }

  // Dernière durée de transition demandée par lampe : reprise par la restauration (0 pour une
  // prise on/off, qui refuserait un `dynamics`).
  const lightTransitions = new Map();
  function rememberTransition(lightIds, transitionMs) {
    for (const id of lightIds) lightTransitions.set(id, transitionMs);
  }

  // Clignotements et maintiens qui se chevauchent sur une même lampe : origine partagée,
  // restauration par le dernier effet (cf. light-effects.js).
  const effects = createLightEffectCoordinator({
    readState: (id) => readLightStateWithRetry(resolveCredentials(), id),
    restore: (id, state) => restoreLightState(resolveCredentials(), id, state, lightTransitions.get(id) ?? DEFAULTS.transitionMs),
    warn: (message, detail) => log.warn(message, detail)
  });

  function resolveCredentials() {
    const bridgeIp = String(hueConfig.bridgeIp || '').trim();
    const bridgePort = Number.parseInt(hueConfig.bridgePort, 10) || 443;
    const appKey = String(hueConfig.appKey || '').trim();
    if (!bridgeIp || !appKey) {
      throw userError(t('errors.hueNotConfigured'));
    }
    assertPrivateBridgeIp(bridgeIp);
    return { bridgeIp, bridgePort, appKey };
  }

  // Écriture sur une lampe, au débit du limiteur. `deadline` (clignotement) : si le tour de la
  // requête arrive après l'échéance, elle ne part pas (la restauration prend le relais) au
  // lieu de déborder sur le créneau de l'alerte suivante.
  async function putLight(creds, lightId, body, deadline) {
    await writeLimiter.acquire();
    if (deadline && Date.now() >= deadline) return null;
    return request(creds.bridgeIp, creds.bridgePort, creds.appKey, 'PUT', `/clip/v2/resource/light/${encodeURIComponent(lightId)}`, body);
  }

  async function setLightColor(creds, lightId, xy, brightness, transitionMs, deadline) {
    return putLight(creds, lightId, {
      on: { on: true },
      dimming: { brightness },
      color: { xy },
      dynamics: { duration: transitionMs }
    }, deadline);
  }

  // État SANS couleur : allume la lampe et n'envoie que ce qu'elle supporte (le serveur
  // ne fournit `brightness`/`kelvin` que pour les lampes qui savent les appliquer).
  async function setLightState(creds, lightId, { brightness, mirek }, transitionMs, deadline) {
    const body = { on: { on: true }, ...dynamicsFor(transitionMs) };
    if (Number.isFinite(brightness)) body.dimming = { brightness };
    if (Number.isFinite(mirek)) body.color_temperature = { mirek };
    return putLight(creds, lightId, body, deadline);
  }

  async function setLightOn(creds, lightId, on, transitionMs, deadline) {
    return putLight(creds, lightId, {
      on: { on },
      ...dynamicsFor(transitionMs)
    }, deadline);
  }

  async function readLightState(creds, lightId) {
    const res = await request(creds.bridgeIp, creds.bridgePort, creds.appKey, 'GET', `/clip/v2/resource/light/${encodeURIComponent(lightId)}`, null);
    const d = res?.data?.[0];
    if (!d) return null;
    // Une lampe couleur en blanc réglable renvoie AUSSI un `color.xy` (équivalent approché) :
    // restaurer les deux la repasserait en mode couleur, avec un blanc légèrement faux et un
    // `mirek` perdu pour la restauration suivante. `mirek_valid` dit quel mode est actif.
    const mirek = d.color_temperature?.mirek;
    const temperatureMode = d.color_temperature?.mirek_valid === true && Number.isFinite(mirek);
    return {
      on: d.on?.on,
      brightness: d.dimming?.brightness,
      xy: temperatureMode ? undefined : d.color?.xy,
      mirek: temperatureMode ? mirek : undefined,
      effect: d.effects?.status
    };
  }

  // Lecture de l'état d'origine avant un effet : retentée une fois (bridge chargé, 429/503
  // passager). Sans origine, la lampe est exclue du clignotement plutôt que de finir éteinte.
  async function readLightStateWithRetry(creds, lightId) {
    try {
      return await readLightState(creds, lightId);
    } catch (err) {
      log.warn(`Snapshot impossible pour ${lightId}, nouvel essai`, err.message);
      await sleepFn(250);
      return readLightState(creds, lightId);
    }
  }

  async function restoreLightState(creds, lightId, state, transitionMs) {
    if (!state) return;
    const body = { ...dynamicsFor(transitionMs) };
    if (typeof state.on === 'boolean') body.on = { on: state.on };
    if (Number.isFinite(state.brightness)) body.dimming = { brightness: state.brightness };
    if (state.xy) body.color = { xy: state.xy };
    if (Number.isFinite(state.mirek)) body.color_temperature = { mirek: state.mirek };
    if (state.effect && state.effect !== 'no_effect') body.effects = { effect: state.effect };
    await putLight(creds, lightId, body);
  }

  // Clignotement coloré puis restauration (mode alerte « simple »). `xy` null = lampe sans
  // couleur : la phase « allumée » applique intensité/blanc. L'origine et la restauration
  // passent par le coordinateur d'effets (clignotements/maintiens qui se chevauchent). La
  // durée court depuis la réception de la commande, et la dernière phase est coupée à
  // l'échéance : la file d'alertes du serveur réserve exactement cette durée (+ marge).
  async function blinkLights(creds, lightIds, xy, brightness, transitionMs, durationMs, mirek) {
    const endAt = Date.now() + durationMs;
    rememberTransition(lightIds, transitionMs);
    const blink = await effects.beginBlink(lightIds);
    const failed = new Set();
    try {
      const targets = lightIds.filter((id) => blink.origins.get(id));
      const skipped = lightIds.filter((id) => !blink.origins.get(id));
      for (const id of skipped) log.warn(`Clignotement ignoré pour ${id} : état d'origine illisible`);
      if (targets.length === 0) throw userError(t('errors.hueNoReachableLight'));
      // Une phase écrit chaque lampe une fois : elle dure au moins le temps que le limiteur
      // laisse passer ces N écritures, sinon les phases s'empileraient dans sa file (lampes
      // en retard sur le rythme, et clignotement qui déborde de son créneau).
      const pulseMs = Math.max(180, Math.min(450, Math.floor(durationMs / 4)), Math.ceil((targets.length * 1000) / commandsPerSecond));

      const phase = async (operation) => {
        const outcome = await eachLight(targets, operation);
        for (const { id, error } of outcome.failed) {
          if (!failed.has(id)) log.warn(`Clignotement en échec pour ${id}`, error.message);
          failed.add(id);
        }
      };
      while (Date.now() < endAt) {
        await phase((id) => (xy
          ? setLightColor(creds, id, xy, brightness, transitionMs, endAt)
          : setLightState(creds, id, { brightness, mirek }, transitionMs, endAt)));
        await sleepFn(Math.min(pulseMs, Math.max(0, endAt - Date.now())));
        if (Date.now() >= endAt) break;
        await phase((id) => setLightOn(creds, id, false, transitionMs, endAt));
        await sleepFn(Math.min(pulseMs, Math.max(0, endAt - Date.now())));
      }
      return { failed: [...failed, ...skipped] };
    } finally {
      await blink.end();
    }
  }

  // Applique un état STEADY sur `lightIds` (`write(id)` par lampe ; `state` = ce même état au
  // format de restauration). `holdMs` > 0 : maintenu ce temps puis la lampe retrouve son état
  // d'avant (origine partagée avec les autres effets en cours, cf. light-effects.js). `holdMs`
  // = 0 : état permanent, qui devient l'état à retrouver à la fin des effets en cours. Rend la
  // main dès l'état appliqué : la restauration part en arrière-plan.
  async function applyState(lightIds, holdMs, transitionMs, state, write) {
    rememberTransition(lightIds, transitionMs);
    if (!(holdMs > 0)) {
      for (const id of lightIds) effects.setPermanent(id, state);
      return writeLights(lightIds, write);
    }
    let outcome = { ok: [], failed: [] };
    await effects.hold(lightIds, holdMs, state, async () => {
      outcome = await writeLights(lightIds, write);
      return outcome.ok;
    });
    return outcome;
  }

  const failedIds = (outcome) => (outcome?.failed?.length
    ? { failed: outcome.failed.map((entry) => (typeof entry === 'string' ? entry : entry.id)) }
    : {});

  // hue.color — couleur sur les lampes ciblées. Payload : { lightIds, color, brightness,
  // transitionMs, durationMs, mode ('simple' = clignotement + restauration), holdMs (état
  // steady maintenu ce temps puis restauré) }.
  // (La gestion des scènes Hue a été retirée : recall permanent, incompatible avec des
  // alertes ponctuelles qui doivent restaurer l'état initial.)
  async function color(payload = {}) {
    const creds = resolveCredentials();

    const lightIds = normalizeLightIds(payload.lightIds ?? payload.hueLightIds);
    if (lightIds.length === 0) throw invalidPayload(t('errors.hueNoTargetLight'));
    if (lightIds.length > maxLights) throw invalidPayload(t('errors.hueTooManyLights', { count: lightIds.length, max: maxLights }));
    // Les ids CLIP v2 sont des UUID : rien d'autre ne part dans le chemin (`..` viserait une
    // autre ressource du bridge, `encodeURIComponent` le laisse passer).
    const invalidId = lightIds.find((id) => !HUE_LIGHT_ID_PATTERN.test(id));
    if (invalidId) throw invalidPayload(t('errors.hueInvalidLightId', { id: invalidId }));

    const transitionMs = clamp(payload.transitionMs ?? payload.hueTransitionMs, 0, 10000, DEFAULTS.transitionMs);

    // Extinction steady (lampe hors du thème courant, cf. resolveThemeLightColors
    // côté Klixa) : pas de couleur à valider, juste on:false — distinct du blink
    // (mode:'simple'), qui pulse puis restaure l'état d'avant l'alerte.
    // Maintien : l'état demandé ne dure que `holdMs`, puis la lampe retrouve son état d'avant.
    // Ignoré pour un clignotement (mode 'simple'), qui restaure déjà de lui-même.
    const holdMs = payload.mode || payload.hueMode ? 0 : clamp(payload.holdMs, 0, MAX_HOLD_MS, 0);

    if (payload.on === false) {
      const outcome = await applyState(lightIds, holdMs, transitionMs, { on: false }, (id) => setLightOn(creds, id, false, transitionMs));
      log.info('Lampes éteintes', { lights: lightIds.length, holdMs });
      return { lights: lightIds.length, on: false, ...failedIds(outcome) };
    }

    const hex = String(payload.color || payload.hueColor || '').trim().toUpperCase();
    const mode = String(payload.mode || payload.hueMode || '').trim().toLowerCase();
    const durationMs = clamp(payload.durationMs ?? payload.hueDurationMs, 100, 60000, DEFAULTS.durationMs);

    // Sans couleur : lampe qui n'en supporte pas (blanc réglable, intensité seule,
    // on/off). `on: true`, une température ou une impulsion (mode simple) la
    // désignent ; le serveur n'envoie `brightness`/`kelvin` que si la lampe les gère,
    // donc ils ne reçoivent AUCUN défaut ici (contrairement au chemin couleur).
    if (!hex && (payload.on === true || payload.kelvin != null || mode === 'simple')) {
      const stateBrightness = payload.brightness != null && Number.isFinite(Number(payload.brightness))
        ? clamp(payload.brightness, 1, 100, DEFAULTS.brightness)
        : undefined;
      const mirek = payload.kelvin != null && Number.isFinite(Number(payload.kelvin))
        ? kelvinToMirek(payload.kelvin)
        : undefined;

      const steadyState = { on: true, ...(Number.isFinite(stateBrightness) ? { brightness: stateBrightness } : {}), ...(Number.isFinite(mirek) ? { mirek } : {}) };
      const outcome = mode === 'simple'
        ? await blinkLights(creds, lightIds, null, stateBrightness, transitionMs, durationMs, mirek)
        : await applyState(lightIds, holdMs, transitionMs, steadyState, (id) => setLightState(creds, id, { brightness: stateBrightness, mirek }, transitionMs));

      log.info('Commande état envoyée', { lights: lightIds.length, mode: mode || 'steady' });
      return { lights: lightIds.length, on: true, ...failedIds(outcome) };
    }

    if (!isHexColor(hex)) throw invalidPayload(t('errors.hueInvalidColor', { color: hex }));

    const xy = hexToXy(hex);
    const brightness = clamp(payload.brightness ?? payload.hueBrightness, 1, 100, DEFAULTS.brightness);

    const outcome = mode === 'simple'
      ? await blinkLights(creds, lightIds, xy, brightness, transitionMs, durationMs)
      : await applyState(lightIds, holdMs, transitionMs, { on: true, brightness, xy }, (id) => setLightColor(creds, id, xy, brightness, transitionMs));

    log.info('Commande couleur envoyée', { lights: lightIds.length, color: hex, mode: mode || 'steady', holdMs });
    return { lights: lightIds.length, color: hex, ...failedIds(outcome) };
  }

  async function fetchBridgeLights() {
    const creds = resolveCredentials();
    const lightsRes = await request(creds.bridgeIp, creds.bridgePort, creds.appKey, 'GET', '/clip/v2/resource/light', null);

    return (lightsRes?.data || [])
      .filter((l) => l?.id)
      .map(toBridgeLight)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  // hue.discover — TOUTES les lampes du bridge, pour l'assistant du compagnon (choix des
  // lampes utilisées). Klixa ne s'en sert plus : il reçoit la sélection via hue.lights.
  async function discover() {
    const lights = await fetchBridgeLights();
    log.info('Découverte terminée', { lights: lights.length });
    return { lights };
  }

  // hue.lights — uniquement les lampes CHOISIES dans le compagnon, avec leur type.
  // `selectionConfigured: false` = l'utilisateur n'a encore rien choisi ici : Klixa garde
  // alors la sélection qu'il avait avant (aucune remise à zéro d'une config existante).
  async function lights() {
    if (!hueConfig.selectionConfigured) return { selectionConfigured: false, lights: [] };

    const bridgeLights = await fetchBridgeLights();
    return { selectionConfigured: true, lights: selectHueLights(bridgeLights, hueConfig.lightIds || []) };
  }

  // hue.register — conservée dans le registre de commandes pour local-server.js
  // (déclenchement manuel/scripté sur le LAN) ; le cloud ne l'appelle plus (l'IP du
  // bridge n'est jamais annoncée par Klixa). Utilise l'IP déjà en config locale si le
  // payload n'en fournit pas.
  async function register(payload = {}) {
    return registerHueBridge(payload.bridgeIp || hueConfig.bridgeIp, hueConfig.bridgePort, payload.devicetype);
  }

  // hue.status — statut d'appairage, AUCUNE IP/clé dans la réponse (consommé par
  // Klixa pour afficher « Appairé » dans le wizard, sans jamais voir le secret).
  async function status() {
    const bridgeIp = String(hueConfig.bridgeIp || '').trim();
    const appKey = String(hueConfig.appKey || '').trim();
    return {
      bridgeConfigured: Boolean(bridgeIp),
      paired: Boolean(bridgeIp && appKey),
      selectionConfigured: hueConfig.selectionConfigured === true
    };
  }

  // Prévient Klixa que la sélection a pu changer : il la relit lui-même via hue.lights
  // (rien de sensible ne transite dans la notification). Différé pour laisser
  // l'intégration s'enregistrer avant la requête de Klixa ; ignoré si la liaison cloud
  // n'est pas encore ouverte — Klixa relit alors la sélection à la connexion.
  let notifyTimer = null;
  if (hueConfig.selectionConfigured && hueConfig.appKey && typeof emitEvent === 'function') {
    notifyTimer = setTimeout(() => {
      emitEvent({ event: { source: 'Hue', type: 'LightsChanged' }, data: {} });
    }, 1000);
    notifyTimer.unref?.();
  }

  async function healthcheck() {
    const creds = resolveCredentials();
    await request(creds.bridgeIp, creds.bridgePort, creds.appKey, 'GET', '/clip/v2/resource/bridge', null);
    return { bridgeIp: creds.bridgeIp };
  }

  return {
    id: 'hue',
    commands: {
      'hue.color': color,
      'hue.discover': discover,
      'hue.lights': lights,
      'hue.register': register,
      'hue.status': status
    },
    healthcheck,
    // Les maintiens en cours sont restaurés avant de rendre la main (cf. releaseHolds), avec
    // les identifiants de CETTE instance : les lampes appartiennent au bridge d'avant.
    async stop() {
      if (notifyTimer) clearTimeout(notifyTimer);
      await effects.releaseHolds();
    }
  };
}
