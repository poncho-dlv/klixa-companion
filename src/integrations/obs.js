import OBSWebSocket, { EventSubscription, OBSWebSocketError } from 'obs-websocket-js';
import { createLogger } from '../logger.js';
import { t } from '../i18n/core.js';
import { userError } from '../public-error.js';
import { positiveOr } from '../bounds.js';
import { optionalString, requiredString } from '../payload.js';
import { createRegieCommands } from './obs-regie.js';
import { listObsMicrophoneInputs, obsMicrophoneDevice } from '../captions/microphone.js';
import { createKlixaCameraSwitch } from './obs-klixa-camera.js';
import { createAudioMeter } from './obs-audio.js';
import { createMicrophoneWatch } from './obs-microphone.js';

const log = createLogger('obs');

// Paramètres d'URL où peut vivre le token overlay (ordre de préférence).
const TOKEN_PARAMS = ['wsToken', 'overlayToken', 'token'];

// Manipulation d'URL (pures + testées)
export function extractToken(rawUrl) {
  try {
    const u = new URL(rawUrl);
    for (const p of TOKEN_PARAMS) {
      if (u.searchParams.has(p)) return u.searchParams.get(p);
    }
  } catch { /* URL non standard */ }
  return '';
}

export function setToken(rawUrl, token) {
  try {
    const u = new URL(rawUrl);
    const existing = TOKEN_PARAMS.find((p) => u.searchParams.has(p));
    u.searchParams.set(existing || 'wsToken', token);
    return u.toString();
  } catch {
    return rawUrl;
  }
}

export function urlMatchesBase(rawUrl, base) {
  if (!base) return false;
  try {
    const current = new URL(rawUrl);
    const expected = new URL(base);
    if (current.origin !== expected.origin) return false;

    const basePath = expected.pathname.replace(/\/+$/, '');
    if (!basePath) return true;
    return current.pathname === basePath || current.pathname.startsWith(`${basePath}/`);
  } catch {
    return false;
  }
}

// Décide quoi faire de l'URL d'une source navigateur (pur + testé) :
//  - 'skip'   : URL hors origine overlay, ne pas toucher
//  - 'ok'     : déjà le bon token, rien à faire
//  - 'update' : réécrire avec l'URL renvoyée
export function resolveOverlayUrlUpdate(currentUrl, base, token) {
  if (!currentUrl || !urlMatchesBase(currentUrl, base)) return { action: 'skip', url: currentUrl };
  if (extractToken(currentUrl) === token) return { action: 'ok', url: currentUrl };
  return { action: 'update', url: setToken(currentUrl, token) };
}

// Identifiant d'overlay Klixa d'une source navigateur : premier segment du chemin, en minuscules
// (`https://overlays.klixa.live/Alerts/?wsToken=…` → `alerts`). Jamais l'URL ni le token : ils ne
// quittent pas le compagnon (la commande obs.get-scene-items ne renvoie que cet identifiant).
export function overlayIdFromUrl(rawUrl, base) {
  if (!urlMatchesBase(rawUrl, base)) return '';
  try {
    const basePath = new URL(base).pathname.replace(/\/+$/, '');
    const rest = new URL(rawUrl).pathname.slice(basePath.length);
    const id = rest.split('/').filter(Boolean)[0] || '';
    return /^[A-Za-z0-9_-]{1,40}$/.test(id) ? id.toLowerCase() : '';
  } catch {
    return '';
  }
}

const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

/**
 * Forme de la réponse `obs.get-scene-items` (pure + testée) à partir des réponses brutes d'obs-websocket.
 * @param {{ sceneName: string, canvas: {baseWidth:number, baseHeight:number}, items: object[], inputs: Record<string, object> }} raw
 *   `items` = GetSceneItemList ; `inputs` = sourceName → inputSettings des sources navigateur.
 * @param {string} overlayBase  Origine overlay Klixa (identifie les sources navigateur Klixa).
 */
export function buildSceneItems({ sceneName, canvas, items, inputs }, overlayBase) {
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    const sourceName = String(item?.sourceName || '');
    if (!sourceName) continue;
    const t = item.sceneItemTransform || {};
    const settings = inputs?.[sourceName] || null;
    const isBrowser = item.inputKind === 'browser_source';
    const overlay = isBrowser && settings ? overlayIdFromUrl(String(settings.url || ''), overlayBase) : '';
    out.push({
      sourceName,
      sceneItemId: num(item.sceneItemId),
      enabled: item.sceneItemEnabled !== false,
      kind: overlay ? 'overlay' : isBrowser ? 'browser' : 'other',
      ...(overlay ? { overlay } : {}),
      isGroup: item.isGroup === true,
      sourceWidth: num(t.sourceWidth, num(settings?.width)),
      sourceHeight: num(t.sourceHeight, num(settings?.height)),
      transform: {
        positionX: num(t.positionX), positionY: num(t.positionY),
        scaleX: num(t.scaleX, 1), scaleY: num(t.scaleY, 1),
        rotation: num(t.rotation),
        alignment: num(t.alignment, 5),
        cropLeft: num(t.cropLeft), cropRight: num(t.cropRight), cropTop: num(t.cropTop), cropBottom: num(t.cropBottom),
        width: num(t.width), height: num(t.height),
        boundsType: String(t.boundsType || 'OBS_BOUNDS_NONE')
      }
    });
  }
  return { canvas: { width: num(canvas?.baseWidth), height: num(canvas?.baseHeight) }, currentScene: String(sceneName || ''), items: out };
}

const BOUNDS_NONE = 'OBS_BOUNDS_NONE';
// Events demandés à OBS : SceneItemTransformChanged est un event « haut volume », absent de `All`,
// à demander explicitement.
// Au-delà, les micros d'OBS ne sont pas proposés aux sous-titres.
const MAX_OBS_MICROPHONES = 8;
const BASE_SUBSCRIPTIONS = EventSubscription.All | EventSubscription.SceneItemTransformChanged;
// Délai max d'une requête obs-websocket (le serveur Klixa abandonne la commande à 8 s).
const REQUEST_TIMEOUT_MS = 5000;

/**
 * Transformation d'un élément enfant (dans un groupe ou une scène imbriquée) ramenée dans le repère
 * du parent (pure + testée). `GetSceneItemList` ne liste que le premier niveau : sans cette
 * composition, un overlay rangé dans un groupe « Overlays » serait invisible pour Klixa.
 * Le repère local d'un groupe a pour origine son coin haut-gauche (OBS recale les enfants), celui
 * d'une scène imbriquée est son canevas : dans les deux cas, un point local (x, y) va dans le repère
 * du parent par « coin visible + (local − rognage) × échelle ». L'ancrage (`alignment`) et le
 * rognage de l'enfant restent valables tels quels (application affine sans rotation).
 * Parent tourné ou avec cadre englobant : composition non supportée, l'enfant hérite de la rotation
 * ou du cadre du parent pour que Klixa l'écarte plutôt que de le mal placer.
 * @param {object} parent  sceneItemTransform brut du groupe / de la scène imbriquée
 * @param {object} child   sceneItemTransform brut de l'enfant
 * @returns {object} sceneItemTransform de l'enfant dans le repère du parent
 */
export function composeSceneItemTransform(parent = {}, child = {}) {
  const p = {
    positionX: num(parent.positionX), positionY: num(parent.positionY),
    scaleX: num(parent.scaleX, 1), scaleY: num(parent.scaleY, 1),
    rotation: num(parent.rotation), alignment: num(parent.alignment, 5),
    cropLeft: num(parent.cropLeft), cropRight: num(parent.cropRight),
    cropTop: num(parent.cropTop), cropBottom: num(parent.cropBottom),
    sourceWidth: num(parent.sourceWidth), sourceHeight: num(parent.sourceHeight),
    boundsType: String(parent.boundsType || BOUNDS_NONE)
  };
  const childRotation = num(child.rotation);
  if (p.rotation !== 0 || p.boundsType !== BOUNDS_NONE) {
    return {
      ...child,
      rotation: (p.rotation + childRotation) % 360 || p.rotation || childRotation,
      boundsType: p.boundsType !== BOUNDS_NONE ? p.boundsType : String(child.boundsType || BOUNDS_NONE)
    };
  }
  const width = (p.sourceWidth - p.cropLeft - p.cropRight) * p.scaleX;
  const height = (p.sourceHeight - p.cropTop - p.cropBottom) * p.scaleY;
  // `alignment` = point d'ancrage de `position` (bits OBS : gauche 1, droite 2, haut 4, bas 8 ; aucun = centre).
  const left = p.positionX - (p.alignment & 1 ? 0 : p.alignment & 2 ? width : width / 2);
  const top = p.positionY - (p.alignment & 4 ? 0 : p.alignment & 8 ? height : height / 2);
  return {
    ...child,
    positionX: left + (num(child.positionX) - p.cropLeft) * p.scaleX,
    positionY: top + (num(child.positionY) - p.cropTop) * p.scaleY,
    scaleX: num(child.scaleX, 1) * p.scaleX,
    scaleY: num(child.scaleY, 1) * p.scaleY,
    width: num(child.width) * p.scaleX,
    height: num(child.height) * p.scaleY
  };
}

// Bornes de la descente dans les groupes / scènes imbriquées (une scène ne peut pas se contenir
// elle-même dans OBS, mais on reste défensif) ; 200 = plafond lu par Klixa (mascot-obs-layout).
const MAX_SCENE_DEPTH = 4;
const MAX_SCENE_ITEMS = 200;

/**
 * Éléments de la scène `sceneName` à plat : chaque groupe ou scène imbriquée est suivi de ses
 * enfants, transformations composées dans le repère du canevas et visibilité héritée du parent.
 * @param {(type: string, data?: object) => Promise<any>} call  appel obs-websocket (borné)
 * @param {string} sceneName
 */
async function collectSceneItems(call, sceneName) {
  const out = [];
  const visit = async (items, parent, depth, visited) => {
    for (const item of Array.isArray(items) ? items : []) {
      if (out.length >= MAX_SCENE_ITEMS) return;
      const flat = parent
        ? {
          ...item,
          sceneItemEnabled: parent.sceneItemEnabled !== false && item?.sceneItemEnabled !== false,
          sceneItemTransform: composeSceneItemTransform(parent.sceneItemTransform, item?.sceneItemTransform)
        }
        : item;
      out.push(flat);

      const name = String(item?.sourceName || '');
      const isGroup = item?.isGroup === true;
      const isScene = !isGroup && item?.sourceType === 'OBS_SOURCE_TYPE_SCENE';
      if (!name || (!isGroup && !isScene) || depth >= MAX_SCENE_DEPTH || visited.has(name)) continue;
      let children;
      try {
        ({ sceneItems: children } = await call(isGroup ? 'GetGroupSceneItemList' : 'GetSceneItemList', { sceneName: name }));
      } catch { continue; } // groupe/scène illisible : ses enfants restent inconnus, le reste est renvoyé
      await visit(children, flat, depth + 1, new Set([...visited, name]));
    }
  };
  const { sceneItems } = await call('GetSceneItemList', { sceneName });
  await visit(sceneItems, null, 0, new Set([sceneName]));
  return out;
}

/**
 * Intégration OBS NATIVE (obs-websocket) : le compagnon parle directement à OBS sur
 * le LAN. Remplace l'action Streamer.bot ObsSyncOverlayToken.cs ET la souscription SB
 * aux events de scène/stream. Deux sens :
 *  - commande `obs.sync-overlay-token` (cloud vers compagnon) : réécrit le token overlay
 *    dans les URLs des sources navigateur OBS.
 *  - events `Obs.SceneChanged` / `Obs.StreamingStarted|Stopped` (compagnon vers cloud).
 */
export function createObsIntegration(obsConfig = {}, { emitEvent } = {}) {
  const obs = new OBSWebSocket();
  const url = obsConfig.url || 'ws://127.0.0.1:4455';
  const requestTimeoutMs = positiveOr(obsConfig.requestTimeoutMs, REQUEST_TIMEOUT_MS);
  const reconnectDelayMs = positiveOr(obsConfig.reconnectDelayMs, 5000);
  let connected = false;
  let stopped = false;
  let reconnectTimer = null;
  // Anti-spam : si OBS est hors ligne, on tente toutes les 5 s. On logge la perte UNE fois,
  // puis silence jusqu'au retour (connect() réussi remet le flag à zéro).
  let loggedOffline = false;
  // Révision de l'état vu par la Régie de Klixa : change à chaque modification faite dans OBS (ou
  // reconnexion). La page ne relit l'état complet que lorsqu'elle bouge.
  const revisionPrefix = Date.now().toString(36);
  let revision = 0;
  const bumpRevision = () => { revision += 1; };
  const getRevision = () => `${revisionPrefix}.${revision}`;

  function scheduleReconnect() {
    if (stopped || reconnectTimer) return;
    reconnectTimer = setTimeout(() => { reconnectTimer = null; connect(); }, reconnectDelayMs);
  }

  // Si OBS est hors ligne avec un pare-feu qui « drop » les paquets, obs.connect() peut rester
  // bloqué ~2 min (timeout TCP de l'OS) avant d'échouer, ce qui fige la reconnexion et
  // empêche de détecter le lancement d'OBS. On borne donc l'attente à 10 s puis on coupe.
  function connectWithTimeout() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        obs.disconnect().catch(() => {});
        reject(userError(t('errors.obsConnectTimeout')));
      }, 10000);
      obs.connect(url, obsConfig.password || undefined, { eventSubscriptions: BASE_SUBSCRIPTIONS })
        .then(() => { clearTimeout(timer); resolve(); })
        .catch((err) => { clearTimeout(timer); reject(err); });
    });
  }

  async function connect() {
    if (stopped || connected) return;
    try {
      await connectWithTimeout();
      connected = true;
      loggedOffline = false;
      bumpRevision();
      log.info('Connecté à OBS', { url });
      audioMeter.connected();
      microphoneWatch.connected();
      obsConfig.onConnected?.();
    } catch (err) {
      connected = false;
      if (!loggedOffline) {
        loggedOffline = true;
        log.warn('Connexion OBS indisponible (nouvelle tentative toutes les 5 s)', err.message);
      }
      scheduleReconnect();
    }
  }

  obs.on('ConnectionClosed', () => {
    connected = false;
    audioMeter.disconnected();
    microphoneWatch.disconnected();
    if (!stopped) {
      if (!loggedOffline) {
        loggedOffline = true;
        log.warn('Connexion OBS fermée (reconnexion auto)');
      }
      scheduleReconnect();
    }
  });

  obs.on('CurrentProgramSceneChanged', ({ sceneName }) => {
    emitEvent?.({ event: { source: 'Obs', type: 'SceneChanged' }, data: { scene: { sceneName } } });
  });

  obs.on('StreamStateChanged', ({ outputActive }) => {
    emitEvent?.({
      event: { source: 'Obs', type: outputActive ? 'StreamingStarted' : 'StreamingStopped' },
      data: {}
    });
  });

  // Disposition de la scène modifiée (élément activé/masqué, déplacé, redimensionné) : notification
  // minimale, anti-rafale (un glisser-déposer dans OBS émet des dizaines d'events) ; le serveur relit
  // alors obs.get-scene-items. Aucun contenu de scène ne transite dans l'event.
  let itemsTimer = null;
  function notifySceneItemsChanged() {
    clearTimeout(itemsTimer);
    itemsTimer = setTimeout(() => {
      emitEvent?.({ event: { source: 'Obs', type: 'SceneItemsChanged' }, data: {} });
    }, 400);
  }
  obs.on('SceneItemEnableStateChanged', notifySceneItemsChanged);
  obs.on('SceneItemTransformChanged', notifySceneItemsChanged);
  obs.on('SceneItemCreated', notifySceneItemsChanged);
  obs.on('SceneItemRemoved', notifySceneItemsChanged);

  for (const eventType of [
    'CurrentProgramSceneChanged', 'SceneItemEnableStateChanged', 'SceneItemCreated', 'SceneItemRemoved',
    'SceneItemListReindexed', 'SourceFilterEnableStateChanged', 'SourceFilterCreated', 'SourceFilterRemoved',
    'SourceFilterNameChanged', 'InputMuteStateChanged', 'InputVolumeChanged', 'InputNameChanged',
    'InputCreated', 'InputRemoved', 'SceneNameChanged'
  ]) obs.on(eventType, bumpRevision);
  // « Contrôler l'audio via OBS » / « Capturer l'audio » cochés ou décochés (obs-websocket ≥ 5.4) :
  // la source entre ou sort du mixeur. Seulement ce changement : une source texte réécrite par un
  // script chaque seconde ne doit pas faire relire tout l'état.
  const audioSettingByInput = new Map();
  obs.on('InputSettingsChanged', ({ inputName, inputSettings } = {}) => {
    const on = inputSettings?.reroute_audio === true || inputSettings?.capture_audio === true;
    if ((audioSettingByInput.get(inputName) ?? false) === on) return;
    audioSettingByInput.set(inputName, on);
    bumpRevision();
  });

  // obs.call d'obs-websocket-js n'a ni délai ni rejet à la fermeture : si OBS se ferme pendant la
  // requête, son écouteur de réponse est retiré (cleanup) et la promesse ne se règle JAMAIS ; si OBS
  // se fige en restant connecté, idem. Toute requête passe donc par ce helper, qui rejette à
  // l'expiration du délai ou dès la fermeture de la connexion.
  function call(requestType, requestData) {
    return new Promise((resolve, reject) => {
      let timer = null;
      const onClosed = () => settle(userError(t('errors.obsConnectionLost', { request: requestType })));
      function settle(err, result) {
        clearTimeout(timer);
        obs.off('ConnectionClosed', onClosed);
        if (err) reject(err); else resolve(result);
      }
      timer = setTimeout(
        () => settle(userError(t('errors.obsRequestTimeout', { request: requestType, seconds: requestTimeoutMs / 1000 }))),
        requestTimeoutMs
      );
      obs.once('ConnectionClosed', onClosed);
      // Une requête refusée par OBS porte son commentaire (« source introuvable »...) : utile au streamer.
      obs.call(requestType, requestData).then(
        (result) => settle(null, result),
        (err) => settle(err instanceof OBSWebSocketError ? userError(err.message, 'OBS_REQUEST_FAILED') : err)
      );
    });
  }


  // obs.sync-overlay-token — réécrit le token overlay dans les sources navigateur OBS
  // dont l'URL est sur l'origine de `overlayBase` (et sous son chemin, cf. urlMatchesBase).
  async function syncOverlayToken(payload = {}) {
    if (!connected) throw userError(t('errors.obsNotConnected'));

    const token = requiredString(payload, 'overlayToken', t('errors.obsMissingOverlayToken'));
    const base = requiredString(payload, 'overlayBase', t('errors.obsMissingOverlayBase'));

    // GetInputList renvoie TOUTES les sources connues d'OBS, quel que soit leur
    // canevas/scène (y compris les sources non placées dans une scène). On ne parcourt
    // donc plus les scènes horizontales classiques (GetSceneList), qui rataient les
    // sources navigateur d'Aitum Vertical : celles-ci vivent sur un canevas séparé,
    // absent de GetSceneList, mais bien présentes ici comme inputs `browser_source`.
    const { inputs } = await call('GetInputList');
    let updated = 0;
    let alreadyOk = 0;
    let scanned = 0;

    for (const input of inputs || []) {
      const inputName = input?.inputName;
      if (!inputName || input?.inputKind !== 'browser_source') continue;
      scanned++;

      let inputSettings;
      try { ({ inputSettings } = await call('GetInputSettings', { inputName })); }
      catch { continue; }

      const decision = resolveOverlayUrlUpdate(inputSettings?.url || '', base, token);
      if (decision.action === 'ok') { alreadyOk++; continue; }
      if (decision.action !== 'update') continue;

      await call('SetInputSettings', { inputName, inputSettings: { url: decision.url } });
      updated++;
    }

    log.info('Sync token overlay terminé', { updated, alreadyOk, sources: scanned });
    return { updated, alreadyOk, sources: scanned };
  }

  // obs.get-scenes — liste les scènes du canevas programme (GetSceneList), ordonnées
  // comme dans l'UI OBS (de haut en bas : GetSceneList renvoie les sceneIndex croissants,
  // 0 = bas de liste), + la scène courante. Consommé par la page admin « Écran
  // dynamique » (mapping entre scène et titre/étapes).
  async function getScenes() {
    if (!connected) throw userError(t('errors.obsNotConnected'));

    const { scenes, currentProgramSceneName } = await call('GetSceneList');
    const names = (scenes || [])
      .slice()
      .sort((a, b) => (b?.sceneIndex ?? 0) - (a?.sceneIndex ?? 0))
      .map((s) => s?.sceneName)
      .filter(Boolean);

    return { scenes: names, currentScene: currentProgramSceneName || '' };
  }

  // obs.set-scene — bascule la scène active (canevas programme), consommé par la page
  // admin « Régie » (server/routers/obs.js, POST /api/obs/regie/switch). Le serveur a
  // déjà validé la scène contre sa whitelist ; ici on ne fait que transmettre à OBS.
  async function setScene(payload = {}) {
    if (!connected) throw userError(t('errors.obsNotConnected'));

    const sceneName = requiredString(payload, 'sceneName', t('errors.obsMissingSceneName'));

    await call('SetCurrentProgramScene', { sceneName });
    return { sceneName };
  }

  // obs.get-sources — liste des sources filtrables (inputs + scènes, un filtre OBS
  // pouvant être posé sur l'un ou l'autre), consommée par la page admin
  // « Automatisations » pour le picker source→filtre de l'action `obsFilter`.
  // GetInputList ne renvoie PAS les scènes (contrairement à syncOverlayToken qui n'en
  // a pas besoin, limité aux browser_source) — on fusionne donc avec GetSceneList.
  async function getSources() {
    if (!connected) throw userError(t('errors.obsNotConnected'));

    const [{ inputs }, { scenes }] = await Promise.all([
      call('GetInputList'),
      call('GetSceneList')
    ]);

    const kinds = new Map();
    for (const input of inputs || []) { if (input?.inputName) kinds.set(input.inputName, String(input.inputKind || '')); }
    for (const scene of scenes || []) { if (scene?.sceneName && !kinds.has(scene.sceneName)) kinds.set(scene.sceneName, 'scene'); }

    const names = [...kinds.keys()].sort((a, b) => a.localeCompare(b));
    // `items` (nom + type) sert aux réglages de la Régie ; `sources` reste pour les clients plus anciens.
    return { sources: names, items: names.map((name) => ({ name, kind: kinds.get(name) })) };
  }

  // obs.get-source-filters — liste des filtres posés sur une source précise (nom +
  // état actuel), consommée par le même picker pour peupler le combobox filtre une
  // fois la source choisie.
  async function getSourceFilters(payload = {}) {
    if (!connected) throw userError(t('errors.obsNotConnected'));

    const sourceName = requiredString(payload, 'sourceName', t('errors.obsMissingSourceName'));

    const { filters } = await call('GetSourceFilterList', { sourceName });
    return {
      filters: (filters || []).map((filter) => ({
        name: filter?.filterName || '',
        enabled: filter?.filterEnabled !== false,
        kind: filter?.filterKind || ''
      })).filter((filter) => filter.name)
    };
  }

  // obs.set-source-filter-enabled — active/désactive un filtre d'une source, consommé
  // par l'action `obsFilter` de la page « Automatisations » (server/automations-service.js).
  async function setSourceFilterEnabled(payload = {}) {
    if (!connected) throw userError(t('errors.obsNotConnected'));

    const sourceName = requiredString(payload, 'sourceName', t('errors.obsMissingSourceName'));

    const filterName = requiredString(payload, 'filterName', t('errors.obsMissingFilterName'));

    const filterEnabled = payload.enabled !== false;
    await call('SetSourceFilterEnabled', { sourceName, filterName, filterEnabled });
    return { sourceName, filterName, enabled: filterEnabled };
  }

  // obs.get-scene-items — éléments de la scène programme courante avec leur transformation, pour que
  // Klixa place la mascotte dans le repère commun du canevas (docs/mascot-movement-plan.md, étape 3).
  // Les URLs des sources navigateur (qui portent le token overlay) ne sont JAMAIS renvoyées : seul
  // l'identifiant d'overlay déduit de l'URL l'est (cf. overlayIdFromUrl).
  async function getSceneItems(payload = {}) {
    if (!connected) throw userError(t('errors.obsNotConnected'));

    const overlayBase = optionalString(payload, 'overlayBase');
    const [{ sceneName }, canvas] = await Promise.all([
      call('GetCurrentProgramScene'),
      call('GetVideoSettings')
    ]);
    // Groupes et scènes imbriquées dépliés (overlays rangés dans un groupe « Overlays », etc.).
    const sceneItems = await collectSceneItems(call, sceneName);

    const inputs = {};
    await Promise.all([...new Set(sceneItems
      .filter((item) => item?.inputKind === 'browser_source' && item.sourceName)
      .map((item) => item.sourceName))]
      .map(async (sourceName) => {
        try {
          const { inputSettings } = await call('GetInputSettings', { inputName: sourceName });
          inputs[sourceName] = inputSettings;
        } catch { /* source illisible : traitée comme navigateur non Klixa */ }
      }));

    return buildSceneItems({ sceneName, canvas, items: sceneItems, inputs }, overlayBase);
  }

  // obs.get-microphones — micros réglés dans OBS (périphérique et coupure de chacun), pour le micro
  // par défaut des sous-titres et la source dont la coupure les met en pause. Réservé au compagnon
  // lui-même (portée locale) : le nom d'un périphérique du PC n'a rien à faire dans le cloud.
  async function getMicrophones() {
    if (!connected) throw userError(t('errors.obsNotConnected'));

    const [special, { inputs }] = await Promise.all([call('GetSpecialInputs'), call('GetInputList')]);
    const microphones = [];
    for (const inputName of listObsMicrophoneInputs(special, inputs).slice(0, MAX_OBS_MICROPHONES)) {
      try {
        const [{ inputSettings }, { propertyItems }, { inputMuted }] = await Promise.all([
          call('GetInputSettings', { inputName }),
          call('GetInputPropertiesListPropertyItems', { inputName, propertyName: 'device_id' }),
          call('GetInputMute', { inputName })
        ]);
        microphones.push({ inputName, ...obsMicrophoneDevice(inputSettings, propertyItems), muted: inputMuted === true });
      } catch { /* source illisible : absente de la liste */ }
    }
    return { microphones };
  }

  // obs.send-caption — sous-titre natif (CEA-608) incrusté par OBS dans le flux diffusé : c'est lui
  // que le bouton « CC » du lecteur Twitch ou YouTube affiche. Réservé au compagnon lui-même.
  // OBS refuse hors diffusion.
  async function sendCaption(payload = {}) {
    if (!connected) throw userError(t('errors.obsNotConnected'));

    const captionText = requiredString(payload, 'text', t('errors.obsMissingCaptionText'));
    await call('SendStreamCaption', { captionText });
    return { sent: true };
  }

  // obs.set-klixa-camera-visible — affiche (skin actif) ou masque les sources « Klixa Camera ».
  // Réservé au compagnon : lui seul sait si des images partent.
  async function setKlixaCameraVisible(payload = {}) {
    if (!connected) throw userError(t('errors.obsNotConnected'));

    const visible = payload.visible === true;
    await klixaCamera.setVisible(visible);
    return { visible };
  }

  async function healthcheck() {
    if (!connected) throw userError(t('errors.obsNotConnected'));
    return { url, connected };
  }

  const regieCommands = createRegieCommands({ call, isConnected: () => connected, getRevision, overlayIdFromUrl });
  // Fonction déclarée plus haut que son appel : `connect()` ne tourne qu'après `start()`.
  const microphoneWatch = createMicrophoneWatch({ obs, call, onState: obsConfig.onMicrophoneState });
  const klixaCamera = createKlixaCameraSwitch({ call });
  const audioMeter = createAudioMeter({ obs, call, isConnected: () => connected, baseSubscriptions: BASE_SUBSCRIPTIONS, emitEvent });

  return {
    id: 'obs',
    commands: {
      ...regieCommands,
      ...audioMeter.commands,
      'obs.sync-overlay-token': syncOverlayToken,
      'obs.get-scenes': getScenes,
      'obs.get-scene-items': getSceneItems,
      'obs.set-scene': setScene,
      'obs.get-sources': getSources,
      'obs.get-source-filters': getSourceFilters,
      'obs.set-source-filter-enabled': setSourceFilterEnabled,
      'obs.get-microphones': getMicrophones,
      'obs.send-caption': sendCaption,
      'obs.set-klixa-camera-visible': setKlixaCameraVisible
    },
    commandScopes: { 'obs.get-microphones': 'local', 'obs.send-caption': 'local', 'obs.set-klixa-camera-visible': 'local' },
    healthcheck,
    // Appelé par le registre une fois l'intégration acceptée (jamais à la construction).
    start() { connect(); },
    stop() {
      stopped = true;
      clearTimeout(reconnectTimer);
      clearTimeout(itemsTimer);
      Promise.allSettled([klixaCamera.stop(), audioMeter.stop()]).finally(() => obs.disconnect().catch(() => {}));
    }
  };
}
