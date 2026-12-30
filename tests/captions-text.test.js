import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanCaptionText } from '../src/captions/caption-text.js';
import { createLevelMeter, tokensToWords, voiceLevel } from '../src/captions/caption-words.js';
import { createSpeechSegmenter } from '../src/captions/speech-segmenter.js';

test('une hésitation seule ne fait pas un sous-titre', () => {
  for (const text of ['Uh', 'Uh.', 'Euh...', 'euh', 'Heu', 'Hum.', 'Hmm', 'Mm-hmm.', 'Um', 'Äh', 'Ähm.', 'U', 'Euh euh.', '', '   ', null]) {
    assert.equal(cleanCaptionText(text), '', String(text));
  }
});

test('une hésitation au milieu d’une phrase reste : seul le texte qui n’est que ça est jeté', () => {
  assert.equal(cleanCaptionText('Euh de partout.'), 'Euh de partout.');
  assert.equal(cleanCaptionText('euh viser euh'), 'Euh viser euh');
  assert.equal(cleanCaptionText('Apprendre un peu euh.'), 'Apprendre un peu euh.');
  assert.equal(cleanCaptionText('Si c\'est pas ça, ça va être euh...'), 'Si c\'est pas ça, ça va être euh...');
  // Un vrai mot qui ressemble à une hésitation n'est jamais retiré d'une phrase.
  assert.equal(cleanCaptionText('Um die Ecke.'), 'Um die Ecke.');
});

test('les vrais mots courts restent', () => {
  assert.equal(cleanCaptionText('Eh bien tant pis!'), 'Eh bien tant pis!');
  assert.equal(cleanCaptionText('M O D.'), 'M O D.');
  assert.equal(cleanCaptionText('Ben oui.'), 'Ben oui.');
  assert.equal(cleanCaptionText('Okay.'), 'Okay.');
  assert.equal(cleanCaptionText('Humour noir.'), 'Humour noir.');
  assert.equal(cleanCaptionText('  des   espaces  en trop '), 'Des espaces en trop');
});

test('une phrase coupée par le plafond ne prend ni point au milieu ni majuscule à la reprise', () => {
  assert.equal(cleanCaptionText('des machins qui peuvent être.', { continues: true }), 'Des machins qui peuvent être');
  assert.equal(cleanCaptionText('utiliser bah si c\'est sur vibe tant mieux.', { continuation: true }), 'utiliser bah si c\'est sur vibe tant mieux.');
  assert.equal(cleanCaptionText('Paris en fait.', { continuation: true }), 'Paris en fait.');
  // Points de suspension et autres ponctuations gardés.
  assert.equal(cleanCaptionText('Et là...', { continues: true }), 'Et là...');
  assert.equal(cleanCaptionText('Vraiment?', { continues: true }), 'Vraiment?');
});

// Détecteur de voix factice : parle tant que la fenêtre n'est pas nulle.
function fakeDetector(windowSize) {
  let speaking = false;
  let start = 0;
  let fed = 0;
  let current = [];
  const closed = [];
  const close = () => {
    if (!current.length) return;
    const samples = new Float32Array(current.length * windowSize);
    current.forEach((window, index) => samples.set(window, index * windowSize));
    closed.push({ start, samples });
    current = [];
  };
  return {
    windowSize,
    accept(window) {
      const voiced = window[0] !== 0;
      if (voiced && !speaking) start = fed;
      if (voiced) current.push(window);
      if (!voiced && speaking) close();
      speaking = voiced;
      fed += window.length;
    },
    isSpeaking: () => speaking,
    takeSegments: () => closed.splice(0),
    flush() { close(); speaking = false; }
  };
}

test('le découpage nettoie ses textes : hésitation jetée, coupe forcée recollée', async () => {
  const windowSize = 1600;
  const texts = ['Uh.', 'on va faire un truc qui.', 'marche bien.'];
  const finals = [];
  const partials = [];
  let time = 0;
  const segmenter = createSpeechSegmenter({
    detector: fakeDetector(windowSize),
    decode: async () => texts.shift() ?? '',
    onPartial: (partial) => partials.push(partial.text),
    onFinal: (final) => finals.push(final.text),
    partialIntervalMs: 1_000_000,
    preRollWindows: 0,
    maxSegmentSeconds: 1,
    minPartSeconds: 0.4,
    now: () => time
  });
  const voiced = (windows) => new Float32Array(windows * windowSize).fill(0.5);
  const silence = new Float32Array(windowSize);

  // Une hésitation seule, puis une prise de parole plus longue que le plafond (1 s).
  segmenter.pushAudio(voiced(3));
  segmenter.pushAudio(silence);
  for (let index = 0; index < 14; index++) { time += 100; segmenter.pushAudio(voiced(1)); }
  segmenter.pushAudio(silence);
  await segmenter.flush();
  assert.deepEqual(finals, ['On va faire un truc qui', 'marche bien.']);
  assert.deepEqual(partials, []);
});

test('les morceaux de mots du modèle redonnent des mots avec leur heure', () => {
  const tokens = [' Ne', ' vous', ' dem', 'ande', 'z', ' pas', '.'];
  const timestamps = [0, 0.16, 0.32, 0.4, 0.56, 0.64, 0.8];
  const durations = [0.16, 0.16, 0.08, 0.16, 0.08, 0.16, 0.08];
  assert.deepEqual(tokensToWords(tokens, timestamps, durations), [
    { text: 'Ne', startMs: 0, endMs: 160 },
    { text: 'vous', startMs: 160, endMs: 320 },
    { text: 'demandez', startMs: 320, endMs: 640 },
    { text: 'pas.', startMs: 640, endMs: 880 }
  ]);
  // Sans durées, un mot finit où commence son dernier morceau ; entrées bancales ignorées.
  assert.deepEqual(tokensToWords([' a', 'b', ' ', ' c'], [1, 1.5, 2, 3]), [{ text: 'ab', startMs: 1000, endMs: 1500 }, { text: 'c', startMs: 3000, endMs: 3000 }]);
  assert.deepEqual(tokensToWords(null, null), []);
  assert.deepEqual(tokensToWords([' a', ' b'], [0]), [{ text: 'a', startMs: 0, endMs: 0 }]);
});

test('le niveau de la voix suit l’échelle du niveau lu dans OBS, et part par lots', () => {
  assert.equal(voiceLevel(new Float32Array(1600)), 0);
  assert.equal(voiceLevel(new Float32Array(1600).fill(1)), 60);
  assert.equal(voiceLevel(new Float32Array(1600).fill(0.1)), 40);
  assert.equal(voiceLevel(new Float32Array(1600).fill(0.0001)), 0);
  assert.equal(voiceLevel(null), 0);

  const batches = [];
  const meter = createLevelMeter((levels) => batches.push(levels), 3);
  meter.push(new Float32Array(1600).fill(0.01));
  meter.push(new Float32Array(1600).fill(0.1));
  meter.tick();
  meter.tick();
  meter.push(new Float32Array(1600).fill(1));
  meter.tick();
  assert.deepEqual(batches, [[40, 0, 60]]);
  meter.tick();
  meter.flush();
  meter.flush();
  assert.deepEqual(batches, [[40, 0, 60], [0]]);
});

test('le texte définitif porte l’heure de ses mots et celle de son début', async () => {
  const windowSize = 1600;
  const finals = [];
  let time = 5000;
  const segmenter = createSpeechSegmenter({
    detector: fakeDetector(windowSize),
    decode: async () => ({ text: 'salut toi.', words: [{ text: 'salut', startMs: 0, endMs: 300 }, { text: 'toi.', startMs: 400, endMs: 600 }] }),
    onFinal: (final) => finals.push(final),
    partialIntervalMs: 1_000_000,
    preRollWindows: 0,
    now: () => time
  });
  segmenter.pushAudio(new Float32Array(windowSize));
  time = 6000;
  segmenter.pushAudio(new Float32Array(6 * windowSize).fill(0.5));
  time = 7000;
  segmenter.pushAudio(new Float32Array(windowSize));
  await segmenter.flush();
  assert.equal(finals.length, 1);
  assert.equal(finals[0].text, 'Salut toi.');
  assert.deepEqual(finals[0].words, [{ text: 'salut', startMs: 0, endMs: 300 }, { text: 'toi.', startMs: 400, endMs: 600 }]);
  // Début du segment arrivé avec le paquet de parole.
  assert.equal(finals[0].startedAt, 6000);
});
