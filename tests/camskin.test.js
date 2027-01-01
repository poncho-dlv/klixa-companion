import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { createCamskinIntegration, normalizeSkin, normalizeDuration, sanitizeFace, MAX_DURATION_MS } from '../src/integrations/camskin.js';
import { createIntegrationRegistry } from '../src/integration-registry.js';

// Deux skins du store deja telecharges, lus au demarrage comme apres un redemarrage de l'application.
const DRAGON = 'ci_DragonDragon';
const FROG = 'ci_FrogFrogFrog';
const skinsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'klixa-camskin-'));
after(() => fs.rm(skinsDir, { recursive: true, force: true }));
const model = Buffer.from('glTF');
const sha256 = createHash('sha256').update(model).digest('hex');
await fs.writeFile(path.join(skinsDir, `${sha256}.glb`), model);
await fs.writeFile(path.join(skinsDir, 'skins.json'), JSON.stringify(
  [[DRAGON, 'Dragon'], [FROG, 'Grenouille']].map(([id, name]) => ({ id, name, version: '1.0.0', sha256, bytes: model.length, settings: {} }))
));

async function start(options, cfg = {}) {
  const integration = createCamskinIntegration({ port: 0, skinsDir, ...cfg }, options);
  await integration.start();
  return integration;
}

function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('normalizeSkin : vide / none = aucun skin, inconnu = erreur', () => {
  const isKnown = (id) => id === FROG;
  for (const nothing of ['', 'none', ' None ', null, undefined]) assert.equal(normalizeSkin(nothing, isKnown), null);
  assert.equal(normalizeSkin(` ${FROG} `, isKnown), FROG);
  for (const unknown of ['licorne', 'frog', '__proto__', FROG.toLowerCase()]) assert.throws(() => normalizeSkin(unknown, isKnown), (err) => err.code === 'INVALID_SKIN');
});

test('normalizeDuration : absent = permanent, bornes strictes', () => {
  assert.equal(normalizeDuration(undefined), 0);
  assert.equal(normalizeDuration(0), 0);
  assert.equal(normalizeDuration(5000), 5000);
  assert.equal(normalizeDuration(MAX_DURATION_MS), MAX_DURATION_MS);
  for (const bad of [-1, 1.5, 'abc', MAX_DURATION_MS + 1]) {
    assert.throws(() => normalizeDuration(bad), (err) => err.code === 'INVALID_DURATION');
  }
});

test('set-skin met a jour l\'etat, status le reflete', async () => {
  const camskin = await start();
  try {
    const state = await camskin.commands['camskin.set-skin']({ skin: DRAGON });
    assert.deepEqual(state, { skin: DRAGON, expiresAt: null });
    const status = await camskin.commands['camskin.status']();
    assert.equal(status.skin, DRAGON);
    assert.equal(status.port, camskin.port);
    assert.equal(status.url, `http://127.0.0.1:${camskin.port}/`);
    const reset = await camskin.commands['camskin.set-skin']({ skin: 'none' });
    assert.deepEqual(reset, { skin: null, expiresAt: null });
  } finally {
    await camskin.stop();
  }
});

test('set-skin refuse un skin inconnu sans modifier l\'etat', async () => {
  const camskin = await start();
  try {
    await camskin.commands['camskin.set-skin']({ skin: FROG });
    await assert.rejects(camskin.commands['camskin.set-skin']({ skin: 'licorne' }));
    assert.equal((await camskin.commands['camskin.status']()).skin, FROG);
  } finally {
    await camskin.stop();
  }
});

test('une duree retire le skin a l\'echeance et previent le cloud', async () => {
  const sent = [];
  const camskin = await start({ emitEvent: (e) => sent.push(e) });
  try {
    const state = await camskin.commands['camskin.set-skin']({ skin: FROG, durationMs: 40 });
    assert.ok(state.expiresAt > Date.now() - 1);
    await new Promise((r) => setTimeout(r, 120));
    assert.equal((await camskin.commands['camskin.status']()).skin, null);
    assert.deepEqual(sent.map((e) => e.event), [{ source: 'CamSkin', type: 'Expired' }]);
  } finally {
    await camskin.stop();
  }
});

test('un nouveau set-skin annule l\'echeance precedente', async () => {
  const camskin = await start();
  try {
    await camskin.commands['camskin.set-skin']({ skin: FROG, durationMs: 40 });
    await camskin.commands['camskin.set-skin']({ skin: DRAGON });
    await new Promise((r) => setTimeout(r, 120));
    assert.equal((await camskin.commands['camskin.status']()).skin, DRAGON);
  } finally {
    await camskin.stop();
  }
});

test('le serveur sert la page, le modele et le wasm ; refuse la traversee de chemin', async () => {
  const camskin = await start();
  try {
    const page = await get(camskin.port, '/');
    assert.equal(page.status, 200);
    assert.match(page.headers['content-type'], /text\/html/);
    assert.match(page.body, /overlay\.js/, 'la racine est l overlay OBS');
    const tracker = await get(camskin.port, '/tracker.html');
    assert.equal(tracker.status, 200);
    assert.match(tracker.body, /tracker\.js/);
    assert.match(page.headers['content-security-policy'], /script-src 'self' 'wasm-unsafe-eval'/);
    assert.equal((await get(camskin.port, '/models/face_landmarker.task')).status, 200);
    const wasm = await get(camskin.port, '/vendor/wasm/vision_wasm_internal.wasm');
    assert.equal(wasm.status, 200);
    assert.equal(wasm.headers['content-type'], 'application/wasm');
    // Worker de pose : il charge la bibliotheque par importScripts, qui exige un type JavaScript.
    assert.match((await get(camskin.port, '/pose-worker.js')).headers['content-type'], /text\/javascript/);
    const bundle = await get(camskin.port, '/vendor/vision_bundle.cjs');
    assert.equal(bundle.status, 200);
    assert.match(bundle.headers['content-type'], /text\/javascript/);
    // three.js (rendu des skins 3D) : le module principal et les addons sont servis localement.
    const three = await get(camskin.port, '/vendor-three/three.module.js');
    assert.equal(three.status, 200);
    assert.match(three.headers['content-type'], /text\/javascript/);
    const loaderSource = await get(camskin.port, '/vendor-three-addons/loaders/GLTFLoader.js');
    assert.equal(loaderSource.status, 200);
    assert.doesNotMatch(loaderSource.body, /from\s*'three'/, 'l import nu "three" est reecrit (pas d import map : CSP)');
    assert.match(loaderSource.body, /from\s*'\/vendor-three\/three\.module\.js'/);
    assert.equal((await get(camskin.port, '/models/skins/dragon/manifest.json')).status, 404, 'aucun skin livre');
    assert.equal((await get(camskin.port, '/vendor-three-addons/..%2f..%2fpackage.json')).status, 404);
    assert.equal((await get(camskin.port, '/..%2f..%2fpackage.json')).status, 404);
    assert.equal((await get(camskin.port, '/vendor/../../package.json')).status, 404);
    const state = await get(camskin.port, '/state');
    assert.deepEqual(JSON.parse(state.body), { skin: null, expiresAt: null, overlays: 0, trackers: 0 });
  } finally {
    await camskin.stop();
  }
});

test('le serveur refuse un Host non loopback (DNS rebinding) et une Origin etrangere', async () => {
  const camskin = await start();
  try {
    assert.equal((await get(camskin.port, '/state', { Host: 'evil.example' })).status, 403);
    assert.equal((await get(camskin.port, '/state', { Origin: 'https://evil.example' })).status, 403);
    assert.equal((await get(camskin.port, '/state', { Origin: 'http://127.0.0.1:4777' })).status, 200);
  } finally {
    await camskin.stop();
  }
});

function connectWs(port, role, headers = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=${role}`, { headers });
  const messages = [];
  ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve({ ws, messages }));
    ws.once('error', reject);
    ws.once('unexpected-response', (_req, res) => reject(Object.assign(new Error('refused'), { status: res.statusCode })));
  });
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const validFace = () => ({
  w: 960, h: 540, cx: 480, cy: 200, u: 90, angle: 0.1, jaw: 0.2,
  nose: { x: 480, y: 260 }, mouth: { x: 480, y: 320 }, look: { x: 0, y: 0 },
  oval: [{ x: 400, y: 100 }, { x: 560, y: 100 }]
});

test('sanitizeFace accepte un visage valide et refuse les formes invalides', () => {
  assert.deepEqual(sanitizeFace(validFace()), validFace());
  assert.equal(sanitizeFace(null), null);
  assert.equal(sanitizeFace({ ...validFace(), cx: NaN }), null);
  assert.equal(sanitizeFace({ ...validFace(), w: 100000 }), null);
  assert.equal(sanitizeFace({ ...validFace(), nose: null }), null);
  assert.equal(sanitizeFace({ ...validFace(), oval: new Array(65).fill({ x: 1, y: 1 }) }), null);
  assert.equal(sanitizeFace({ ...validFace(), oval: [{ x: 'a', y: 1 }] }), null);
  // Les champs inconnus ne sont jamais relayes.
  assert.equal(sanitizeFace({ ...validFace(), extra: '<script>' }).extra, undefined);
});

test('sanitizeFace : pose 3D et blendshapes facultatifs, bornes strictes', () => {
  const pose = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -45, 1];
  const face = { ...validFace(), pose, blend: { jawOpen: 0.5, eyeBlinkLeft: 1 } };
  assert.deepEqual(sanitizeFace(face), face);
  assert.equal(sanitizeFace({ ...validFace(), pose: pose.slice(1) }), null, '16 valeurs exactement');
  assert.equal(sanitizeFace({ ...validFace(), pose: pose.map((n, i) => (i === 3 ? NaN : n)) }), null);
  assert.equal(sanitizeFace({ ...validFace(), pose: pose.map((n, i) => (i === 14 ? 1e9 : n)) }), null);
  assert.equal(sanitizeFace({ ...validFace(), blend: { inconnu: 0.5 } }), null, 'blendshape hors liste');
  assert.equal(sanitizeFace({ ...validFace(), blend: { jawOpen: 2 } }), null);
  assert.equal(sanitizeFace({ ...validFace(), blend: [0.5] }), null);
  assert.equal(sanitizeFace({ ...validFace(), blend: { jawOpen: 'x' } }), null);
});

test('WebSocket : l overlay recoit letat courant puis chaque changement', async () => {
  const camskin = await start();
  try {
    const overlay = await connectWs(camskin.port, 'overlay');
    await wait(30);
    await camskin.commands['camskin.set-skin']({ skin: DRAGON });
    await wait(30);
    const skins = overlay.messages.filter((m) => m.type === 'state').map((m) => m.skin);
    assert.deepEqual(skins.slice(0, 1), [null]);
    assert.equal(skins.at(-1), DRAGON);
    assert.equal((await camskin.commands['camskin.status']()).overlays, 1);
    overlay.ws.close();
  } finally {
    await camskin.stop();
  }
});

test('WebSocket : le suivi envoie des visages relayes uniquement aux overlays', async () => {
  const camskin = await start();
  try {
    const overlay = await connectWs(camskin.port, 'overlay');
    const tracker = await connectWs(camskin.port, 'tracker');
    tracker.ws.send(JSON.stringify({ type: 'face', face: validFace() }));
    tracker.ws.send(JSON.stringify({ type: 'face', face: { ...validFace(), cx: 'x' } }));
    tracker.ws.send(JSON.stringify({ type: 'face', face: null }));
    tracker.ws.send('pas du json');
    await wait(60);
    const faces = overlay.messages.filter((m) => m.type === 'face');
    assert.equal(faces.length, 2);
    assert.deepEqual(faces[0].face, validFace());
    assert.equal(faces[1].face, null);
    assert.equal(tracker.messages.some((m) => m.type === 'face'), false, 'pas d echo vers le suivi');
    const status = await camskin.commands['camskin.status']();
    assert.equal(status.trackers, 1);
    overlay.ws.close();
    tracker.ws.close();
  } finally {
    await camskin.stop();
  }
});

test('WebSocket : un overlay ne peut pas injecter de visage', async () => {
  const camskin = await start();
  try {
    const first = await connectWs(camskin.port, 'overlay');
    const second = await connectWs(camskin.port, 'overlay');
    first.ws.send(JSON.stringify({ type: 'face', face: validFace() }));
    await wait(60);
    assert.equal(second.messages.some((m) => m.type === 'face'), false);
    first.ws.close();
    second.ws.close();
  } finally {
    await camskin.stop();
  }
});

test('WebSocket : refuse une Origin etrangere, un Host rebinde et un role inconnu', async () => {
  const camskin = await start();
  try {
    await assert.rejects(connectWs(camskin.port, 'overlay', { Origin: 'https://evil.example' }), (e) => e.status === 403);
    await assert.rejects(connectWs(camskin.port, 'overlay', { Host: 'evil.example' }), (e) => e.status === 403);
    await assert.rejects(connectWs(camskin.port, 'admin'), (e) => e.status === 403);
  } finally {
    await camskin.stop();
  }
});

test('onTrackingDemand : demande quand un skin est actif, retire quand il disparait', async () => {
  const calls = [];
  const camskin = await start(undefined, { onTrackingDemand: (needed) => calls.push(needed) });
  try {
    await camskin.commands['camskin.set-skin']({ skin: DRAGON });
    await camskin.commands['camskin.set-skin']({ skin: FROG });
    await camskin.commands['camskin.set-skin']({ skin: 'none' });
    await camskin.commands['camskin.set-skin']({ skin: FROG, durationMs: 30 });
    await wait(100);
    assert.deepEqual(calls, [true, false, true, false]);
  } finally {
    await camskin.stop();
  }
});

test('arrêter l’intégration pendant un skin actif retire la demande de suivi (webcam libérée)', async () => {
  const calls = [];
  const camskin = await start(undefined, { onTrackingDemand: (needed) => calls.push(needed) });
  await camskin.commands['camskin.set-skin']({ skin: DRAGON, durationMs: 60000 });
  await camskin.stop();
  assert.deepEqual(calls, [true, false]);
});

test('arrêter l’intégration sans skin actif ne prévient pas l’hôte', async () => {
  const calls = [];
  const camskin = await start(undefined, { onTrackingDemand: (needed) => calls.push(needed) });
  await camskin.stop();
  assert.deepEqual(calls, []);
});

test('onCameraOutput : suit la fenetre de suivi qui alimente la camera virtuelle, jusqu a sa fermeture', async () => {
  const calls = [];
  const camskin = await start(undefined, { onCameraOutput: (active) => calls.push(active) });
  const say = (client, active) => client.ws.send(JSON.stringify({ type: 'camera', active }));
  try {
    const overlay = await connectWs(camskin.port, 'overlay');
    say(overlay, true);
    await wait(40);
    assert.deepEqual(calls, [], 'un overlay ne peut pas l annoncer');
    const first = await connectWs(camskin.port, 'tracker');
    say(first, false);
    say(first, true);
    say(first, true);
    await wait(40);
    assert.deepEqual(calls, [true]);
    // La fenetre est remplacee : la fermeture de l'ancienne n'arrete pas la nouvelle.
    const second = await connectWs(camskin.port, 'tracker');
    say(second, true);
    await wait(40);
    first.ws.close();
    await wait(40);
    assert.deepEqual(calls, [true]);
    second.ws.terminate();
    await wait(40);
    assert.deepEqual(calls, [true, false]);
  } finally {
    await camskin.stop();
  }
  assert.deepEqual(calls, [true, false]);
});

test('photo du decor : servie a la page seulement, 404 tant qu elle n existe pas', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'camskin-plate-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const plateFile = path.join(dir, 'plate.jpg');
  const camskin = await start(undefined, { plateFile });
  try {
    assert.equal((await get(camskin.port, '/plate.jpg')).status, 404);
    await fs.writeFile(plateFile, 'photo');
    const own = await get(camskin.port, '/plate.jpg', { 'Sec-Fetch-Site': 'same-origin' });
    assert.equal(own.body, 'photo');
    assert.equal(own.headers['content-type'], 'image/jpeg');
    assert.equal((await get(camskin.port, '/plate.jpg', { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  } finally {
    await camskin.stop();
  }
});

test('un port deja pris fait echouer le healthcheck sans lever a la creation', async () => {
  const first = await start();
  try {
    const second = createCamskinIntegration({ port: first.port });
    await assert.rejects(second.start(), { code: 'EADDRINUSE' });
    await assert.rejects(second.healthcheck());
    await second.stop();
  } finally {
    await first.stop();
  }
});

test('les commandes sont accessibles depuis le cloud via le registre', async () => {
  const registry = createIntegrationRegistry();
  const camskin = await start();
  try {
    registry.register(camskin);
    assert.ok(registry.listCommands({ source: 'cloud' }).includes('camskin.set-skin'));
    const result = await registry.dispatch('camskin.set-skin', { skin: DRAGON, durationMs: 1000 }, { source: 'cloud' });
    assert.equal(result.skin, DRAGON);
    const skins = await registry.dispatch('camskin.list-skins', {}, { source: 'cloud' });
    assert.equal(skins.skins.length, 2);
  } finally {
    await registry.stop();
  }
});

test('une cible `//`, une trame non masquée ou trop grosse ne font pas tomber le compagnon', { timeout: 10000 }, async () => {
  const { rawGet, rawUpgrade, UNMASKED_TEXT_FRAME, oversizedFrameHeader } = await import('./raw-ws.js');
  const camskin = await start();
  try {
    assert.equal(await rawGet(camskin.port, '//'), 400);
    const badTarget = await rawUpgrade(camskin.port, '//');
    assert.equal(badTarget.status, 403);
    const unmasked = await rawUpgrade(camskin.port, '/ws?role=tracker', { frame: UNMASKED_TEXT_FRAME });
    assert.equal(unmasked.status, 101);
    assert.equal(unmasked.closedByServer, true);
    const oversized = await rawUpgrade(camskin.port, '/ws?role=tracker', { frame: oversizedFrameHeader(64 * 1024) });
    assert.equal(oversized.status, 101);
    assert.equal(oversized.closedByServer, true);
    assert.equal((await get(camskin.port, '/state')).status, 200);
  } finally {
    await camskin.stop();
  }
});
