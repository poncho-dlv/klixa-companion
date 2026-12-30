// Banc de mesure sur fichier : lit un ou plusieurs WAV à la vitesse réelle, comme un micro, et
// affiche les sous-titres puis les mesures.
//   node bench.mjs --lang fr --to en,es chemin/vers/voix.wav
//   node bench.mjs --all            les quatre voix d'essai livrées avec le modèle
// Options : --max 6 (plafond d'un segment, en secondes), --silence 0.6 (silence qui ferme une phrase, en secondes), --model parakeet|canary, --threads 2, --partial 400 (ms entre deux partiels), --repeat 1 (passages du fichier),
// --fast (sans attendre), --quiet
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { decodeWav } from '../../src/captions/audio-utils.js';
import { SAMPLE_RATE } from '../../src/captions/contracts.js';
import { summarize } from '../../src/captions/metrics.js';
import { directPairs, LANGUAGES, recognitionPaths } from './lib/model-store.js';
import { createCaptionPipeline } from './lib/pipeline.js';
import { createSherpaRecognizer } from '../../src/captions/recognizer-sherpa.js';
import { createBergamotTranslator } from './lib/translator-bergamot.js';

const CHUNK_MS = 100;

function parseArgs(argv) {
  const options = { files: [], model: 'parakeet', lang: 'fr', to: null, threads: 2, partial: 400, max: 6, silence: 0.6, repeat: 1, fast: false, quiet: false, all: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--fast' || arg === '--quiet' || arg === '--all') options[arg.slice(2)] = true;
    else if (arg === '--lang' || arg === '--to' || arg === '--model') options[arg.slice(2)] = argv[++index];
    else if (arg === '--threads' || arg === '--partial' || arg === '--repeat' || arg === '--tail' || arg === '--max' || arg === '--silence') options[arg.slice(2)] = Number(argv[++index]);
    else options.files.push(arg);
  }
  return options;
}

async function feed(pipeline, samples, fast) {
  const chunk = (SAMPLE_RATE * CHUNK_MS) / 1000;
  const startedAt = performance.now();
  for (let offset = 0, tick = 1; offset < samples.length; offset += chunk, tick++) {
    pipeline.pushAudio(samples.subarray(offset, offset + chunk));
    // Cadence recalée sur l'horloge : un calcul long ne décale pas la suite du fichier.
    const wait = fast ? 0 : startedAt + tick * CHUNK_MS - performance.now();
    await sleep(Math.max(0, wait));
  }
}

async function runFile({ file, language, targets, options, translator }) {
  const measures = [];
  const loadStartedAt = performance.now();
  const pipeline = await createCaptionPipeline({
    createRecognizer: (handlers) => createSherpaRecognizer({ paths: recognitionPaths(options.model), language, whisperTailPaddings: options.tail, maxSegmentSeconds: options.max, minSilenceSeconds: options.silence, threads: options.threads, partialIntervalMs: options.partial, ...handlers }),
    translator,
    spokenLanguage: language,
    targetLanguages: targets,
    onEvent(event) {
      if (options.quiet) return;
      if (event.type === 'Captions.Partial') return console.log(`  … ${event.text}`);
      console.log(`  [${event.language}] ${event.text}`);
      for (const [target, text] of Object.entries(event.translations || {})) {
        if (target !== event.language) console.log(`  [${target}] ${text}`);
      }
    },
    onMeasure(measure) {
      measures.push(measure);
      for (const [target, message] of Object.entries(measure.translateErrors)) console.error(`  [${target}] ÉCHEC : ${message}`);
    }
  });
  const loadMs = Math.round(performance.now() - loadStartedAt);

  const speech = decodeWav(await readFile(file));
  // Une seconde de silence après chaque passage : le détecteur ferme le segment comme en vrai.
  const turn = speech.length + SAMPLE_RATE;
  const samples = new Float32Array(turn * options.repeat);
  for (let index = 0; index < options.repeat; index++) samples.set(speech, index * turn);

  const cpuBefore = process.cpuUsage();
  const startedAt = performance.now();
  await feed(pipeline, samples, options.fast);
  await pipeline.flush();
  const wallMs = performance.now() - startedAt;
  const cpu = process.cpuUsage(cpuBefore);

  const summary = summarize(measures, { wallMs, cpuMs: (cpu.user + cpu.system) / 1000, cores: os.availableParallelism() });
  return { file: path.basename(file), model: options.model, language, targets: targets.join(','), threads: options.threads, partialMs: options.partial, loadMs, ...summary };
}

const options = parseArgs(process.argv.slice(2));
const paths = recognitionPaths();
const jobs = options.all
  ? LANGUAGES.map((language) => ({ file: path.join(paths.testWavs, `${language}.wav`), language }))
  : options.files.map((file) => ({ file, language: options.lang }));
if (!jobs.length) {
  console.error('Aucun fichier : passer un WAV, ou --all pour les voix d\'essai du modèle.');
  process.exit(1);
}

const results = [];
for (const job of jobs) {
  const targets = options.to ? options.to.split(',') : LANGUAGES.filter((code) => code !== job.language);
  console.log(`\n${path.basename(job.file)} (${job.language} vers ${targets.join(', ')})`);
  // Un moteur de traduction par langue parlée, comme en vrai : il ne tient que quatre modèles
  // en mémoire, soit exactement une langue parlée et trois langues affichées.
  const translator = createBergamotTranslator({ pairs: directPairs() });
  try {
    results.push(await runFile({ ...job, targets, options, translator }));
  } finally {
    await translator.close();
  }
}

console.log(`\nMachine : ${os.cpus()[0]?.model.trim()}, ${os.availableParallelism()} cœurs logiques`);
console.log(`Mémoire du processus : ${Math.round(process.memoryUsage().rss / 1024 / 1024)} Mo`);
console.table(results);
