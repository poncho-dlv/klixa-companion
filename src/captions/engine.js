// Moteur des sous-titres, lancé dans un processus à part (utilityProcess d'Electron) : la
// reconnaissance ne bloque ni la fenêtre ni le reste du compagnon, et une panne reste ici.
// Messages reçus : start, audio, flush, stop. Messages émis : ready, event, measure, stats, levels, flushed, stopped, error.
import os from 'node:os';
import { createLevelMeter } from './caption-words.js';
import { finalEvent, partialEvent } from './contracts.js';
import { summarize } from './metrics.js';
import { createSherpaRecognizer } from './recognizer-sherpa.js';

const port = process.parentPort;
const send = (message) => port.postMessage(message);
const STATS_INTERVAL_MS = 1000;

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
  const language = config.language;
  const recognizer = await createSherpaRecognizer({
    paths: config.paths,
    language,
    threads: config.threads,
    partialIntervalMs: config.partialIntervalMs,
    maxSegmentSeconds: config.maxSegmentSeconds,
    minSilenceSeconds: config.minSilenceSeconds,
    onPartial: (partial) => send({ type: 'event', event: partialEvent(partial.segmentId, language, partial.text) }),
    onFinal(final) {
      const event = finalEvent(final.segmentId, language, final.text, {});
      // Pour l'outil Clips, si le streamer l'a autorisé : l'heure du début de la phrase et de chaque mot.
      if (config.clipsData && final.startedAt !== null) {
        event.at = Math.round(performance.timeOrigin + final.startedAt);
        event.words = final.words.map((word) => [word.text, word.startMs, word.endMs]);
      }
      send({ type: 'event', event });
      // Le texte reste dans l'event : les mesures, elles, ne portent que des nombres.
      const { text: _text, words: _words, startedAt: _startedAt, ...numbers } = final;
      measures.push(numbers);
      send({ type: 'measure', measure: numbers });
    }
  });

  // Niveau de la voix, une valeur par seconde, par lots de dix : seulement si le streamer l'a autorisé.
  const meter = config.clipsData ? createLevelMeter((levels) => send({ type: 'levels', levels })) : null;
  const startedAt = performance.now();
  const cpuAtStart = process.cpuUsage();
  const cores = os.availableParallelism();
  let lastCpu = cpuAtStart;
  let lastAt = startedAt;
  const timer = setInterval(() => {
    const now = performance.now();
    const usage = process.cpuUsage();
    const spent = cpuMs(usage) - cpuMs(lastCpu);
    send({
      type: 'stats',
      cpuPercentOfOneCore: Math.round((spent / (now - lastAt)) * 100),
      memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      summary: summarize(measures, { wallMs: now - startedAt, cpuMs: cpuMs(usage) - cpuMs(cpuAtStart), cores })
    });
    lastCpu = usage;
    lastAt = now;
    meter?.tick();
  }, STATS_INTERVAL_MS);

  session = { recognizer, measures, startedAt, cpuAtStart, cores, timer, meter };
  send({ type: 'ready', recognizer: recognizer.id });
}

async function stop() {
  if (!session) return;
  const { recognizer, measures, startedAt, cpuAtStart, cores, timer, meter } = session;
  session = null;
  clearInterval(timer);
  meter?.flush();
  await recognizer.close();
  const wallMs = performance.now() - startedAt;
  send({
    type: 'stopped',
    report: {
      machine: { cpu: os.cpus()[0]?.model.trim(), cores, memoryGb: Math.round(os.totalmem() / 1024 ** 3) },
      recognizer: recognizer.id,
      minutes: Math.round(wallMs / 6000) / 10,
      memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      summary: summarize(measures, { wallMs, cpuMs: cpuMs(process.cpuUsage()) - cpuMs(cpuAtStart), cores })
    }
  });
}

port.on('message', ({ data }) => {
  if (data?.type === 'audio') {
    const samples = toSamples(data.samples);
    if (samples && session) {
      session.meter?.push(samples);
      session.recognizer.pushAudio(samples);
    }
    return;
  }
  // `flush` : micro coupé, la phrase en cours est close sans attendre un silence qui ne viendra pas.
  const flush = data?.type === 'flush' ? Promise.resolve(session?.recognizer.flush()).then(() => send({ type: 'flushed' })) : null;
  const task = data?.type === 'start' ? start(data.config) : data?.type === 'stop' ? stop() : flush;
  task?.catch((error) => send({ type: 'error', message: error.message }));
});
