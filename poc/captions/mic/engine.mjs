// Moteur des sous-titres, dans un processus à part (utilityProcess d'Electron) : la reconnaissance
// et la traduction ne bloquent ni la fenêtre ni le reste du compagnon, et une panne reste ici.
// Messages reçus : start, audio, stop. Messages émis : ready, event, measure, stats, stopped, error.
import os from 'node:os';
import { summarize } from '../lib/metrics.js';
import { directPairs, recognitionPaths } from '../lib/model-store.js';
import { createCaptionPipeline } from '../lib/pipeline.js';
import { createSherpaRecognizer } from '../lib/recognizer-sherpa.js';
import { createBergamotTranslator } from '../lib/translator-bergamot.js';

const port = process.parentPort;
const send = (message) => port.postMessage(message);

let session = null;

function toSamples(value) {
  if (value instanceof ArrayBuffer) return new Float32Array(value);
  // Vue quelconque : copie, son décalage n'est pas forcément un multiple de quatre.
  if (ArrayBuffer.isView(value)) return new Float32Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
  return null;
}

function cpuMs(usage) {
  return (usage.user + usage.system) / 1000;
}

async function start(config) {
  if (session) await stop();
  const measures = [];
  const translator = createBergamotTranslator({ pairs: directPairs() });
  const pipeline = await createCaptionPipeline({
    createRecognizer: (handlers) => createSherpaRecognizer({ paths: recognitionPaths(config.model), language: config.spokenLanguage, threads: config.threads || 2, partialIntervalMs: config.partialIntervalMs || 400, ...handlers }),
    translator,
    spokenLanguage: config.spokenLanguage,
    targetLanguages: config.targetLanguages,
    onEvent: (event) => send({ type: 'event', event }),
    onMeasure(measure) {
      measures.push(measure);
      // Le texte reste dans l'event : les mesures, elles, peuvent être gardées sur disque.
      const { text: _text, ...numbers } = measure;
      send({ type: 'measure', measure: numbers });
    }
  });

  const startedAt = performance.now();
  const cpuAtStart = process.cpuUsage();
  let lastCpu = cpuAtStart;
  let lastAt = startedAt;
  const cores = os.availableParallelism();
  const timer = setInterval(() => {
    const now = performance.now();
    const usage = process.cpuUsage();
    const spent = cpuMs(usage) - cpuMs(lastCpu);
    send({
      type: 'stats',
      cpuPercentOfOneCore: Math.round((spent / (now - lastAt)) * 100),
      cpuPercentOfMachine: Math.round((spent / (now - lastAt) / cores) * 1000) / 10,
      memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      summary: summarize(measures, { wallMs: now - startedAt, cpuMs: cpuMs(usage) - cpuMs(cpuAtStart), cores })
    });
    lastCpu = usage;
    lastAt = now;
  }, 1000);

  session = { pipeline, measures, startedAt, cpuAtStart, cores, timer, config };
  send({ type: 'ready', recognizer: pipeline.recognizerId, translator: pipeline.translatorId });
}

async function stop() {
  if (!session) return;
  const { pipeline, measures, startedAt, cpuAtStart, cores, timer, config } = session;
  session = null;
  clearInterval(timer);
  await pipeline.flush();
  const wallMs = performance.now() - startedAt;
  const report = {
    machine: { cpu: os.cpus()[0]?.model.trim(), cores, memoryGb: Math.round(os.totalmem() / 1024 ** 3) },
    recognizer: pipeline.recognizerId,
    translator: pipeline.translatorId,
    config,
    minutes: Math.round(wallMs / 6000) / 10,
    memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    summary: summarize(measures, { wallMs, cpuMs: cpuMs(process.cpuUsage()) - cpuMs(cpuAtStart), cores }),
    measures: measures.map(({ text: _text, ...numbers }) => numbers)
  };
  await pipeline.close();
  send({ type: 'stopped', report });
}

port.on('message', ({ data }) => {
  if (data?.type === 'audio') {
    const samples = toSamples(data.samples);
    if (samples && session) session.pipeline.pushAudio(samples);
    return;
  }
  const task = data?.type === 'start' ? start(data.config) : data?.type === 'stop' ? stop() : null;
  task?.catch((error) => send({ type: 'error', message: error.message }));
});
