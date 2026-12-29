// Brique de reconnaissance du POC : sherpa-onnx (Apache-2.0), détecteur de voix Silero (MIT) et
// Parakeet TDT v3 (NVIDIA, CC-BY-4.0). Parakeet ne décode pas au fil de l'eau : le découpage et
// les partiels viennent de speech-segmenter.js.
import { createRequire } from 'node:module';
import { SAMPLE_RATE } from './contracts.js';
import { createSpeechSegmenter } from './speech-segmenter.js';

// sherpa-onnx-node est un module CommonJS avec un addon natif.
const sherpa = createRequire(import.meta.url)('sherpa-onnx-node');

const VAD_WINDOW = 512;

function createSileroDetector(modelPath, maxSegmentSeconds) {
  const vad = new sherpa.Vad({
    sileroVad: {
      model: modelPath,
      threshold: 0.5,
      minSpeechDuration: 0.25,
      // Silence qui ferme un segment : plus court, le texte définitif arrive plus tôt mais une
      // hésitation coupe la phrase en deux.
      minSilenceDuration: 0.5,
      // Quelqu'un qui parle sans s'arrêter : coupe forcée, sinon le texte n'arriverait jamais.
      maxSpeechDuration: maxSegmentSeconds,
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
 * @param {object} options
 * @param {ReturnType<import('./model-store.js').recognitionPaths>} options.paths
 * @param {number} [options.threads] cœurs donnés au modèle
 * @param {number} [options.partialIntervalMs]
 * @param {number} [options.maxSegmentSeconds]
 * @param {(partial: import('./contracts.js').RecognizedPartial) => void} [options.onPartial]
 * @param {(final: import('./contracts.js').RecognizedFinal) => void} [options.onFinal]
 * @returns {Promise<import('./contracts.js').Recognizer>}
 */
export async function createSherpaRecognizer({ paths, threads = 2, partialIntervalMs = 400, maxSegmentSeconds = 8, onPartial, onFinal }) {
  const recognizer = await sherpa.OfflineRecognizer.createAsync({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: paths.encoder, decoder: paths.decoder, joiner: paths.joiner },
      tokens: paths.tokens,
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
      modelType: 'nemo_transducer'
    }
  });

  async function decode(samples) {
    const stream = recognizer.createStream();
    stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE });
    const result = await recognizer.decodeAsync(stream);
    return String(result?.text || '');
  }

  const segmenter = createSpeechSegmenter({
    detector: createSileroDetector(paths.vad, maxSegmentSeconds),
    decode,
    onPartial,
    onFinal,
    partialIntervalMs
  });

  return {
    id: `sherpa-onnx/parakeet-tdt-0.6b-v3-int8/cpu-${threads}`,
    pushAudio: (samples) => segmenter.pushAudio(samples),
    flush: () => segmenter.flush(),
    close: () => segmenter.flush()
  };
}
