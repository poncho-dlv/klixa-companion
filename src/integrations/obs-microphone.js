// Micro du streamer dans OBS : lequel c'est, et s'il est coupé. Sert aux sous-titres en direct, qui
// n'écoutent rien quand le streamer a coupé son micro dans OBS. Reste sur ce PC : l'hôte
// (application de bureau) est prévenu par `onState`, rien ne part vers Klixa.
import { pickObsMicrophoneInput } from '../captions/microphone.js';
import { createLogger } from '../logger.js';

const log = createLogger('obs-microphone');

/**
 * @param {object} options
 * @param {import('obs-websocket-js').default} options.obs connexion obs-websocket
 * @param {(type: string, data?: object) => Promise<any>} options.call appel obs-websocket borné
 * @param {(state: { connected: boolean, inputName: string, muted: boolean }) => void} [options.onState]
 *   appelé à chaque changement : OBS joint ou perdu, micro changé, micro coupé ou rouvert
 */
export function createMicrophoneWatch({ obs, call, onState }) {
  let inputName = '';
  let last = '';
  // Lectures l'une après l'autre : deux changements rapprochés ne se croisent pas.
  let chain = Promise.resolve();

  function publish(state) {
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
    inputName = pickObsMicrophoneInput(special, inputs);
    const muted = inputName ? (await call('GetInputMute', { inputName })).inputMuted === true : false;
    publish({ connected: true, inputName, muted });
  }

  function refresh() {
    chain = chain.then(read).catch((err) => log.warn('Micro d’OBS illisible', err?.message || String(err)));
    return chain;
  }

  obs.on('InputMuteStateChanged', ({ inputName: name, inputMuted } = {}) => {
    if (name && name === inputName) publish({ connected: true, inputName, muted: inputMuted === true });
  });
  for (const eventType of ['InputCreated', 'InputRemoved', 'InputNameChanged']) obs.on(eventType, refresh);

  return {
    /** OBS vient d'être joint. */
    connected: refresh,
    /** Connexion à OBS perdue : on ne sait plus rien du micro. */
    disconnected() {
      inputName = '';
      publish({ connected: false, inputName: '', muted: false });
    }
  };
}
