import test from 'node:test';
import assert from 'node:assert/strict';
import { createSerialQueue } from '../src/serial-queue.js';

test('la file exécute les tâches une à une, dans l’ordre', async () => {
  const queue = createSerialQueue();
  const events = [];
  const task = (name, ms) => async () => {
    events.push(`début ${name}`);
    await new Promise((resolve) => setTimeout(resolve, ms));
    events.push(`fin ${name}`);
    return name;
  };
  const results = await Promise.all([queue.run(task('a', 20)), queue.run(task('b', 1))]);
  assert.deepEqual(results, ['a', 'b']);
  assert.deepEqual(events, ['début a', 'fin a', 'début b', 'fin b']);
});

test('une tâche en échec rejette pour son appelant sans bloquer la suivante', async () => {
  const queue = createSerialQueue();
  const failed = queue.run(() => { throw new Error('échec attendu'); });
  const next = queue.run(() => 'ok');
  await assert.rejects(failed, /échec attendu/);
  assert.equal(await next, 'ok');
});
