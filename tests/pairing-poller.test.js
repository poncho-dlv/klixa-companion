import test from 'node:test';
import assert from 'node:assert/strict';
import { createPairingPoller } from '../desktop/pairing-poller.js';

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

function jsonResponse(data) {
  return { ok: true, status: 200, json: async () => data };
}

test('une seule requête de poll à la fois : pas de « expired » après un « claimed » lent', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  let calls = 0;
  const results = [];
  const fetchImpl = async () => {
    calls++;
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await tick(30); // requête plus lente que l'intervalle
    inFlight--;
    return jsonResponse(calls === 1 ? { ok: true, status: 'claimed', token: 't' } : { ok: true, status: 'expired' });
  };
  const poller = createPairingPoller({ baseUrl: 'https://x', deviceCode: 'd', intervalMs: 5, fetchImpl, onResult: (data) => results.push(data.status) });
  await tick(120);
  poller.stop();
  assert.equal(maxInFlight, 1);
  assert.equal(calls, 1);
  assert.deepEqual(results, ['claimed']);
  assert.equal(poller.isActive(), false);
});

test('« Annuler » pendant une requête : le résultat est ignoré et la requête interrompue', async () => {
  let aborted = false;
  const results = [];
  const fetchImpl = (_url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(signal.reason); });
    setTimeout(() => resolve(jsonResponse({ ok: true, status: 'claimed' })), 50);
  });
  const poller = createPairingPoller({ baseUrl: 'https://x', deviceCode: 'd', intervalMs: 1, fetchImpl, onResult: (data) => results.push(data.status) });
  await tick(10);
  poller.stop();
  await tick(80);
  assert.equal(aborted, true);
  assert.deepEqual(results, []);
});

test('une requête bloquée est interrompue par le timeout, puis le poll reprend', async () => {
  let calls = 0;
  const errors = [];
  const results = [];
  const fetchImpl = (_url, { signal }) => {
    calls++;
    if (calls === 1) return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    return Promise.resolve(jsonResponse({ ok: true, status: 'pending' }));
  };
  const poller = createPairingPoller({
    baseUrl: 'https://x', deviceCode: 'd', intervalMs: 5, timeoutMs: 20, fetchImpl,
    onResult: (data) => results.push(data.status),
    onError: (error) => errors.push(error)
  });
  await tick(100);
  poller.stop();
  assert.equal(errors.length, 1);
  assert.ok(calls >= 2, `${calls} appels`);
  assert.deepEqual(results, []);
});
