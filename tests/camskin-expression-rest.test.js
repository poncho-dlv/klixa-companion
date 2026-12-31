import test from 'node:test';
import assert from 'node:assert/strict';
import { createExpressionRest } from '../src/integrations/camskin/web/expression-rest.js';

const run = (rest, blend, seconds) => {
  let out;
  for (let t = 0; t < seconds; t += 1 / 50) out = rest.update(blend, 1 / 50);
  return out;
};

test('repos du visage : des sourcils lus froncés au neutre ne donnent plus l’air fâché', () => {
  const rest = createExpressionRest();
  assert.ok(run(rest, { browDownLeft: 0.45 }, 5).browDownLeft < 0.02);
  // Un vrai froncement reste entier.
  assert.ok(run(rest, { browDownLeft: 0.9 }, 0.5).browDownLeft > 0.75);
});

test('repos du visage : une expression tenue ne s’efface pas', () => {
  const rest = createExpressionRest();
  run(rest, { mouthSmileLeft: 0.05 }, 5);
  assert.ok(run(rest, { mouthSmileLeft: 0.8 }, 60).mouthSmileLeft > 0.7);
});

test('repos du visage : une grimace au démarrage est vite oubliée', () => {
  const rest = createExpressionRest();
  run(rest, { browDownLeft: 0.9 }, 2);
  run(rest, { browDownLeft: 0.1 }, 20);
  assert.ok(run(rest, { browDownLeft: 0.7 }, 0.2).browDownLeft > 0.6);
});

test('repos du visage : mâchoire et regard inchangés, oubli à la demande', () => {
  const rest = createExpressionRest();
  assert.deepEqual(run(rest, { jawOpen: 0.4, eyeLookDownLeft: 0.3 }, 3), { jawOpen: 0.4, eyeLookDownLeft: 0.3 });
  run(rest, { browDownLeft: 0.5 }, 5);
  rest.reset();
  assert.ok(rest.update({ browDownLeft: 0.5 }, 0.02).browDownLeft > 0.45);
});
