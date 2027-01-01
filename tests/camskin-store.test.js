import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { createCamskinIntegration } from '../src/integrations/camskin.js';
import { cloudOrigin, createSkinStore, normalizeStoreSkin } from '../src/integrations/camskin/skin-store.js';

const ID = 'ci_AbCdEfGhIjKl';
const OTHER = 'ci_zzzzzzzzzzzz';
const glb = (text) => Buffer.from(`glTF${text}`);
const skin = (content, patch = {}) => ({
  id: ID, name: 'Renard', version: '1.0.0', bytes: content.length, sha256: createHash('sha256').update(content).digest('hex'),
  settings: { jaw: { node: 'Jaw' } }, ...patch
});

async function makeDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'klixa-skins-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

// Faux Klixa : contenu par adresse, demandes notées.
function fakeCloud(files) {
  const calls = [];
  return {
    calls,
    fetchImpl: async (url, options) => {
      calls.push(url);
      assert.equal(options.redirect, 'error');
      const content = files[new URL(url).pathname];
      return content ? new Response(content) : new Response('', { status: 404 });
    }
  };
}
const address = (id, version) => `/api/public/skins/${id}/${version}/model.glb`;
const modelFiles = async (dir) => (await fs.readdir(dir)).filter((name) => name.includes('.glb')).sort();

test('origine de Klixa déduite de la liaison', () => {
  assert.equal(cloudOrigin('wss://klixa.live/companion/ws'), 'https://klixa.live');
  assert.equal(cloudOrigin('ws://localhost:3000/companion/ws'), 'http://localhost:3000');
  for (const bad of ['', undefined, 'file:///etc', 'pas une adresse']) assert.equal(cloudOrigin(bad), '');
});

test('skin annoncé : identifiant, version, empreinte, taille et réglages contrôlés', () => {
  const valid = skin(glb('a'));
  const clean = normalizeStoreSkin({ ...valid, settings: { ...valid.settings, model: '../x.glb', body: { model: 'x' } } });
  assert.deepEqual(clean.settings, { jaw: { node: 'Jaw' }, avatar: {} }, 'seuls les réglages de la norme, toujours un personnage entier');
  assert.equal(normalizeStoreSkin({ ...valid, name: '' }).name, ID);
  for (const patch of [
    { id: '../../x' }, { id: 'frog' }, { version: '1/..' }, { sha256: 'x' }, { bytes: 0 }, { bytes: 25 * 1024 * 1024 }, { settings: { jaw: {} } }
  ]) assert.equal(normalizeStoreSkin({ ...valid, ...patch }), null, JSON.stringify(patch));
  assert.equal(normalizeStoreSkin(null), null);
});

test('téléchargé, contrôlé, gardé hors ligne, mis à jour puis effacé', async (t) => {
  const dir = await makeDir(t);
  const [first, second] = [glb('un'), glb('deux')];
  const cloud = fakeCloud({ [address(ID, '1.0.0')]: first, [address(ID, '2.0.0')]: second });
  let changes = 0;
  const store = createSkinStore({ dir, origin: 'https://klixa.test', fetchImpl: cloud.fetchImpl, onChange: () => { changes++; } });

  const started = store.sync([skin(first)]);
  assert.deepEqual(started.skins, [{ id: ID, version: '1.0.0', state: 'downloading', usable: false }]);
  await started.done;
  assert.deepEqual(cloud.calls, [`https://klixa.test${address(ID, '1.0.0')}`]);
  assert.deepEqual(store.status(), [{ id: ID, version: '1.0.0', state: 'ready', usable: true }]);
  assert.equal(changes, 1);
  const url = store.manifestUrl(store.list()[0]);
  assert.deepEqual(store.resolve(url).manifest, { jaw: { node: 'Jaw' }, avatar: {}, model: 'model.glb' });
  assert.deepEqual(await fs.readFile(store.resolve(url.replace('manifest.json', 'model.glb')).file), first);
  for (const bad of ['', `${ID}`, `${ID}/9.9.9/manifest.json`, `${ID}/1.0.0/skins.json`, `${ID}/1.0.0/model.glb/x`]) assert.equal(store.resolve(`/models/store/${bad}`), null, bad);

  // Même liste : rien à refaire.
  await store.sync([skin(first)]).done;
  assert.deepEqual([cloud.calls.length, changes], [1, 1]);

  // Relancé sans Klixa : le skin est là.
  const offline = createSkinStore({ dir, origin: '', fetchImpl: () => assert.fail('aucun réseau') });
  assert.equal(offline.has(ID), true);
  await offline.stop();

  // Mise à jour : l'ancienne reste utilisable pendant le téléchargement, son fichier part ensuite.
  const update = store.sync([skin(second, { version: '2.0.0' })]);
  assert.deepEqual(update.skins, [{ id: ID, version: '2.0.0', state: 'downloading', usable: true }]);
  assert.equal(store.list()[0].version, '1.0.0');
  await update.done;
  assert.equal(store.list()[0].version, '2.0.0');
  assert.equal((await modelFiles(dir)).length, 1);

  await store.sync([]).done;
  assert.deepEqual([store.list(), await modelFiles(dir)], [[], []]);
  await store.stop();
});

test('fichier altéré, trop gros, pas un modèle ou absent : refusé, retenté, les autres passent', async (t) => {
  const dir = await makeDir(t);
  const good = glb('bon');
  const files = { [address(OTHER, '1.0.0')]: good };
  const cloud = fakeCloud(files);
  const store = createSkinStore({ dir, origin: 'https://klixa.test', fetchImpl: cloud.fetchImpl, retryMs: 20 });
  const wanted = [skin(good), skin(good, { id: OTHER })];
  const text = Buffer.from('bonjour');
  for (const [served, asked] of [[undefined, good], [glb('mal'), good], [glb('bien plus long'), good], [text, text]]) {
    files[address(ID, '1.0.0')] = served;
    await store.sync([skin(asked, { version: '1.0.0' })]).done;
    assert.deepEqual(store.status().map(({ state, usable }) => [state, usable]), [['failed', false]]);
  }
  assert.deepEqual(await modelFiles(dir), []);

  files[address(ID, '1.0.0')] = good;
  await store.sync([skin(good, { version: '3.0.0' }), wanted[1]]).done;
  assert.deepEqual(store.status().map(({ state }) => state), ['ready', 'ready'], 'même modèle : un seul téléchargement suffit aux deux');

  const late = glb('tard');
  await store.sync([skin(late, { version: '4.0.0' })]).done;
  assert.equal(store.status()[0].state, 'failed');
  files[address(ID, '4.0.0')] = late;
  for (let i = 0; i < 100 && store.status()[0].state !== 'ready'; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(store.status()[0].state, 'ready', 'retenté tout seul');
  await store.stop();
});

test('liste changée pendant un téléchargement : le skin retiré part tout de suite, arrêt sans attente', async (t) => {
  const dir = await makeDir(t);
  const content = glb('a');
  const slow = glb('lent');
  const store = createSkinStore({
    dir, origin: 'https://klixa.test',
    fetchImpl: (url, { signal }) => (url.includes(OTHER)
      ? new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); })
      : Promise.resolve(new Response(content)))
  });
  await store.sync([skin(content)]).done;
  store.sync([skin(content), skin(slow, { id: OTHER })]);
  store.sync([skin(slow, { id: OTHER })]);
  assert.equal(store.has(ID), false);
  await store.stop();
  assert.throws(() => store.sync('x'), (err) => err.code === 'INVALID_PAYLOAD');
});

const get = (port, url) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: url }, (res) => {
    const chunks = [];
    res.on('data', (chunk) => chunks.push(chunk));
    res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body: Buffer.concat(chunks) }));
  }).on('error', reject);
});

test('intégration : skin du store posé, servi aux pages, puis retiré de la caméra avec la liste', async (t) => {
  const dir = await makeDir(t);
  const content = glb('a');
  const cloud = fakeCloud({ [address(ID, '1.0.0')]: content });
  const camskin = createCamskinIntegration({ port: 0, skinsDir: dir, cloudUrl: 'wss://klixa.test/companion/ws', fetchImpl: cloud.fetchImpl });
  await camskin.start();
  t.after(() => camskin.stop());
  const { commands } = camskin;
  await assert.rejects(commands['camskin.set-skin']({ skin: ID }), (err) => err.code === 'INVALID_SKIN');

  const ws = new WebSocket(`ws://127.0.0.1:${camskin.port}/ws?role=overlay`);
  t.after(() => ws.terminate());
  const states = [];
  ws.on('message', (data) => states.push(JSON.parse(data)));
  const until = async (check) => {
    for (let i = 0; i < 200 && !check(states.at(-1)); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(check(states.at(-1)), JSON.stringify(states.at(-1)));
  };
  await until((state) => state?.skins.length === 2);

  await commands['camskin.sync-skins']({ skins: [skin(content)] });
  await until((state) => state.skins.length === 3);
  const entry = states.at(-1).skins[2];
  assert.deepEqual(entry, { id: ID, label: 'Renard', model: `/models/store/${ID}/1.0.0/manifest.json`, body: true });
  assert.deepEqual((await commands['camskin.list-skins']()).skins[2], { id: ID, label: 'Renard' });
  assert.equal((await commands['camskin.status']()).storeSkins[0].state, 'ready');

  const manifest = await get(camskin.port, entry.model);
  assert.deepEqual([manifest.status, JSON.parse(manifest.body).model], [200, 'model.glb']);
  const model = await get(camskin.port, entry.model.replace('manifest.json', 'model.glb'));
  assert.deepEqual([model.status, model.type, model.body], [200, 'model/gltf-binary', content]);
  assert.equal((await get(camskin.port, '/models/store/skins.json')).status, 404);

  assert.equal((await commands['camskin.set-skin']({ skin: ID })).skin, ID);
  await commands['camskin.sync-skins']({ skins: [] });
  await until((state) => state.skin === null && state.skins.length === 2);
});

test('hors de l’application de bureau : pas de skins du store', async () => {
  const camskin = createCamskinIntegration({ port: 0 });
  assert.equal(camskin.commands['camskin.sync-skins'], undefined);
  assert.equal((await camskin.commands['camskin.status']()).storeSkins, undefined);
  await camskin.stop();
});
