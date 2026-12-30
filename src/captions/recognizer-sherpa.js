// Briques de reconnaissance : sherpa-onnx (Apache-2.0), détecteur de voix Silero (MIT) et,
// au choix, Parakeet TDT v3 ou Canary 180m flash (NVIDIA, CC-BY-4.0). Aucun des deux ne décode au
// fil de l'eau : le découpage et les partiels viennent de speech-segmenter.js.
import { createRequire } from 'node:module';
import { SAMPLE_RATE } from './contracts.js';
import { tokensToWords } from './caption-words.js';
import { createSpeechSegmenter } from './speech-segmenter.js';

// sherpa-onnx-node est un module CommonJS avec un addon natif.
const require = createRequire(import.meta.url);
const sherpa = require('sherpa-onnx-node');

const VAD_WINDOW = 512;
// Silence ajouté par sherpa-onnx après chaque segment donné à Whisper, en trames de 10 ms ; -1
// laisse sa valeur par défaut. Essayé à 300 et 1000 sur un vrai live (option --tail du banc) :
// ça ne corrige pas les phrases coupées en plein mot, et 300 ajoute des répétitions.
const WHISPER_TAIL_PADDINGS = -1;

function createSileroDetector(modelPath, maxSegmentSeconds, minSilenceSeconds) {
  const vad = new sherpa.Vad({
    sileroVad: {
      model: modelPath,
      threshold: 0.5,
      minSpeechDuration: 0.25,
      // Silence qui ferme un segment : plus court, le texte définitif arrive plus tôt mais une
      // hésitation coupe la phrase en deux. Mesuré sur un live enregistré : 0,6 s donne un quart de
      // phrases courtes en moins que 0,5 s ; à 0,7 s et plus, les segments s'allongent assez pour que
      // Parakeet rebascule en anglais.
      minSilenceDuration: minSilenceSeconds,
      // Filet seulement : ce réglage ne coupe pas à coup sûr (segments de près de 10 s vus avec 8).
      // Le vrai plafond est tenu par speech-segmenter.js.
      maxSpeechDuration: maxSegmentSeconds + 2,
      windowSize: VAD_WINDOW
    },
    sampleRate: SAMPLE_RATE,
    numThreads: 1,
    debug: false
  }, 60);
  return {
    windowSize: VAD_WINDOW,
    accept: (window) => vad.acceptWaveform(window),
    isSpeaking: () => vad.isDetected(),
    takeSegments() {
      const segments = [];
      while (!vad.isEmpty()) {
        // false : copie des échantillons, le tampon natif est libéré par pop().
        const segment = vad.front(false);
        vad.pop();
        segments.push({ start: segment.start, samples: segment.samples });
      }
      return segments;
    },
    flush: () => vad.flush()
  };
}

/**
 * Réglage du modèle pour sherpa-onnx (pur).
 * - Parakeet TDT v3 (CC-BY-4.0) : 25 langues, devine la langue lui-même, on ne peut pas l'imposer.
 * - Canary 180m flash (CC-BY-4.0) : français, anglais, espagnol, allemand, langue imposée.
 * - Whisper small et large-v3-turbo (OpenAI, MIT) : une centaine de langues, langue imposée.
 * @param {import('./model-catalog.js').RecognitionPaths} paths
 * @param {string} language langue parlée
 */
function sherpaModelConfig(paths, language, { whisperTailPaddings = WHISPER_TAIL_PADDINGS } = {}) {
  if (paths.model === 'canary') {
    return {
      id: 'canary-180m-flash-int8',
      // Même langue en entrée et en sortie : transcription. usePnc : ponctuation et majuscules.
      config: { canary: { encoder: paths.encoder, decoder: paths.decoder, srcLang: language, tgtLang: language, usePnc: 1 } }
    };
  }
  if (paths.model.startsWith('whisper-')) {
    return {
      id: `${paths.model}-int8`,
      config: { whisper: { encoder: paths.encoder, decoder: paths.decoder, language, task: 'transcribe', tailPaddings: whisperTailPaddings } }
    };
  }
  return {
    id: 'parakeet-tdt-0.6b-v3-int8',
    config: { transducer: { encoder: paths.encoder, decoder: paths.decoder, joiner: paths.joiner }, modelType: 'nemo_transducer' }
  };
}

/**
 * @param {object} options
 * @param {import('./model-catalog.js').RecognitionPaths} options.paths
 * @param {string} options.language langue parlée
 * @param {number} [options.threads] cœurs donnés au modèle
 * @param {number} [options.partialIntervalMs]
 * @param {number} [options.maxSegmentSeconds]
 * @param {number} [options.minSilenceSeconds] silence qui ferme une phrase
 * @param {(partial: import('./contracts.js').RecognizedPartial) => void} [options.onPartial]
 * @param {(final: import('./contracts.js').RecognizedFinal) => void} [options.onFinal]
 * @returns {Promise<import('./contracts.js').Recognizer>}
 */
export async function createSherpaRecognizer({ paths, language, whisperTailPaddings, threads = 2, partialIntervalMs = 400, maxSegmentSeconds = 6, minSilenceSeconds = 0.6, onPartial, onFinal }) {
  const model = sherpaModelConfig(paths, language, { whisperTailPaddings });
  const recognizer = await sherpa.OfflineRecognizer.createAsync({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: { ...model.config, tokens: paths.tokens, numThreads: threads, provider: 'cpu', debug: 0 }
  });

  async function decode(samples) {
    const stream = recognizer.createStream();
    stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE });
    const result = await recognizer.decodeAsync(stream);
    return { text: String(result?.text || ''), words: tokensToWords(result?.tokens, result?.timestamps, result?.durations) };
  }

  const segmenter = createSpeechSegmenter({
    detector: createSileroDetector(paths.vad, maxSegmentSeconds, minSilenceSeconds),
    decode,
    onPartial,
    onFinal,
    partialIntervalMs,
    maxSegmentSeconds
  });

  return {
    id: `sherpa-onnx/${model.id}/cpu-${threads}`,
    pushAudio: (samples) => segmenter.pushAudio(samples),
    flush: () => segmenter.flush(),
    close: () => segmenter.flush()
  };
}
