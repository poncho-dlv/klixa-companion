// Modèles du POC : où ils sont rangés et d'où ils viennent. Pas encore de catalogue (lot 1) :
// une liste en dur, téléchargée une fois dans `models/` (hors dépôt).
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { spawn } from 'node:child_process';
import { PIVOT } from './translation-route.js';

export const MODELS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'models');

const SHERPA_RELEASES = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models';
const PARAKEET_NAME = 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8';

// Modèles de reconnaissance du POC : dossier de l'archive et préfixe de ses fichiers.
const RECOGNITION = {
  parakeet: { archive: PARAKEET_NAME, prefix: '', label: 'Parakeet TDT v3 (488 Mo)' },
  canary: { archive: 'sherpa-onnx-nemo-canary-180m-flash-en-es-de-fr-int8', prefix: '', label: 'Canary 180m flash (154 Mo)' },
  'whisper-small': { archive: 'sherpa-onnx-whisper-small', prefix: 'small-', label: 'Whisper small (639 Mo)' },
  'whisper-turbo': { archive: 'sherpa-onnx-whisper-turbo', prefix: 'turbo-', label: 'Whisper large-v3-turbo (564 Mo)' }
};

/** Briques de reconnaissance du POC. */
export const RECOGNITION_MODELS = Object.keys(RECOGNITION);
const MOZILLA_REGISTRY = 'https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/db/models.json';

/** Langues de Klixa (shared/js/languages.js du dépôt Klixa). */
export const LANGUAGES = ['fr', 'en', 'es', 'de'];

/**
 * Fichiers d'un modèle de reconnaissance et du détecteur de voix.
 * @param {string} [model] une des clés de RECOGNITION_MODELS
 */
export function recognitionPaths(model = 'parakeet') {
  const entry = RECOGNITION[model];
  if (!entry) throw new Error(`Modèle de reconnaissance inconnu : ${model}`);
  const dir = path.join(MODELS_DIR, entry.archive);
  const file = (name) => path.join(dir, `${entry.prefix}${name}`);
  return {
    model,
    dir,
    encoder: file('encoder.int8.onnx'),
    decoder: file('decoder.int8.onnx'),
    // Parakeet seulement : les autres n'ont pas de troisième réseau.
    joiner: file('joiner.int8.onnx'),
    tokens: file('tokens.txt'),
    // Voix d'essai dans les quatre langues, livrées avec Parakeet.
    testWavs: path.join(MODELS_DIR, PARAKEET_NAME, 'test_wavs'),
    vad: path.join(MODELS_DIR, 'silero_vad.onnx')
  };
}

/** Dossier d'une paire de traduction (`fr-en`). */
export function translationDir(from, to) {
  return path.join(MODELS_DIR, 'bergamot', `${from}-${to}`);
}

/** Paires directes à installer : chaque langue vers et depuis le pivot. */
export function directPairs(languages = LANGUAGES) {
  return languages.filter((code) => code !== PIVOT).flatMap((code) => [[code, PIVOT], [PIVOT, code]]);
}

async function download(url, target, log) {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) throw new Error(`Téléchargement refusé (${response.status}) : ${url}`);
  const total = Number(response.headers.get('content-length')) || 0;
  const hash = createHash('sha256');
  let received = 0;
  let lastLogged = 0;
  // Empreinte et avancement calculés dans la chaîne elle-même : un écouteur `data` posé à côté
  // ferait couler le flux avant que l'écriture soit branchée, et les premiers octets seraient perdus.
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      received += chunk.length;
      if (total && received - lastLogged > 100 * 1024 * 1024) {
        lastLogged = received;
        log(`  ${Math.round((received / total) * 100)} %`);
      }
      callback(null, chunk);
    }
  });
  await mkdir(path.dirname(target), { recursive: true });
  await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(`${target}.part`));
  if (total && received !== total) throw new Error(`Téléchargement incomplet (${received} octets sur ${total}) : ${url}`);
  await rename(`${target}.part`, target);
  return hash.digest('hex');
}

function extractTarBz2(archive, cwd) {
  return new Promise((resolve, reject) => {
    // `tar` est fourni par Windows 10 et suivants (bsdtar) comme par Linux et macOS.
    // Nom relatif : le tar de GNU (Git Bash) prend un chemin « D:\… » pour une machine distante.
    const child = spawn('tar', ['-xjf', path.relative(cwd, archive)], { cwd, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`tar a échoué (code ${code})`))));
  });
}

async function installArchive(model, log) {
  const { archive: name, label } = RECOGNITION[model];
  if (existsSync(recognitionPaths(model).tokens)) return;
  log(`${label}…`);
  const archive = path.join(MODELS_DIR, `${name}.tar.bz2`);
  log(`  sha256 ${await download(`${SHERPA_RELEASES}/${name}.tar.bz2`, archive, log)}`);
  await extractTarBz2(archive, MODELS_DIR);
  await rm(archive);
}

async function installRecognition(log) {
  const paths = recognitionPaths();
  if (!existsSync(paths.vad)) {
    log('Détecteur de voix Silero…');
    log(`  sha256 ${await download(`${SHERPA_RELEASES}/silero_vad.onnx`, paths.vad, log)}`);
  }
  for (const model of RECOGNITION_MODELS) await installArchive(model, log);
}

function pickRelease(entry) {
  const candidates = Array.isArray(entry) ? entry : [entry];
  return candidates.find((candidate) => candidate?.releaseStatus === 'Release') || null;
}

async function installTranslationPair(registry, from, to, log) {
  const dir = translationDir(from, to);
  if (existsSync(path.join(dir, 'manifest.json'))) return;
  const entry = pickRelease(registry.models?.[`${from}-${to}`]);
  if (!entry) throw new Error(`Aucun modèle publié pour ${from}-${to} dans le registre de Mozilla`);
  log(`Traduction ${from}-${to} (${entry.architecture})…`);
  await mkdir(dir, { recursive: true });
  const parts = { model: entry.files.model, shortlist: entry.files.lexicalShortlist, vocab: entry.files.vocab };
  const manifest = { from, to, architecture: entry.architecture, files: {} };
  for (const [part, file] of Object.entries(parts)) {
    if (!file?.path) throw new Error(`Fichier « ${part} » absent pour ${from}-${to}`);
    const packed = path.join(dir, `${part}.gz`);
    await download(`${registry.baseUrl}/${file.path}`, packed, log);
    const data = gunzipSync(await readFile(packed));
    const sha256 = createHash('sha256').update(data).digest('hex');
    if (file.uncompressedHash && file.uncompressedHash !== sha256) {
      throw new Error(`Empreinte inattendue pour ${from}-${to}/${part}`);
    }
    await writeFile(path.join(dir, part), data);
    await rm(packed);
    manifest.files[part] = { source: file.path, bytes: data.length, sha256 };
  }
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
}

/**
 * Télécharge ce qui manque : reconnaissance, détecteur de voix, six paires de traduction.
 * @param {(line: string) => void} [log]
 */
export async function installModels(log = console.log) {
  await mkdir(MODELS_DIR, { recursive: true });
  await installRecognition(log);
  const response = await fetch(MOZILLA_REGISTRY);
  if (!response.ok) throw new Error(`Registre de Mozilla injoignable (${response.status})`);
  const registry = await response.json();
  for (const [from, to] of directPairs()) await installTranslationPair(registry, from, to, log);
  log('Modèles prêts.');
}
