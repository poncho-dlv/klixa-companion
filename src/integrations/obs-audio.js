// Niveau sonore du micro pendant le live, pour que Klixa repère les éclats de voix (rire, cri) à
// proposer en clip. Aucun son n'est capté ni enregistré : OBS donne déjà le niveau de chaque entrée
// (event `InputVolumeMeters`), et seul un nombre par seconde quitte le PC, par lots de dix.
// Rien n'est mesuré tant que Klixa ne l'a pas demandé (`obs.set-audio-meter`), ni hors diffusion.
import { EventSubscription } from 'obs-websocket-js';
import { createLogger } from '../logger.js';

const log = createLogger('obs-audio');

/** Secondes par lot envoyé à Klixa. */
export const AUDIO_BATCH_SECONDS = 10;
// Échelle des niveaux : 0 = silence (−60 dB ou moins), 60 = 0 dB.
const FLOOR_DB = -60;
const MAX_LEVEL = 60;

/**
 * L'entrée est-elle un micro ? (pur) Les captures d'entrée audio d'OBS, sur Windows, macOS et Linux.
 * @param {string} kind type d'entrée d'OBS (`wasapi_input_capture`…)
 */
export function isMicKind(kind) {
  return /^(wasapi|coreaudio|pulse|alsa)_input/.test(String(kind || ''));
}

/**
 * Niveau d'une entrée, de 0 à 60 (pur) : le canal le plus fort, en dB au-dessus de −60.
 * @param {unknown} inputLevelsMul un triplet `[moyenne, crête, crête avant volume]` par canal, en
 *   facteurs linéaires ; la moyenne (sur ~50 ms) est lue, moins sensible à un claquement que la crête.
 * @returns {number}
 */
export function levelOf(inputLevelsMul) {
  let top = 0;
  for (const channel of Array.isArray(inputLevelsMul) ? inputLevelsMul : []) {
    const value = Number(Array.isArray(channel) ? channel[0] : NaN);
    if (value > top) top = value;
  }
  if (!(top > 0)) return 0;
  return Math.max(0, Math.min(MAX_LEVEL, Math.round(20 * Math.log10(top) - FLOOR_DB)));
}

/**
 * Mesure du niveau des micros d'OBS, branchée sur l'intégration OBS (obs.js).
 * @param {object} options
 * @param {import('obs-websocket-js').default} options.obs connexion obs-websocket
 * @param {(type: string, data?: object) => Promise<any>} options.call appel obs-websocket borné
 * @param {() => boolean} options.isConnected
 * @param {number} options.baseSubscriptions events demandés à OBS hors mesure
 * @param {(payload: object) => void} [options.emitEvent] remontée vers Klixa
 */
export function createAudioMeter({ obs, call, isConnected, baseSubscriptions, emitEvent, setIntervalFn = setInterval, clearIntervalFn = clearInterval }) {
  // `wanted` : demandé par Klixa ; `streaming` : OBS diffuse ; `metering` : mesure en cours.
  let wanted = false;
  let streaming = false;
  let metering = false;
  let timer = null;
  /** nom du micro → coupé */
  let mics = new Map();
  let current = 0;
  let levels = [];
  // Démarrages et arrêts l'un après l'autre : un arrêt demandé pendant un démarrage attend sa fin.
  let chain = Promise.resolve();

  async function loadMics() {
    const { inputs } = await call('GetInputList');
    const next = new Map();
    for (const input of inputs || []) {
      const inputName = input?.inputName;
      if (!inputName || !isMicKind(input.inputKind)) continue;
      let muted = false;
      try { muted = (await call('GetInputMute', { inputName })).inputMuted === true; } catch { /* lu comme ouvert */ }
      next.set(inputName, muted);
    }
    mics = next;
  }

  function flush() {
    if (levels.length) emitEvent?.({ event: { source: 'Obs', type: 'AudioLevels' }, data: { levels } });
    levels = [];
  }

  function tick() {
    levels.push(current);
    current = 0;
    if (levels.length >= AUDIO_BATCH_SECONDS) flush();
  }

  async function apply() {
    const should = wanted && streaming && isConnected();
    if (should === metering) return;
    if (should) {
      await loadMics();
      // `InputVolumeMeters` est un event « haut volume » (20 par seconde) : demandé seulement ici.
      await obs.reidentify({ eventSubscriptions: baseSubscriptions | EventSubscription.InputVolumeMeters });
      metering = true;
      current = 0;
      timer = setIntervalFn(tick, 1000);
      timer?.unref?.();
      log.info('Mesure du niveau des micros démarrée', { micros: mics.size });
      return;
    }
    metering = false;
    clearIntervalFn(timer);
    timer = null;
    flush();
    if (isConnected()) await obs.reidentify({ eventSubscriptions: baseSubscriptions });
    log.info('Mesure du niveau des micros arrêtée');
  }

  function sync() {
    chain = chain.then(apply).catch((err) => log.warn('Mesure du niveau des micros impossible', err?.message || String(err)));
    return chain;
  }

  obs.on('InputVolumeMeters', ({ inputs } = {}) => {
    if (!metering) return;
    for (const input of Array.isArray(inputs) ? inputs : []) {
      // Un micro coupé n'est pas dans le live.
      if (mics.get(input?.inputName) !== false) continue;
      const level = levelOf(input.inputLevelsMul);
      if (level > current) current = level;
    }
  });
  obs.on('InputMuteStateChanged', ({ inputName, inputMuted } = {}) => {
    if (mics.has(inputName)) mics.set(inputName, inputMuted === true);
  });
  for (const eventType of ['InputCreated', 'InputRemoved', 'InputNameChanged']) {
    obs.on(eventType, () => {
      if (!metering) return;
      chain = chain.then(loadMics).catch(() => {});
    });
  }
  obs.on('StreamStateChanged', ({ outputActive } = {}) => {
    streaming = outputActive === true;
    sync();
  });

  return {
    commands: {
      // obs.set-audio-meter — Klixa demande (ou arrête) la mesure. Retenu même si OBS est fermé :
      // la mesure part à sa prochaine diffusion. Oublié au redémarrage du compagnon.
      'obs.set-audio-meter': async (payload = {}) => {
        wanted = payload?.enabled === true;
        sync();
        return { enabled: wanted };
      }
    },
    /** OBS vient d'être joint : la diffusion est peut-être déjà en cours. */
    connected() {
      call('GetStreamStatus').then(({ outputActive } = {}) => {
        streaming = outputActive === true;
        sync();
      }, () => {});
    },
    /** Connexion à OBS perdue. */
    disconnected() {
      streaming = false;
      return sync();
    },
    stop() {
      wanted = false;
      return sync();
    }
  };
}
