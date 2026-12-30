// « Streaming simulé » : le détecteur de voix découpe la parole en segments, le segment en cours
// est re-décodé à intervalle régulier pour donner un texte partiel, puis une dernière fois en
// entier quand le silence le ferme. Ce module ne connaît ni sherpa-onnx ni aucun modèle : on lui
// donne un détecteur et une fonction de décodage, ce qui le rend testable et réutilisable par
// toute brique qui ne sait pas décoder au fil de l'eau.
import { concatSamples, createArrivalClock, createWindower, quietestCut, samplesToMs } from './audio-utils.js';
import { cleanCaptionText } from './caption-text.js';
import { SAMPLE_RATE } from './contracts.js';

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
 * @param {(samples: Float32Array) => Promise<string|{ text: string, words?: { text: string, startMs: number, endMs: number }[] }>} options.decode
 *   texte seul, ou texte et heure de chaque mot (comptée depuis le début du son donné)
 * @param {(partial: import('./contracts.js').RecognizedPartial) => void} [options.onPartial]
 * @param {(final: import('./contracts.js').RecognizedFinal) => void} [options.onFinal]
 * @param {number} [options.partialIntervalMs] écart minimal entre deux partiels
 * @param {number} [options.preRollWindows] fenêtres gardées avant le début de la parole
 * @param {number} [options.maxSegmentSeconds] plafond d'un segment donné au décodage
 * @param {number} [options.minPartSeconds] plus petit morceau laissé de chaque côté d'une coupe
 * @param {() => number} [options.now]
 */
export function createSpeechSegmenter({ detector, decode, onPartial, onFinal, partialIntervalMs = 400, preRollWindows = 10, maxSegmentSeconds = 6, minPartSeconds = 2, now = () => performance.now() }) {
  // Plafond de durée : mesuré sur un vrai live, Parakeet TDT v3 se met à traduire vers l'anglais
  // quand on lui donne un son long (0 % des sons de 3 s, 8 % à 7 s, 18 % à 10 s), version
  // compressée ou non. Une prise de parole qui dépasse le plafond est donc coupée sans attendre
  // le silence, au creux le plus calme. Le texte arrive aussi plus tôt, et un partiel ne
  // re-décode jamais plus que le plafond.
  const maxSegmentSamples = Math.round(maxSegmentSeconds * SAMPLE_RATE);
  const minPartSamples = Math.round(minPartSeconds * SAMPLE_RATE);
  const windower = createWindower(detector.windowSize);
  const clock = createArrivalClock();
  let fed = 0;
  let speaking = false;
  let segmentId = 0;
  let closedSegmentId = 0;
  let lastPartialAt = 0;
  /** Fenêtres du segment en cours (ou l'amorce gardée pendant le silence). */
  let live = [];
  let liveSamples = 0;
  /** Position du flux jusqu'où la prise de parole en cours est déjà partie au décodage. */
  let consumedUntil = 0;
  /** Le dernier texte définitif s'arrêtait sur une coupe forcée : le suivant en est la suite. */
  let afterCut = false;
  let pendingJobs = 0;
  let chain = Promise.resolve();

  // Une brique peut ne rendre que le texte.
  function readDecoded(decoded) {
    if (typeof decoded === 'string') return { text: decoded, words: [] };
    return { text: String(decoded?.text || ''), words: Array.isArray(decoded?.words) ? decoded.words : [] };
  }

  // Un seul décodage à la fois : le modèle occupe déjà les cœurs qu'on lui a donnés.
  function enqueue(job) {
    pendingJobs += 1;
    chain = chain.then(job).catch(() => {}).finally(() => { pendingJobs -= 1; });
  }

  // `continues` : la prise de parole se poursuit dans le segment suivant (coupe forcée par le plafond).
  function queueFinal(id, segment, { continues = false } = {}) {
    closedSegmentId = id;
    const endSample = segment.start + segment.samples.length;
    const continuation = afterCut;
    afterCut = continues;
    enqueue(async () => {
      const startedAt = now();
      const decoded = readDecoded(await decode(segment.samples));
      const text = cleanCaptionText(decoded.text, { continues, continuation });
      const finishedAt = now();
      if (!text) return;
      const arrivedAt = clock.arrivedAt(endSample);
      onFinal?.({
        segmentId: id,
        text,
        // Heure de chaque mot, comptée depuis le début de la phrase, et heure d'arrivée de ce début.
        words: decoded.words,
        // `+ 1` : le premier échantillon du segment arrive avec le paquet qui dépasse sa position.
        startedAt: clock.arrivedAt(segment.start + 1),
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
    const continuation = afterCut;
    enqueue(async () => {
      // Le segment a pu se fermer pendant l'attente : son texte définitif arrive, inutile de calculer.
      if (id <= closedSegmentId) return;
      // Un partiel peut encore s'allonger : pas de point retiré, seulement les hésitations.
      const text = cleanCaptionText(readDecoded(await decode(samples)).text, { continuation });
      if (text && id > closedSegmentId) onPartial?.({ segmentId: id, text });
    });
  }

  function resetLive(windows = []) {
    live = windows;
    liveSamples = windows.reduce((sum, window) => sum + window.length, 0);
  }

  // Prise de parole trop longue : son début part tout de suite, la suite devient un nouveau segment.
  function cutLongSpeech() {
    const buffer = concatSamples(live);
    const cut = quietestCut(buffer, minPartSamples, maxSegmentSamples);
    const start = fed - buffer.length;
    queueFinal(segmentId, { start, samples: buffer.slice(0, cut) }, { continues: true });
    consumedUntil = start + cut;
    segmentId += 1;
    lastPartialAt = now();
    resetLive([buffer.slice(cut)]);
  }

  function drainClosedSegments() {
    for (const segment of detector.takeSegments()) {
      const end = segment.start + segment.samples.length;
      // Ce qui reste du segment après les coupes déjà parties.
      const skip = Math.max(0, consumedUntil - segment.start);
      if (!speaking) segmentId += 1;
      if (end - segment.start > skip) queueFinal(segmentId, { start: segment.start + skip, samples: skip ? segment.samples.slice(skip) : segment.samples });
      speaking = false;
      consumedUntil = 0;
      resetLive();
    }
  }

  return {
    /** @param {Float32Array} samples audio 16 kHz mono */
    pushAudio(samples) {
      for (const window of windower.push(samples)) {
        detector.accept(window);
        fed += window.length;
        live.push(window);
        liveSamples += window.length;
        if (!speaking) {
          if (detector.isSpeaking()) {
            speaking = true;
            segmentId += 1;
            lastPartialAt = now();
          } else if (live.length > preRollWindows) {
            resetLive(live.slice(-preRollWindows));
          }
        }
        drainClosedSegments();
        if (speaking && liveSamples > maxSegmentSamples) cutLongSpeech();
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
