import assert from 'node:assert/strict';
import { test } from 'node:test';
import { concatSamples, createArrivalClock, createWindower, decodeWav, quietestCut, resampleLinear } from '../../../src/captions/audio-utils.js';
import { quantile, summarize } from '../../../src/captions/metrics.js';
import { directPairs } from '../lib/model-store.js';
import { translationRoute } from '../lib/translation-route.js';

test('createWindower rend des fenêtres pleines et garde le reste', () => {
  const windower = createWindower(4);
  assert.deepEqual(windower.push(Float32Array.of(1, 2, 3)), []);
  const windows = windower.push(Float32Array.of(4, 5, 6, 7, 8, 9));
  assert.deepEqual(windows.map((window) => [...window]), [[1, 2, 3, 4], [5, 6, 7, 8]]);
  assert.deepEqual(windower.push(Float32Array.of(10, 11, 12)).map((window) => [...window]), [[9, 10, 11, 12]]);
});

test('concatSamples met les fenêtres bout à bout', () => {
  assert.deepEqual([...concatSamples([Float32Array.of(1, 2), Float32Array.of(3)])], [1, 2, 3]);
  assert.equal(concatSamples([]).length, 0);
});

test('createArrivalClock rend l\'heure du premier repère qui couvre la position', () => {
  const clock = createArrivalClock();
  assert.equal(clock.arrivedAt(10), null);
  clock.mark(1600, 100);
  clock.mark(3200, 200);
  assert.equal(clock.arrivedAt(1), 100);
  assert.equal(clock.arrivedAt(1600), 100);
  assert.equal(clock.arrivedAt(1601), 200);
  assert.equal(clock.arrivedAt(99999), 200);
});

test('resampleLinear divise la fréquence par interpolation', () => {
  const output = resampleLinear(Float32Array.of(0, 1, 2, 3, 4, 5, 6, 7), 32000, 16000);
  assert.deepEqual([...output], [0, 2, 4, 6]);
  const same = Float32Array.of(1, 2);
  assert.equal(resampleLinear(same, 16000, 16000), same);
});

function wav({ sampleRate, channels, samples }) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((value, index) => data.writeInt16LE(value, index * 2));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

test('decodeWav lit du PCM 16 bits et mélange les canaux', () => {
  const mono = decodeWav(wav({ sampleRate: 16000, channels: 1, samples: [0, 16384, -16384] }));
  assert.deepEqual([...mono], [0, 0.5, -0.5]);
  const stereo = decodeWav(wav({ sampleRate: 16000, channels: 2, samples: [16384, 0, -16384, -16384] }));
  assert.deepEqual([...stereo], [0.25, -0.5]);
});

test('decodeWav refuse ce qui n\'est pas un WAV', () => {
  assert.throws(() => decodeWav(Buffer.from('pas un fichier audio du tout')), /WAV attendu/);
});

test('translationRoute choisit le direct, sinon le pivot par l\'anglais', () => {
  const pairs = directPairs(['fr', 'en', 'es', 'de']);
  assert.deepEqual(translationRoute('fr', 'fr', pairs), []);
  assert.deepEqual(translationRoute('fr', 'en', pairs), [['fr', 'en']]);
  assert.deepEqual(translationRoute('en', 'de', pairs), [['en', 'de']]);
  assert.deepEqual(translationRoute('fr', 'es', pairs), [['fr', 'en'], ['en', 'es']]);
  assert.equal(translationRoute('fr', 'it', pairs), null);
});

test('directPairs donne chaque langue vers et depuis l\'anglais', () => {
  assert.deepEqual(directPairs(['fr', 'en']), [['fr', 'en'], ['en', 'fr']]);
  assert.equal(directPairs(['fr', 'en', 'es', 'de']).length, 6);
});

test('quantile et summarize résument une session', () => {
  assert.equal(quantile([], 0.5), 0);
  assert.equal(quantile([30, 10, 20], 0.5), 20);
  assert.equal(quantile([30, 10, 20], 1), 30);
  const summary = summarize([
    { startMs: 0, endMs: 2000, decodeMs: 100, latencyMs: 700, translateMs: { en: 20, es: 40 } },
    { startMs: 3000, endMs: 5000, decodeMs: 300, latencyMs: 900, translateMs: { en: 30 } }
  ], { wallMs: 10000, cpuMs: 5000, cores: 10 });
  assert.equal(summary.segments, 2);
  assert.equal(summary.speechSeconds, 4);
  assert.equal(summary.realTimeFactor, 0.1);
  assert.equal(summary.latencyMedianMs, 900);
  assert.equal(summary.latencyMaxMs, 900);
  assert.equal(summary.translateMedianMs, 30);
  assert.equal(summary.cpuPercentOfMachine, 5);
  assert.equal(summary.cpuPercentOfOneCore, 50);
});

test('quietestCut coupe au milieu du passage le plus calme', () => {
  // Une seconde de son fort avec un creux de 200 ms à partir de 0,5 s (fréquence 1000 Hz : trames de 100).
  const samples = new Float32Array(1000).fill(0.5);
  samples.fill(0, 500, 700);
  const cut = quietestCut(samples, 100, 900, 1000);
  assert.ok(cut >= 550 && cut <= 650, `coupe à ${cut}`);
});

test('quietestCut respecte les bornes et se replie au milieu si la plage est trop courte', () => {
  const samples = new Float32Array(1000).fill(0.5);
  samples.fill(0, 0, 100);
  // Le creux est hors des bornes : la coupe reste dedans.
  const cut = quietestCut(samples, 300, 800, 1000);
  assert.ok(cut >= 300 && cut <= 800, `coupe à ${cut}`);
  assert.equal(quietestCut(new Float32Array(40), 8, 32), 20);
});
