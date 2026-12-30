// Micros du streamer dans OBS : lesquels sont coupés. Sert aux sous-titres en direct, qui
// n'écoutent rien quand la source d'OBS qu'ils suivent est coupée. Reste sur ce PC : l'hôte
// (application de bureau) est prévenu par `onState`, rien ne part vers Klixa.
import { listObsMicrophoneInputs } from '../captions/microphone.js';
import { createLogger } from '../logger.js';

const log = createLogger('obs-microphone');

/**
 * @param {object} options
 * @param {import('obs-websocket-js').default} options.obs connexion obs-websocket
 * @param {(type: string, data?: object) => Promise<any>} options.call appel obs-websocket borné
 * @param {(state: { connected: boolean, mutes: Record<string, boolean> }) => void} [options.onState]
 *   appelé à chaque changement : OBS joint ou perdu, micro ajouté ou retiré, micro coupé ou rouvert.
 *   `mutes` : nom de chaque micro d'OBS, vrai s'il est coupé
 */
export function createMicrophoneWatch({ obs, call, onState }) {
  /** @type {Map<string, boolean>} */
  let mutes = new Map();
  let last = '';
  // Lectures l'une après l'autre : deux changements rapprochés ne se croisent pas.
  let chain = Promise.resolve();

  function publish(connected) {
    const state = { connected, mutes: Object.fromEntries(mutes) };
    const key = JSON.stringify(state);
    if (key === last) return;
    last = key;
    try {
      onState?.(state);
    } catch (err) {
      log.error('Erreur onState', err?.message || String(err));
    }
  }

  async function read() {
    const [special, { inputs }] = await Promise.all([call('GetSpecialInputs'), call('GetInputList')]);
    const next = new Map();
    for (const inputName of listObsMicrophoneInputs(special, inputs)) {
      next.set(inputName, (await call('GetInputMute', { inputName })).inputMuted === true);
    }
    mutes = next;
    publish(true);
  }

  function refresh() {
    chain = chain.then(read).catch((err) => log.warn('Micros d’OBS illisibles', err?.message || String(err)));
    return chain;
  }

  obs.on('InputMuteStateChanged', ({ inputName, inputMuted } = {}) => {
    if (!mutes.has(inputName)) return;
    mutes.set(inputName, inputMuted === true);
    publish(true);
  });
  for (const eventType of ['InputCreated', 'InputRemoved', 'InputNameChanged']) obs.on(eventType, refresh);

  return {
    /** OBS vient d'être joint. */
    connected: refresh,
    /** Connexion à OBS perdue : on ne sait plus rien des micros. */
    disconnected() {
      mutes = new Map();
      publish(false);
    }
  };
}
