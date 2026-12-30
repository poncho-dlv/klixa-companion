// Modèles des sous-titres : d'où ils viennent, leur empreinte, où ils sont rangés. Une seule brique
// pour l'instant (Parakeet TDT v3 pour toutes les langues) ; le catalogue servi par Klixa, avec une
// brique par langue, viendra avec le lot 1 (docs/sous-titres-plan.md du dépôt Klixa).
import path from 'node:path';

// Révision figée du dépôt Hugging Face : une adresse `main` pourrait changer de contenu.
const PARAKEET_REVISION = '1b9656b62082e659d631466eedad15e7fa75b2e0';
const PARAKEET_BASE = `https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/${PARAKEET_REVISION}`;
const PARAKEET_DIR = 'parakeet-tdt-0.6b-v3-int8';
const VAD_FILE = 'silero_vad.onnx';

/**
 * Fichier à télécharger.
 * @typedef {object} ModelFile
 * @property {string} path chemin dans le dossier des modèles
 * @property {string} url
 * @property {string} sha256
 * @property {number} bytes
 */

/**
 * Parakeet TDT v3 compressé (NVIDIA, CC-BY-4.0, conversion sherpa-onnx) et détecteur de voix
 * Silero (MIT).
 * @type {ReadonlyArray<ModelFile>}
 */
export const MODEL_FILES = Object.freeze([
  { path: `${PARAKEET_DIR}/encoder.int8.onnx`, url: `${PARAKEET_BASE}/encoder.int8.onnx`, sha256: '75746d7d8c3c386eb12e4a853f97bc821c577f2635aba078777ed3466c5dfd2f', bytes: 653312901 },
  { path: `${PARAKEET_DIR}/decoder.int8.onnx`, url: `${PARAKEET_BASE}/decoder.int8.onnx`, sha256: '0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5', bytes: 11845274 },
  { path: `${PARAKEET_DIR}/joiner.int8.onnx`, url: `${PARAKEET_BASE}/joiner.int8.onnx`, sha256: 'cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98', bytes: 6355277 },
  { path: `${PARAKEET_DIR}/tokens.txt`, url: `${PARAKEET_BASE}/tokens.txt`, sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d', bytes: 93939 },
  { path: VAD_FILE, url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx', sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6', bytes: 643854 }
]);

/** Langues parlées proposées : celles de Klixa (shared/js/languages.js du dépôt Klixa). */
export const SPOKEN_LANGUAGES = Object.freeze(['fr', 'en', 'es', 'de']);

/**
 * Fichiers d'un modèle de reconnaissance, tels que les attend recognizer-sherpa.js.
 * @typedef {object} RecognitionPaths
 * @property {string} model `parakeet`, `canary` ou `whisper-…`
 * @property {string} encoder
 * @property {string} decoder
 * @property {string} [joiner] Parakeet seulement
 * @property {string} tokens
 * @property {string} vad
 */

/**
 * @param {string} modelsDir dossier des modèles
 * @returns {RecognitionPaths}
 */
export function recognitionPaths(modelsDir) {
  const file = (name) => path.join(modelsDir, PARAKEET_DIR, name);
  return {
    model: 'parakeet',
    encoder: file('encoder.int8.onnx'),
    decoder: file('decoder.int8.onnx'),
    joiner: file('joiner.int8.onnx'),
    tokens: file('tokens.txt'),
    vad: path.join(modelsDir, VAD_FILE)
  };
}
