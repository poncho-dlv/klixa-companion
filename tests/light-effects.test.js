import test from 'node:test';
import assert from 'node:assert/strict';
import { createLightEffectCoordinator } from '../src/integrations/light-effects.js';
import { MAX_HOLD_MS } from '../src/integrations/light-utils.js';

const flush = async () => {
  for (let index = 0; index < 5; index += 1) await new Promise((resolve) => setImmediate(resolve));
};

function makeCoordinator({ origin = { on: true, color: 'blanc' }, failRestore = false } = {}) {
  const timers = [];
  const restored = [];
  const reads = [];
  const coordinator = createLightEffectCoordinator({
    readState: async (id) => {
      reads.push(id);
      return origin;
    },
    restore: async (id, state) => {
      if (failRestore) throw new Error('bridge injoignable');
      restored.push([id, state]);
    },
    setTimer: (fn, ms) => {
      const timer = { fn, ms };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => { timer.cleared = true; }
  });
  return { coordinator, timers, restored, reads };
}

const write = (ids) => async () => ids;

test('maintien : restaure l’origine à l’échéance puis libère la lampe', async () => {
  const { coordinator, timers, restored } = makeCoordinator();
  assert.deepEqual(await coordinator.hold(['l1'], 3000, { on: true, color: 'rouge' }, write(['l1'])), ['l1']);
  assert.equal(timers[0].ms, 3000);
  timers[0].fn();
  await flush();
  assert.deepEqual(restored, [['l1', { on: true, color: 'blanc' }]]);
  assert.equal(coordinator.size, 0);
});

test('un second maintien garde l’origine (une seule lecture) et ré-arme le timer', async () => {
  const { coordinator, timers, restored, reads } = makeCoordinator();
  await coordinator.hold(['l1'], 3000, { color: 'rouge' }, write(['l1']));
  await coordinator.hold(['l1'], 5000, { color: 'bleu' }, write(['l1']));
  assert.deepEqual(reads, ['l1']);
  assert.equal(timers[0].cleared, true);
  timers[1].fn();
  await flush();
  assert.deepEqual(restored, [['l1', { on: true, color: 'blanc' }]]);
});

test('un état permanent annule le maintien : aucune restauration ne part', async () => {
  const { coordinator, timers, restored } = makeCoordinator();
  await coordinator.hold(['l1'], 3000, { color: 'rouge' }, write(['l1']));
  coordinator.setPermanent('l1', { color: 'bleu' });
  assert.equal(timers[0].cleared, true);
  assert.equal(coordinator.size, 0);
  timers[0].fn();
  await flush();
  assert.deepEqual(restored, []);
});

test('durée bornée (1 ms à 24 h), restauration en échec sans exception, origine illisible : pas de restauration armée', async () => {
  const { coordinator, timers } = makeCoordinator({ failRestore: true });
  await coordinator.hold(['l1'], 0, { color: 'rouge' }, write(['l1']));
  await coordinator.hold(['l2'], MAX_HOLD_MS * 10, { color: 'rouge' }, write(['l2']));
  assert.deepEqual(timers.map((timer) => timer.ms), [1, MAX_HOLD_MS]);
  timers[0].fn();
  await flush();

  const unreadable = makeCoordinator({ origin: null });
  assert.deepEqual(await unreadable.coordinator.hold(['l1'], 1000, { color: 'rouge' }, write(['l1'])), []);
  assert.equal(unreadable.timers.length, 0);
});

test('une lampe que `apply` n’a pas pu écrire n’arme pas de restauration', async () => {
  const { coordinator, timers } = makeCoordinator();
  assert.deepEqual(await coordinator.hold(['l1', 'l2'], 1000, { color: 'rouge' }, write(['l2'])), ['l2']);
  assert.equal(timers.length, 1);
  assert.equal(coordinator.size, 1);
});

test('clear : plus aucune restauration programmée', async () => {
  const { coordinator, timers } = makeCoordinator();
  await coordinator.hold(['l1', 'l2'], 1000, { color: 'rouge' }, write(['l1', 'l2']));
  coordinator.clear();
  assert.ok(timers.every((timer) => timer.cleared));
  assert.equal(coordinator.size, 0);
});
