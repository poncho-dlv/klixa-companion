import test from 'node:test';
import assert from 'node:assert/strict';
import { relayFaceFrame, MAX_OVERLAY_BUFFERED_BYTES } from '../src/integrations/camskin.js';
import { needsBodyTracking, toCatalog } from '../src/integrations/camskin/web/skins.js';
import { createLazyLoader } from '../src/integrations/camskin/web/lazy-loader.js';
import { decodeCalibration, encodeCalibration, manifestFingerprint } from '../src/integrations/camskin/web/calibration-store.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('relayFaceFrame saute un overlay qui ne lit plus (file d’envoi pleine) et les sockets fermées', () => {
  const sent = [];
  const overlay = (name, readyState, bufferedAmount) => ({ readyState, bufferedAmount, send: (frame) => sent.push([name, frame]) });
  const overlays = new Set([
    overlay('ok', 1, 0),
    overlay('presque-plein', 1, MAX_OVERLAY_BUFFERED_BYTES),
    overlay('fige', 1, MAX_OVERLAY_BUFFERED_BYTES + 1),
    overlay('ferme', 3, 0)
  ]);
  assert.equal(relayFaceFrame(overlays, 'trame'), 2);
  assert.deepEqual(sent.map(([name]) => name), ['ok', 'presque-plein']);
});

test('le corps est calculé si le skin posé par Klixa en a un, quel que soit le skin de l’aperçu', () => {
  const catalog = toCatalog([{ id: 'ci_AbCdEfGhIjKl', body: true }, { id: 'sans-corps', body: false }]);
  const needs = (state) => needsBodyTracking({ catalog, ...state });
  assert.equal(needs({ body: true, serverSkin: 'ci_AbCdEfGhIjKl', override: '' }), true);
  assert.equal(needs({ body: true, serverSkin: 'sans-corps', override: '' }), false);
  assert.equal(needs({ body: true, serverSkin: 'constructor', override: '' }), false);
  assert.equal(needs({ body: true, serverSkin: 'ci_AbCdEfGhIjKl', override: 'sans-corps' }), true);
  assert.equal(needs({ body: true, serverSkin: null, override: 'ci_AbCdEfGhIjKl' }), true);
  assert.equal(needs({ body: true, serverSkin: 'inconnu', override: '' }), false);
  assert.equal(needs({ body: true, serverSkin: null, override: '' }), false);
  assert.equal(needs({ body: false, serverSkin: 'ci_AbCdEfGhIjKl', override: '' }), false);
});

test('le chargeur paresseux retente après un échec, une fois le délai écoulé', async () => {
  let time = 0;
  let calls = 0;
  const errors = [];
  const loader = createLazyLoader(async () => {
    calls++;
    if (calls === 1) throw new Error('contexte WebGL indisponible');
    return { renderer: true };
  }, { retryMs: 1000, now: () => time, onError: (error) => errors.push(error.message) });

  assert.equal(loader.get(), null);
  assert.equal(loader.get(), null); // chargement en cours : pas de second appel
  await flush();
  assert.deepEqual(errors, ['contexte WebGL indisponible']);
  time = 500;
  assert.equal(loader.get(), null);
  await flush();
  assert.equal(calls, 1); // délai non écoulé
  time = 1500;
  assert.equal(loader.get(), null);
  await flush();
  assert.equal(calls, 2);
  assert.deepEqual(loader.get(), { renderer: true });
  assert.deepEqual(loader.current, { renderer: true });
});

test('le chargeur paresseux traite une exception synchrone comme un échec retentable', async () => {
  let time = 0;
  let calls = 0;
  const loader = createLazyLoader(() => { calls++; if (calls === 1) throw new Error('sync'); return 'ok'; }, { retryMs: 10, now: () => time });
  loader.get();
  await flush();
  time = 20;
  loader.get();
  await flush();
  assert.equal(loader.current, 'ok');
});

test('un calibrage mémorisé n’est réappliqué que sur le manifeste sur lequel il a été réglé', () => {
  const manifest = { scale: 1, body: { thickness: 1 } };
  const base = manifestFingerprint(manifest);
  assert.equal(base, manifestFingerprint(structuredClone(manifest)));
  const raw = encodeCalibration(base, { transform: { scale: 2 } });
  assert.deepEqual(decodeCalibration(raw, base), { patch: { transform: { scale: 2 } }, stale: false });

  const updated = manifestFingerprint({ scale: 1, body: { thickness: 1.2 } });
  assert.notEqual(updated, base);
  assert.deepEqual(decodeCalibration(raw, updated), { patch: null, stale: true });
  // Ancien format (sans empreinte) ou illisible : caduc.
  assert.deepEqual(decodeCalibration(JSON.stringify({ transform: { scale: 2 } }), base), { patch: null, stale: true });
  assert.deepEqual(decodeCalibration('{', base), { patch: null, stale: true });
  assert.deepEqual(decodeCalibration(null, base), { patch: null, stale: false });
});
