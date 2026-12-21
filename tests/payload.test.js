import test from 'node:test';
import assert from 'node:assert/strict';
import { INVALID_PAYLOAD, normalizePayload, optionalString, requiredString } from '../src/payload.js';
import { createIntegrationRegistry } from '../src/integration-registry.js';
import { createDevicesIntegration } from '../src/integrations/devices.js';
import { toPublicError } from '../src/public-error.js';

const invalid = { code: INVALID_PAYLOAD };

test('normalizePayload : absent → {}, objet gardé, tout le reste refusé', () => {
  assert.deepEqual(normalizePayload(undefined), {});
  assert.deepEqual(normalizePayload(null), {});
  const payload = { a: 1 };
  assert.equal(normalizePayload(payload), payload);
  for (const value of ['texte', 42, true, [1, 2]]) assert.throws(() => normalizePayload(value), invalid);
});

test('requiredString : chaîne ou nombre, sans espaces, premier champ présent, refus typé sinon', () => {
  assert.equal(requiredString({ sceneName: '  Live ' }, 'sceneName', 'manquant'), 'Live');
  assert.equal(requiredString({ id: 12 }, ['actionId', 'id'], 'manquant'), '12');
  assert.equal(requiredString({ actionId: '', id: 'abc' }, ['actionId', 'id'], 'manquant'), 'abc');
  assert.throws(() => requiredString({}, 'sceneName', 'sceneName manquant'), { code: INVALID_PAYLOAD, message: 'sceneName manquant' });
  assert.throws(() => requiredString({ sceneName: '   ' }, 'sceneName', 'manquant'), invalid);
  // Un objet n'est plus converti en "[object Object]".
  assert.throws(() => requiredString({ sceneName: { toString: () => 'Live' } }, 'sceneName', 'manquant'), invalid);
  assert.throws(() => requiredString({ sceneName: 'x'.repeat(513) }, 'sceneName', 'manquant'), invalid);
  assert.equal(requiredString({ sceneName: 'x'.repeat(20) }, 'sceneName', 'manquant', { maxLength: 20 }).length, 20);
});

test('optionalString : vide si absent, refus typé si ce n’est pas du texte', () => {
  assert.equal(optionalString({}, 'overlayBase'), '');
  assert.equal(optionalString({ overlayBase: ' https://a.b ' }, 'overlayBase'), 'https://a.b');
  assert.throws(() => optionalString({ overlayBase: ['x'] }, 'overlayBase'), invalid);
});

test('registre : un payload qui n’est pas un objet est refusé avant la commande, avec un message transmis au client', async () => {
  const registry = createIntegrationRegistry();
  let calls = 0;
  registry.register({ id: 'demo', commands: { 'demo.run': async (payload) => { calls += 1; return payload; } } });
  assert.deepEqual(await registry.dispatch('demo.run', null), {});
  const error = await registry.dispatch('demo.run', 'texte', { source: 'cloud' }).then(() => null, (err) => err);
  assert.equal(error.code, INVALID_PAYLOAD);
  assert.equal(toPublicError(error).code, INVALID_PAYLOAD);
  assert.equal(calls, 1);
});

test('devices.trigger : champs requis validés, types refusés avant l’appareil', async () => {
  const triggered = [];
  const hub = { trigger: async (...args) => { triggered.push(args); return { ok: true }; }, list: () => [], getElement: () => null, stop: () => {} };
  const devices = createDevicesIntegration(hub, { list: () => [] });
  await assert.rejects(devices.commands['devices.trigger']({ deviceId: 'smoke', elementId: 'relay' }), invalid);
  await assert.rejects(devices.commands['devices.trigger']({ deviceId: { id: 'smoke' }, elementId: 'relay', action: 'trigger' }), invalid);
  await devices.commands['devices.trigger']({ deviceId: ' smoke ', elementId: 'relay', action: 'trigger', payload: { durationMs: 300 } });
  assert.deepEqual(triggered, [['smoke', 'relay', 'trigger', { payload: { durationMs: 300 }, data: undefined }]]);
  await devices.stop();
});
