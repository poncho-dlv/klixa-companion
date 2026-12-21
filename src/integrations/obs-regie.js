// Régie de Klixa : état de la scène à l'antenne (sources, filtres), mixeur audio, santé du stream,
// et les actions qui vont avec. Branché sur l'intégration OBS (obs.js) qui fournit l'appel
// obs-websocket borné (`call`), l'état de connexion et la révision.
import { t } from '../i18n/core.js';
import { userError } from '../public-error.js';
import { invalidPayload, optionalString, requiredString } from '../payload.js';

// Plafonds : une scène très chargée ne doit pas produire une réponse énorme.
const MAX_ITEMS = 150;
const MAX_AUDIO = 40;
const MAX_FILTERS = 30;
// Plage du volume acceptée par OBS (dB).
const MIN_DB = -100;
const MAX_DB = 26;

const SCENE_SOURCE_TYPE = 'OBS_SOURCE_TYPE_SCENE';

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

/**
 * Éléments d'une liste obs-websocket dans l'ordre de l'interface d'OBS (pur) : GetSceneItemList
 * renvoie l'index 0 en premier, qui est l'élément du FOND ; OBS affiche celui du dessus en haut.
 * @param {object[]} items
 * @returns {object[]}
 */
export function sortItemsTopFirst(items) {
  return (Array.isArray(items) ? items : [])
    .filter((item) => item && item.sourceName)
    .slice()
    .sort((a, b) => num(b.sceneItemIndex) - num(a.sceneItemIndex));
}

/**
 * Type affiché d'un élément de scène (pur) : `overlay` pour une source navigateur de Klixa,
 * `group`, `scene`, sinon le type d'entrée d'OBS (`dshow_input`, `image_source`…).
 * @param {object} item élément brut de GetSceneItemList
 * @param {string} overlayId id d'overlay Klixa déduit de l'URL ('' sinon)
 */
export function itemKind(item, overlayId = '') {
  if (overlayId) return 'overlay';
  if (item?.isGroup === true) return 'group';
  if (item?.sourceType === SCENE_SOURCE_TYPE) return 'scene';
  return String(item?.inputKind || 'other');
}

/**
 * Arbre plat de la scène (pur) : chaque groupe est suivi de ses enfants (`depth` 1, `parent` = nom
 * du groupe). Les scènes imbriquées restent un seul élément : leurs sources appartiennent à une
 * autre scène. Un enfant n'est pas affiché s'il est masqué OU si son groupe l'est : `enabled` garde
 * l'état propre de l'élément (celui qu'on bascule), `visible` l'état réel.
 * @param {object[]} topItems GetSceneItemList de la scène
 * @param {Record<string, object[]>} groupChildren nom du groupe → GetGroupSceneItemList
 * @param {Record<string, string>} overlays nom de source → id d'overlay Klixa
 */
export function buildRegieItems(topItems, groupChildren = {}, overlays = {}) {
  const out = [];
  for (const item of sortItemsTopFirst(topItems)) {
    if (out.length >= MAX_ITEMS) break;
    const enabled = item.sceneItemEnabled !== false;
    out.push({
      sourceName: String(item.sourceName),
      parent: '',
      depth: 0,
      enabled,
      visible: enabled,
      kind: itemKind(item, overlays[item.sourceName])
    });
    if (item.isGroup !== true) continue;
    for (const child of sortItemsTopFirst(groupChildren[item.sourceName])) {
      if (out.length >= MAX_ITEMS) break;
      const childEnabled = child.sceneItemEnabled !== false;
      out.push({
        sourceName: String(child.sourceName),
        parent: String(item.sourceName),
        depth: 1,
        enabled: childEnabled,
        visible: enabled && childEnabled,
        kind: itemKind(child, overlays[child.sourceName])
      });
    }
  }
  return out;
}

/**
 * Noms des entrées du mixeur, sans doublon (pur) : entrées audio globales d'OBS (son du bureau,
 * micros) puis les entrées de la scène, dans son ordre. Groupes et scènes n'ont pas de son.
 * @param {Record<string, string|null>} specialInputs GetSpecialInputs (desktop1, mic1…)
 * @param {{ sourceName: string, kind: string }[]} items arbre de la scène
 */
export function audioCandidates(specialInputs = {}, items = []) {
  const names = [];
  const add = (name) => {
    const value = String(name || '').trim();
    if (value && !names.includes(value)) names.push(value);
  };
  for (const key of ['desktop1', 'desktop2', 'mic1', 'mic2', 'mic3', 'mic4']) add(specialInputs?.[key]);
  for (const item of items) {
    if (item.kind !== 'group' && item.kind !== 'scene') add(item.sourceName);
  }
  return names.slice(0, MAX_AUDIO);
}

// Types d'entrée dont le son ne passe par OBS (et n'apparaît dans son mixeur) que si une case est
// cochée : « Contrôler l'audio via OBS » (navigateur), « Capturer l'audio » (fenêtre, jeu).
const AUDIO_SETTING_BY_KIND = {
  browser_source: 'reroute_audio',
  window_capture: 'capture_audio',
  game_capture: 'capture_audio'
};

/** Types d'entrée dont il faut lire les réglages pour savoir s'ils ont du son dans OBS. */
const AUDIO_SETTING_KINDS = Object.keys(AUDIO_SETTING_BY_KIND);

/**
 * L'entrée a-t-elle du son dans le mixeur d'OBS, d'après ses réglages (pur) ? GetInputSettings
 * ne renvoie que les valeurs changées : la case décochée par défaut y est absente.
 * @param {string} inputKind
 * @param {object|undefined} settings inputSettings de GetInputSettings (undefined si illisibles)
 */
export function hasMixerAudio(inputKind, settings) {
  const key = AUDIO_SETTING_BY_KIND[inputKind];
  if (!key) return true;
  return settings?.[key] === true;
}

/**
 * Débit sortant en kb/s entre deux relevés du compteur d'octets d'OBS (pur) ; null si on ne peut
 * pas le calculer (premier relevé, compteur revenu en arrière après un redémarrage du stream).
 * @param {{ bytes: number, at: number } | null} previous
 * @param {{ bytes: number, at: number }} current
 */
export function computeBitrateKbps(previous, current) {
  if (!previous) return null;
  const seconds = (current.at - previous.at) / 1000;
  const bytes = current.bytes - previous.bytes;
  if (seconds <= 0 || bytes < 0) return null;
  return Math.round((bytes * 8) / 1000 / seconds);
}

/**
 * Santé du stream renvoyée à Klixa (pur) à partir de GetStreamStatus et GetStats.
 * @param {object|null} stream GetStreamStatus (null si illisible)
 * @param {object|null} stats GetStats (null si illisible)
 * @param {number|null} bitrateKbps
 */
export function buildStreamHealth(stream, stats, bitrateKbps) {
  const active = stream?.outputActive === true;
  const total = num(stream?.outputTotalFrames);
  const skipped = num(stream?.outputSkippedFrames);
  return {
    active,
    durationMs: active ? num(stream?.outputDuration) : 0,
    bitrateKbps: active ? bitrateKbps : null,
    droppedFramesPct: active && total > 0 ? Math.round((skipped / total) * 1000) / 10 : (active ? 0 : null),
    congestion: active ? num(stream?.outputCongestion) : null,
    cpuPct: stats ? Math.round(num(stats.cpuUsage) * 10) / 10 : null,
    fps: stats ? Math.round(num(stats.activeFps)) : null
  };
}

/** Volume en dB borné à la plage d'OBS (pur) ; NaN → erreur. */
export function clampVolumeDb(value) {
  const db = Number(value);
  if (value === null || value === '' || typeof value === 'boolean' || !Number.isFinite(db)) throw invalidPayload(t('errors.obsInvalidVolume'));
  return Math.min(MAX_DB, Math.max(MIN_DB, db));
}

/**
 * Commandes de la Régie.
 * @param {object} deps
 * @param {(type: string, data?: object) => Promise<any>} deps.call appel obs-websocket borné
 * @param {() => boolean} deps.isConnected
 * @param {() => string} deps.getRevision change à chaque modification vue dans OBS
 * @param {(url: string, base: string) => string} deps.overlayIdFromUrl id d'overlay Klixa d'une URL
 */
export function createRegieCommands({ call, isConnected, getRevision, overlayIdFromUrl }) {
  // Dernier relevé du compteur d'octets du stream et débit calculé, pour mesurer sur au moins 1 s
  // même si plusieurs consoles interrogent coup sur coup.
  let lastBytes = null;

  const ensureConnected = () => {
    if (isConnected()) return;
    throw userError(t('errors.obsNotConnected'), 'OBS_NOT_CONNECTED');
  };

  async function readTree(sceneName) {
    const { sceneItems } = await call('GetSceneItemList', { sceneName });
    const groupChildren = {};
    await Promise.all((sceneItems || [])
      .filter((item) => item?.isGroup === true && item.sourceName)
      .map(async (group) => {
        try {
          ({ sceneItems: groupChildren[group.sourceName] } = await call('GetGroupSceneItemList', { sceneName: group.sourceName }));
        } catch { groupChildren[group.sourceName] = []; }
      }));
    return { sceneItems: sceneItems || [], groupChildren };
  }

  // Réglages des sources navigateur et de capture de la scène (URL d'overlay, son géré par OBS).
  // Ils ne sortent jamais du compagnon : l'URL porte le token de l'overlay.
  async function readInputSettings(rawItems) {
    const settings = {};
    const names = [...new Set(rawItems
      .filter((item) => AUDIO_SETTING_KINDS.includes(item?.inputKind))
      .map((item) => item.sourceName))];
    await Promise.all(names.map(async (inputName) => {
      try {
        ({ inputSettings: settings[inputName] } = await call('GetInputSettings', { inputName }));
      } catch { /* source illisible : traitée comme une source ordinaire, sans son */ }
    }));
    return settings;
  }

  function overlaysOf(rawItems, settings, overlayBase) {
    const overlays = {};
    if (!overlayBase) return overlays;
    for (const item of rawItems) {
      if (item?.inputKind !== 'browser_source') continue;
      const id = overlayIdFromUrl(String(settings[item.sourceName]?.url || ''), overlayBase);
      if (id) overlays[item.sourceName] = id;
    }
    return overlays;
  }

  // Le mixeur d'OBS ne montre une source de la scène que si elle est active à l'antenne (affichée,
  // et son groupe aussi) : une source masquée n'y est pas. Relu à OBS, car la même source peut être
  // à la fois masquée et affichée dans la scène ; arbre de la scène si OBS ne répond pas.
  async function activeNames(names, items) {
    const shown = new Set(items.filter((item) => item.visible).map((item) => item.sourceName));
    const active = await Promise.all(names.map(async (sourceName) => {
      try {
        const { videoActive } = await call('GetSourceActive', { sourceName });
        return videoActive === true;
      } catch {
        return shown.has(sourceName);
      }
    }));
    return names.filter((_, index) => active[index]);
  }

  async function readFilters(names) {
    const filters = {};
    await Promise.all(names.map(async (sourceName) => {
      try {
        const { filters: list } = await call('GetSourceFilterList', { sourceName });
        filters[sourceName] = (list || [])
          .filter((filter) => filter?.filterName)
          .slice(0, MAX_FILTERS)
          .map((filter) => ({ name: String(filter.filterName), enabled: filter.filterEnabled !== false }));
      } catch { filters[sourceName] = []; }
    }));
    return filters;
  }

  async function readAudio(names, kinds, globalNames) {
    const audio = await Promise.all(names.map(async (inputName) => {
      try {
        // OBS refuse ces requêtes pour une entrée sans son : elle sort alors du mixeur.
        const [{ inputMuted }, { inputVolumeDb }] = await Promise.all([
          call('GetInputMute', { inputName }),
          call('GetInputVolume', { inputName })
        ]);
        return {
          inputName,
          kind: kinds[inputName] || '',
          global: globalNames.has(inputName),
          muted: inputMuted === true,
          volumeDb: num(inputVolumeDb, MIN_DB)
        };
      } catch {
        return null;
      }
    }));
    return audio.filter(Boolean);
  }

  // obs.get-regie-state — tout ce que montre la Régie pour la scène à l'antenne.
  async function getRegieState(payload = {}) {
    ensureConnected();
    const overlayBase = optionalString(payload, 'overlayBase');
    const revision = getRevision();
    const [{ sceneName }, special, { inputs }] = await Promise.all([
      call('GetCurrentProgramScene'),
      call('GetSpecialInputs').catch(() => ({})),
      call('GetInputList').catch(() => ({ inputs: [] }))
    ]);
    const { sceneItems, groupChildren } = await readTree(sceneName);
    const rawItems = [...sceneItems, ...Object.values(groupChildren).flat()];
    const settings = await readInputSettings(rawItems);
    const items = buildRegieItems(sceneItems, groupChildren, overlaysOf(rawItems, settings, overlayBase));

    const kinds = {};
    for (const input of inputs || []) if (input?.inputName) kinds[input.inputName] = String(input.inputKind || '');

    // Comme le mixeur d'OBS : entrées globales, puis sources de la scène actives à l'antenne
    // dont le son passe par OBS.
    const globalNames = audioCandidates(special, []);
    const sceneNames = audioCandidates({}, items)
      .filter((name) => !globalNames.includes(name) && hasMixerAudio(kinds[name], settings[name]));
    const mixerNames = [...globalNames, ...await activeNames(sceneNames, items)];

    const [filters, audio] = await Promise.all([
      readFilters([...new Set(items.map((item) => item.sourceName))]),
      readAudio(mixerNames, kinds, new Set(globalNames))
    ]);

    return {
      currentScene: String(sceneName || ''),
      revision,
      items: items.map((item) => ({ ...item, filters: filters[item.sourceName] || [] })),
      audio
    };
  }

  // obs.get-regie-status — relevé léger, appelé toutes les quelques secondes par la page.
  async function getRegieStatus() {
    ensureConnected();
    const [{ sceneName }, stream, stats] = await Promise.all([
      call('GetCurrentProgramScene'),
      call('GetStreamStatus').catch(() => null),
      call('GetStats').catch(() => null)
    ]);
    let bitrate = null;
    if (stream?.outputActive) {
      const sample = { bytes: num(stream.outputBytes), at: Date.now() };
      if (lastBytes && sample.at - lastBytes.at < 1000) {
        bitrate = lastBytes.kbps;
      } else {
        bitrate = computeBitrateKbps(lastBytes, sample);
        lastBytes = { ...sample, kbps: bitrate };
      }
    } else {
      lastBytes = null;
    }
    return { currentScene: String(sceneName || ''), revision: getRevision(), health: buildStreamHealth(stream, stats, bitrate) };
  }

  // obs.set-scene-item-enabled — affiche ou masque une source de la scène (ou d'un de ses groupes).
  // Le serveur a validé la scène et la source ; ici on retrouve les éléments qui la portent.
  async function setSceneItemEnabled(payload = {}) {
    ensureConnected();
    const sceneName = requiredString(payload, 'sceneName', t('errors.obsMissingSceneName'));
    const sourceName = requiredString(payload, 'sourceName', t('errors.obsMissingSourceName'));
    const enabled = payload.enabled !== false;
    const { sceneItems, groupChildren } = await readTree(sceneName);
    const targets = [
      ...sceneItems.filter((item) => item?.sourceName === sourceName).map((item) => ({ sceneName, id: item.sceneItemId })),
      ...Object.entries(groupChildren).flatMap(([group, children]) => (children || [])
        .filter((item) => item?.sourceName === sourceName)
        .map((item) => ({ sceneName: group, id: item.sceneItemId })))
    ];
    if (!targets.length) throw userError(t('errors.obsSourceNotInScene', { source: sourceName, scene: sceneName }));
    for (const target of targets) {
      await call('SetSceneItemEnabled', { sceneName: target.sceneName, sceneItemId: num(target.id), sceneItemEnabled: enabled });
    }
    return { sceneName, sourceName, enabled };
  }

  // obs.set-input-mute — coupe ou rétablit le son d'une entrée.
  async function setInputMute(payload = {}) {
    ensureConnected();
    const inputName = requiredString(payload, 'inputName', t('errors.obsMissingInputName'));
    const muted = payload.muted === true;
    await call('SetInputMute', { inputName, inputMuted: muted });
    return { inputName, muted };
  }

  // obs.set-input-volume — règle le volume d'une entrée, en dB.
  async function setInputVolume(payload = {}) {
    ensureConnected();
    const inputName = requiredString(payload, 'inputName', t('errors.obsMissingInputName'));
    const volumeDb = clampVolumeDb(payload.volumeDb);
    await call('SetInputVolume', { inputName, inputVolumeDb: volumeDb });
    return { inputName, volumeDb };
  }

  return {
    'obs.get-regie-state': getRegieState,
    'obs.get-regie-status': getRegieStatus,
    'obs.set-scene-item-enabled': setSceneItemEnabled,
    'obs.set-input-mute': setInputMute,
    'obs.set-input-volume': setInputVolume
  };
}
