// « Streaming simulé » : le détecteur de voix découpe la parole en segments, le segment en cours
// est re-décodé à intervalle régulier pour donner un texte partiel, puis une dernière fois en
// entier quand le silence le ferme. Ce module ne connaît ni sherpa-onnx ni aucun modèle : on lui
// donne un détecteur et une fonction de décodage, ce qui le rend testable et réutilisable par
// toute brique qui ne sait pas décoder au fil de l'eau.
import { concatSamples, createArrivalClock, createWindower, samplesToMs } from './audio-utils.js';

/**
 * @typedef {object} VoiceDetector
 * @property {number} windowSize taille des fenêtres attendues, en échantillons
 * @property {(window: Float32Array) => void} accept
 * @property {() => boolean} isSpeaking
 * @property {() => { start: number, samples: Float32Array }[]} takeSegments segments fermés
 * @property {() => void} flush ferme le segment en cours
 */

/**
 * @param {object} options
 * @param {VoiceDetector} options.detector
 * @param {(samples: Float32Array) => Promise<string>} options.decode
 * @param {(partial: import('./contracts.js').RecognizedPartial) => void} [options.onPartial]
 * @param {(final: import('./contracts.js').RecognizedFinal) => void} [options.onFinal]
 * @param {number} [options.partialIntervalMs] écart minimal entre deux partiels
 * @param {number} [options.preRollWindows] fenêtres gardées avant le début de la parole
 * @param {() => number} [options.now]
 */
export function createSpeechSegmenter({ detector, decode, onPartial, onFinal, partialIntervalMs = 400, preRollWindows = 10, now = () => performance.now() }) {
  const windower = createWindower(detector.windowSize);
  const clock = createArrivalClock();
  let fed = 0;
  let speaking = false;
  let segmentId = 0;
  let closedSegmentId = 0;
  let lastPartialAt = 0;
  /** Fenêtres du segment en cours (ou l'amorce gardée pendant le silence). */
  let live = [];
  let pendingJobs = 0;
  let chain = Promise.resolve();

  // Un seul décodage à la fois : le modèle occupe déjà les cœurs qu'on lui a donnés.
  function enqueue(job) {
    pendingJobs += 1;
    chain = chain.then(job).catch(() => {}).finally(() => { pendingJobs -= 1; });
  }

  function queueFinal(id, segment) {
    closedSegmentId = id;
    const endSample = segment.start + segment.samples.length;
    enqueue(async () => {
      const startedAt = now();
      const text = (await decode(segment.samples)).trim();
      const finishedAt = now();
      if (!text) return;
      const arrivedAt = clock.arrivedAt(endSample);
      onFinal?.({
        segmentId: id,
        text,
        startMs: samplesToMs(segment.start),
        endMs: samplesToMs(endSample),
        decodeMs: Math.round(finishedAt - startedAt),
        latencyMs: arrivedAt === null ? 0 : Math.round(finishedAt - arrivedAt)
      });
    });
  }

  function queuePartial(id) {
    lastPartialAt = now();
    const samples = concatSamples(live);
    enqueue(async () => {
      // Le segment a pu se fermer pendant l'attente : son texte définitif arrive, inutile de calculer.
      if (id <= closedSegmentId) return;
      const text = (await decode(samples)).trim();
      if (text && id > closedSegmentId) onPartial?.({ segmentId: id, text });
    });
  }

  function drainClosedSegments() {
    for (const segment of detector.takeSegments()) {
      if (!speaking) segmentId += 1;
      queueFinal(segmentId, segment);
      speaking = false;
      live = [];
    }
  }

  return {
    /** @param {Float32Array} samples audio 16 kHz mono */
    pushAudio(samples) {
      for (const window of windower.push(samples)) {
        detector.accept(window);
        fed += window.length;
        live.push(window);
        if (!speaking) {
          if (detector.isSpeaking()) {
            speaking = true;
            segmentId += 1;
            lastPartialAt = now();
          } else if (live.length > preRollWindows) {
            live = live.slice(-preRollWindows);
          }
        }
        drainClosedSegments();
      }
      clock.mark(fed, now());
      // Pas de partiel tant qu'un calcul attend : on affichera un texte plus frais au tour suivant.
      if (speaking && pendingJobs === 0 && now() - lastPartialAt >= partialIntervalMs) queuePartial(segmentId);
    },
    async flush() {
      detector.flush();
      drainClosedSegments();
      await chain;
    },
    /** Calculs en attente : sert à repérer une machine qui ne suit plus. */
    get pendingJobs() {
      return pendingJobs;
    }
  };
}
