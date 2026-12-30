import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanCaptionText } from '../src/captions/caption-text.js';
import { createSpeechSegmenter } from '../src/captions/speech-segmenter.js';

test('une hésitation seule ne fait pas un sous-titre', () => {
  for (const text of ['Uh', 'Uh.', 'Euh...', 'euh', 'Heu', 'Hum.', 'Hmm', 'Mm-hmm.', 'Um', 'Äh', 'Ähm.', 'U', 'Euh euh.', '', '   ', null]) {
    assert.equal(cleanCaptionText(text), '', String(text));
  }
});

test('les hésitations sont retirées du milieu d’une phrase, qui reste ponctuée', () => {
  assert.equal(cleanCaptionText('Euh de partout.'), 'De partout.');
  assert.equal(cleanCaptionText('Euh viser euh'), 'Viser');
  assert.equal(cleanCaptionText('Apprendre un peu euh.'), 'Apprendre un peu.');
  assert.equal(cleanCaptionText('Si c\'est pas ça, ça va être euh...'), 'Si c\'est pas ça, ça va être...');
  assert.equal(cleanCaptionText('et éventuellement du coup mettre, euh, un truc'), 'Et éventuellement du coup mettre, un truc');
  assert.equal(cleanCaptionText('Tu viens, euh?'), 'Tu viens?');
});

test('les vrais mots courts restent', () => {
  assert.equal(cleanCaptionText('Eh bien tant pis!'), 'Eh bien tant pis!');
  assert.equal(cleanCaptionText('M O D.'), 'M O D.');
  assert.equal(cleanCaptionText('Ben oui.'), 'Ben oui.');
  assert.equal(cleanCaptionText('Okay.'), 'Okay.');
  assert.equal(cleanCaptionText('Humour noir.'), 'Humour noir.');
  assert.equal(cleanCaptionText('Um die Ecke.'), 'Die Ecke.', 'limite connue : « um » allemand pris pour une hésitation');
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
  const texts = ['Uh.', 'on va faire un truc qui.', 'marche bien euh.'];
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
