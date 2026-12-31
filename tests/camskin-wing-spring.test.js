import test from 'node:test';
import assert from 'node:assert/strict';
import { createWingSpring } from '../src/integrations/camskin/web/wing-spring.js';

const rest = { x: 0, y: 0, roll: 0 };
const play = (spring, anchor, seconds, fps = 30) => Array.from({ length: Math.round(seconds * fps) }, () => spring.step(anchor, 1 / fps));

test('ailes : immobiles quand le buste ne bouge pas', () => {
  for (const pair of play(createWingSpring(), { x: 3, y: -2, roll: 0.2 }, 1)) assert.deepEqual(pair.map(Math.abs), [0, 0]);
});

test('ailes : le buste monte, elles traînent vers le bas, dépassent un peu puis se posent', () => {
  const spring = createWingSpring();
  play(spring, rest, 0.2);
  const swing = play(spring, { ...rest, y: 0.2 }, 3).map(([left]) => left);
  assert.ok(Math.min(...swing) < -0.05, 'traîne');
  assert.ok(Math.max(...swing) > 0.005, 'dépasse');
  assert.ok(Math.abs(swing.at(-1)) < 0.001, 'se pose');
});

test('ailes : le buste s’incline vers la gauche (aile gauche en haut), la gauche reste en bas et la droite en haut', () => {
  const spring = createWingSpring();
  play(spring, rest, 0.2);
  const [left, right] = spring.step({ ...rest, roll: 0.3 }, 1 / 30);
  assert.ok(left < 0 && right > 0);
});

test('ailes : même balancement à 30 et 60 images par seconde, borné, et rien après une longue coupure', () => {
  const [slow, fast] = [30, 60].map((fps) => {
    const spring = createWingSpring();
    play(spring, rest, 0.2, fps);
    return play(spring, { ...rest, y: 0.2 }, 0.5, fps).at(-1)[0];
  });
  assert.ok(Math.abs(slow - fast) < 0.01);
  const spring = createWingSpring();
  play(spring, rest, 0.2);
  assert.ok(play(spring, { x: 50, y: 50, roll: 1 }, 1).flat().every((a) => Math.abs(a) <= 0.4));
  assert.deepEqual(spring.step({ x: 9, y: 9, roll: 0 }, 2).map(Math.abs), [0, 0]);
});
