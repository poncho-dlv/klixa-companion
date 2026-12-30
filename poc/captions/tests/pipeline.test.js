import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCaptionPipeline } from '../lib/pipeline.js';
import { createSpeechSegmenter } from '../../../src/captions/speech-segmenter.js';

const WINDOW = 4;

// Détecteur factice : une fenêtre « parle » si son premier échantillon vaut 1, et un segment se
// ferme à la première fenêtre de silence qui suit de la parole.
function fakeDetector() {
  let position = 0;
  let open = null;
  let speaking = false;
  const closed = [];
  const close = () => {
    if (open) closed.push({ start: open.start, samples: Float32Array.from(open.samples) });
    open = null;
    speaking = false;
  };
  return {
    windowSize: WINDOW,
    accept(window) {
      if (window[0] === 1) {
        open ??= { start: position, samples: [] };
        open.samples.push(...window);
        speaking = true;
      } else {
        close();
      }
      position += window.length;
    },
    isSpeaking: () => speaking,
    takeSegments: () => closed.splice(0),
    flush: close
  };
}

const speech = (windows) => new Float32Array(windows * WINDOW).fill(1);
const silence = (windows) => new Float32Array(windows * WINDOW);

function harness({ partialIntervalMs = 0 } = {}) {
  let time = 0;
  const partials = [];
  const finals = [];
  const decoded = [];
  const segmenter = createSpeechSegmenter({
    detector: fakeDetector(),
    async decode(samples) {
      decoded.push(samples.length);
      time += 50;
      return ` texte de ${samples.length} `;
    },
    onPartial: (partial) => partials.push(partial),
    onFinal: (final) => finals.push(final),
    partialIntervalMs,
    preRollWindows: 1,
    now: () => time
  });
  return { segmenter, partials, finals, decoded, tick: (ms) => { time += ms; } };
}

test('un segment donne des partiels puis un texte définitif nettoyé', async () => {
  const { segmenter, partials, finals } = harness();
  segmenter.pushAudio(silence(2));
  segmenter.pushAudio(speech(2));
  await segmenter.flush();
  assert.equal(finals.length, 1);
  assert.equal(finals[0].segmentId, 1);
  assert.equal(finals[0].text, 'Texte de 8');
  assert.equal(finals[0].startMs, 1);
  assert.equal(finals[0].decodeMs, 50);
  assert.ok(partials.every((partial) => partial.segmentId === 1));
});

test('le partiel porte l\'amorce gardée avant la parole', async () => {
  const { segmenter, decoded, partials } = harness();
  segmenter.pushAudio(silence(3));
  segmenter.pushAudio(speech(1));
  // Une fenêtre d'amorce et une de parole, puis laisser le calcul finir avant la suite.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(decoded[0], 2 * WINDOW);
  assert.equal(partials.length, 1);
  await segmenter.flush();
});

test('deux prises de parole portent deux identifiants', async () => {
  const { segmenter, finals } = harness({ partialIntervalMs: 1_000_000 });
  segmenter.pushAudio(speech(2));
  segmenter.pushAudio(silence(1));
  segmenter.pushAudio(speech(3));
  segmenter.pushAudio(silence(1));
  await segmenter.flush();
  assert.deepEqual(finals.map((final) => final.segmentId), [1, 2]);
  assert.deepEqual(finals.map((final) => final.text), ['Texte de 8', 'Texte de 12']);
});

test('un partiel en attente est abandonné quand son segment se ferme', async () => {
  const { segmenter, partials, finals, decoded } = harness();
  // Parole puis silence dans le même appel : le texte définitif est en file avant tout partiel.
  segmenter.pushAudio(concat(speech(2), silence(1)));
  await segmenter.flush();
  assert.equal(finals.length, 1);
  assert.equal(partials.length, 0);
  assert.deepEqual(decoded, [8]);
});

test('le retard se mesure depuis l\'arrivée de la fin du segment', async () => {
  const { segmenter, finals, tick } = harness({ partialIntervalMs: 1_000_000 });
  segmenter.pushAudio(speech(2));
  tick(500);
  segmenter.pushAudio(silence(1));
  await segmenter.flush();
  // Fin de la parole arrivée à 0, silence vu à 500, calcul de 50.
  assert.equal(finals[0].latencyMs, 550);
});

function concat(...chunks) {
  const joined = new Float32Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.length;
  }
  return joined;
}

function fakeRecognizerFactory(script) {
  return async ({ onPartial, onFinal }) => ({
    id: 'faux',
    pushAudio() {
      for (const step of script.splice(0)) (step.final ? onFinal : onPartial)(step);
    },
    flush: async () => {},
    close: async () => {}
  });
}

test('le pipeline sort les events du contrat et traduit les textes définitifs', async () => {
  const events = [];
  const measures = [];
  const pipeline = await createCaptionPipeline({
    createRecognizer: fakeRecognizerFactory([
      { segmentId: 1, text: 'bon' },
      { final: true, segmentId: 1, text: 'bonjour', startMs: 0, endMs: 900, decodeMs: 40, latencyMs: 600 }
    ]),
    translator: {
      id: 'faux',
      async translate(text, from, to) {
        if (to === 'de') throw new Error('modèle absent');
        return `${text} (${from} vers ${to})`;
      },
      close: async () => {}
    },
    spokenLanguage: 'fr',
    targetLanguages: ['fr', 'en', 'de'],
    onEvent: (event) => events.push(event),
    onMeasure: (measure) => measures.push(measure)
  });
  pipeline.pushAudio(new Float32Array(1));
  await pipeline.flush();
  assert.deepEqual(events, [
    { type: 'Captions.Partial', segmentId: 1, language: 'fr', text: 'bon' },
    {
      type: 'Captions.Final',
      segmentId: 1,
      language: 'fr',
      text: 'bonjour',
      // La langue parlée passe telle quelle, la langue en panne manque sans bloquer les autres.
      translations: { fr: 'bonjour', en: 'bonjour (fr vers en)' }
    }
  ]);
  assert.deepEqual(measures[0].translateErrors, { de: 'modèle absent' });
  assert.equal(typeof measures[0].translateMs.en, 'number');
  await pipeline.close();
});

test('sans brique de traduction, seul le texte d\'origine sort', async () => {
  const events = [];
  const pipeline = await createCaptionPipeline({
    createRecognizer: fakeRecognizerFactory([{ final: true, segmentId: 1, text: 'hola', startMs: 0, endMs: 1, decodeMs: 1, latencyMs: 1 }]),
    translator: null,
    spokenLanguage: 'es',
    targetLanguages: ['es', 'fr'],
    onEvent: (event) => events.push(event)
  });
  pipeline.pushAudio(new Float32Array(1));
  await pipeline.flush();
  assert.deepEqual(events[0].translations, { es: 'hola' });
});

test('une prise de parole trop longue est coupée sans attendre le silence', async () => {
  let time = 0;
  const finals = [];
  const decoded = [];
  const segmenter = createSpeechSegmenter({
    detector: fakeDetector(),
    async decode(samples) {
      decoded.push(samples.length);
      return `texte de ${samples.length}`;
    },
    onFinal: (final) => finals.push(final),
    partialIntervalMs: 1_000_000,
    preRollWindows: 1,
    // Plafond de 32 échantillons, morceaux d'au moins 8 : trop court pour chercher un creux,
    // la coupe tombe au milieu des bornes, à 20.
    maxSegmentSeconds: 32 / 16000,
    minPartSeconds: 8 / 16000,
    now: () => time
  });
  segmenter.pushAudio(speech(10));
  // Le début est déjà parti alors que la parole continue.
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(decoded, [20]);
  time += 100;
  segmenter.pushAudio(silence(1));
  await segmenter.flush();
  assert.deepEqual(finals.map((final) => [final.segmentId, final.text]), [[1, 'Texte de 20'], [2, 'texte de 20']]);
  // Les deux morceaux se suivent sans trou ni recouvrement : 40 échantillons en tout.
  assert.deepEqual(decoded, [20, 20]);
  assert.equal(finals[1].startMs, Math.round((20 / 16000) * 1000));
});

test('après une coupe, la prise de parole suivante repart entière', async () => {
  const finals = [];
  const segmenter = createSpeechSegmenter({
    detector: fakeDetector(),
    decode: async (samples) => `texte de ${samples.length}`,
    onFinal: (final) => finals.push(final),
    partialIntervalMs: 1_000_000,
    preRollWindows: 1,
    maxSegmentSeconds: 32 / 16000,
    minPartSeconds: 8 / 16000,
    now: () => 0
  });
  segmenter.pushAudio(speech(10));
  segmenter.pushAudio(silence(2));
  segmenter.pushAudio(speech(3));
  segmenter.pushAudio(silence(1));
  await segmenter.flush();
  assert.deepEqual(finals.map((final) => [final.segmentId, final.text]), [[1, 'Texte de 20'], [2, 'texte de 20'], [3, 'Texte de 12']]);
});
