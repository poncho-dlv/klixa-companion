// Sous-titres en direct, côté liaison avec Klixa : remonte le texte reconnu et l'état de l'écoute.
// La reconnaissance elle-même vit dans l'application de bureau (desktop/captions-controller.js),
// qui ouvre le micro : sans elle (`node src/index.js`), cette intégration n'existe pas.
// Klixa ne peut ni démarrer ni arrêter l'écoute : ouvrir le micro reste une décision prise sur
// ce PC (bouton de la page « Sous-titres », ou démarrage avec la diffusion si le streamer l'a coché).
// Le son ne quitte jamais le PC, seul le texte part.

/**
 * Ce que l'application de bureau fournit.
 * @typedef {object} CaptionsBackend
 * @property {() => { phase: string, language: string, paused?: boolean, nativeCaptions?: boolean, error?: string }} getState
 * @property {(listeners: { onEvent: Function, onState: Function }) => (() => void)} subscribe
 */

/** État annoncé à Klixa (pur) : ni nom de micro, ni chemin de fichier. */
export function publicCaptionsState(state) {
  const phase = String(state?.phase || 'idle');
  return {
    phase,
    language: String(state?.language || ''),
    // Micro coupé dans OBS : l'écoute est en pause, rien n'est capté.
    paused: phase === 'listening' && state?.paused === true,
    // Sous-titres natifs envoyés à OBS : Klixa règle alors les lives YouTube pour qu'ils les lisent.
    nativeCaptions: state?.nativeCaptions === true,
    error: phase === 'error' ? String(state?.error || '') : ''
  };
}

/**
 * @param {{ backend: CaptionsBackend }} config
 * @param {{ emitEvent?: (payload: object) => void }} [options]
 */
export function createCaptionsIntegration(config, { emitEvent } = {}) {
  const { backend } = config;
  let unsubscribe = null;
  let lastState = '';

  function emit(type, data) {
    emitEvent?.({ event: { source: 'Captions', type }, data });
  }

  function onEvent(event) {
    const type = event?.type === 'Captions.Final' ? 'Final' : event?.type === 'Captions.Partial' ? 'Partial' : '';
    if (!type || typeof event.text !== 'string' || !event.text) return;
    emit(type, { segmentId: Number(event.segmentId) || 0, language: String(event.language || ''), text: event.text });
  }

  // L'état arrive chaque seconde pendant l'écoute (mesures) : seul un changement part vers Klixa.
  function onState(state) {
    const next = publicCaptionsState(state);
    const key = JSON.stringify(next);
    if (key === lastState) return;
    lastState = key;
    emit('State', next);
  }

  return {
    id: 'captions',
    commands: {
      // captions.status — état de l'écoute, relu par Klixa à la connexion du compagnon.
      'captions.status': async () => publicCaptionsState(backend.getState())
    },
    async healthcheck() {
      return { phase: publicCaptionsState(backend.getState()).phase };
    },
    start() {
      unsubscribe = backend.subscribe({ onEvent, onState });
    },
    stop() {
      unsubscribe?.();
      unsubscribe = null;
    }
  };
}
