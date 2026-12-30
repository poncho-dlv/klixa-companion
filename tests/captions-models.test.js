import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MODEL_FILES, SPOKEN_LANGUAGES, recognitionPaths } from '../src/captions/model-catalog.js';
import { ensureModels, missingModelFiles } from '../src/captions/model-download.js';
import { createWaiters } from '../src/captions/waiters.js';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const fileOf = (name, content) => ({ path: name, url: `https://exemple.test/${name}`, sha256: sha256(content), bytes: Buffer.byteLength(content) });

async function withTempDir(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'klixa-captions-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function fakeFetch(contents, calls = []) {
  return async (url) => {
    calls.push(url);
    const body = contents[url];
    return body === undefined ? new Response('absent', { status: 404 }) : new Response(body);
  };
}

test('le catalogue décrit des fichiers complets, en https, et les chemins du modèle les couvrent', () => {
  for (const file of MODEL_FILES) {
    assert.match(file.url, /^https:\/\//);
    assert.match(file.sha256, /^[0-9a-f]{64}$/);
    assert.ok(Number.isInteger(file.bytes) && file.bytes > 0);
  }
  const listed = new Set(MODEL_FILES.map((file) => path.join('modeles', file.path)));
  const { model, ...paths } = recognitionPaths('modeles');
  assert.equal(model, 'parakeet');
  for (const file of Object.values(paths)) assert.ok(listed.has(file), file);
  assert.deepEqual([...SPOKEN_LANGUAGES], ['fr', 'en', 'es', 'de']);
});

test('ensureModels télécharge ce qui manque, contrôle et range', async () => {
  await withTempDir(async (dir) => {
    const files = [fileOf('modele/a.bin', 'contenu a'), fileOf('b.bin', 'contenu b')];
    await mkdir(path.join(dir, 'modele'), { recursive: true });
    await writeFile(path.join(dir, 'modele/a.bin'), 'contenu a');
    assert.deepEqual((await missingModelFiles(dir, files)).map((file) => file.path), ['b.bin']);

    const calls = [];
    const progress = [];
    const result = await ensureModels({ dir, files, fetchImpl: fakeFetch({ 'https://exemple.test/b.bin': 'contenu b' }, calls), onProgress: (step) => progress.push(step) });
    assert.deepEqual(result, { downloaded: 1 });
    assert.deepEqual(calls, ['https://exemple.test/b.bin']);
    assert.equal(await readFile(path.join(dir, 'b.bin'), 'utf8'), 'contenu b');
    assert.deepEqual(progress.at(-1), { received: 9, total: 9 });
    assert.deepEqual(await ensureModels({ dir, files, fetchImpl: fakeFetch({}) }), { downloaded: 0 });
  });
});

test('un fichier modifié, coupé ou refusé n’est jamais mis en place', async () => {
  await withTempDir(async (dir) => {
    const file = fileOf('a.bin', 'contenu attendu');
    const url = file.url;
    await assert.rejects(ensureModels({ dir, files: [file], fetchImpl: fakeFetch({ [url]: 'contenu modifie' }) }), /Empreinte inattendue/);
    await assert.rejects(ensureModels({ dir, files: [file], fetchImpl: fakeFetch({ [url]: 'coupé' }) }), /incomplet/);
    await assert.rejects(ensureModels({ dir, files: [file], fetchImpl: fakeFetch({}) }), /refusé \(404\)/);
    assert.deepEqual(await readdir(dir), []);
    // Fichier présent mais de la mauvaise taille : à retélécharger.
    await writeFile(path.join(dir, 'a.bin'), 'x');
    assert.equal((await missingModelFiles(dir, [file])).length, 1);
  });
});

test('les attentes se règlent, expirent ou échouent ensemble', async () => {
  const waiters = createWaiters();
  const first = waiters.wait('pret', 1000, 'trop long');
  const second = waiters.wait('pret', 1000, 'trop long');
  waiters.resolve('pret', 42);
  waiters.resolve('inconnu', 1);
  assert.deepEqual(await Promise.all([first, second]), [42, 42]);

  await assert.rejects(waiters.wait('jamais', 5, 'trop long'), /trop long/);

  const pending = [waiters.wait('a', 1000, 'x'), waiters.wait('b', 1000, 'x')];
  waiters.rejectAll(new Error('arrêt'));
  for (const promise of pending) await assert.rejects(promise, /arrêt/);
  // Une attente réglée ne se règle pas deux fois.
  waiters.resolve('a', 1);
});
