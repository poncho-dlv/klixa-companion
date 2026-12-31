import test from 'node:test';
import assert from 'node:assert/strict';
import { BODY_JOINT, BODY_LANDMARKS } from '../src/integrations/camskin/web/body-rig.js';
import { createHiddenFace } from '../src/integrations/camskin/web/hidden-face.js';

const J = BODY_JOINT;
const POSE = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 4, -60, 1];
const TILTED = [0.8, 0.6, 0, 0, -0.6, 0.8, 0, 0, 0, 0, 1, 0, 0, 4, -40, 1];

/** Personne de face, carrure `gap` (part de la largeur) ; `dx` : tout le corps déplacé. */
function frame({ u = 120, dx = 0, gap = 0.25, over = false, ...extra } = {}) {
  const body = BODY_LANDMARKS.map(() => [0.5 + dx, 0.6, 0, 0.9]);
  body[J.shoulderL] = [0.5 + gap / 2 + dx, 0.75, 0, 1];
  body[J.shoulderR] = [0.5 - gap / 2 + dx, 0.75, 0, 1];
  const hand = Array.from({ length: 21 }, () => [over ? 0.5 + dx : 0.2, over ? 0.4 : 0.9, 0]);
  return { w: 1920, h: 1080, cx: 960 + dx * 1920, cy: 432, u, angle: 0, jaw: 0, lip: 0, nose: { x: 960, y: 490 }, mouth: { x: 960, y: 520 }, look: { x: 0, y: 0 }, oval: [], pose: POSE, blend: {}, body, hands: [null, hand], ...extra };
}

/** Joue `image` de `from` à `to` ; rend la dernière trame. */
function play(face, image, from, to) {
  let last = null;
  for (let t = from; t <= to + 1e-9; t += 0.05) last = face.step(image(t), t);
  return last;
}

const guessed = { u: 165, pose: TILTED, blend: { jawOpen: 1 }, jaw: 1, lip: 0.4, over: true };

for (const [who, gap, u] of [['adulte de près', 0.25, 120], ['enfant, épaules étroites', 0.12, 80], ['large carrure, loin', 0.16, 50]]) {
  test(`mains devant les yeux : la tête garde sa taille et sa pose (${who})`, () => {
    const face = createHiddenFace();
    play(face, () => frame({ gap, u }), 0, 1);
    const shown = play(face, () => frame({ ...guessed, gap, u: u * 1.38 }), 1.05, 2);
    assert.equal(shown.u, u);
    assert.deepEqual(shown.pose, POSE);
    assert.deepEqual([shown.blend, shown.jaw, shown.lip], [{}, 0, 0]);
    assert.ok(shown.hands[1], 'les mains restent suivies');
  });
}

test('visage perdu derrière les mains : même maintien, la tête suit les épaules', () => {
  const face = createHiddenFace();
  play(face, () => frame(), 0, 1);
  const { pose: _pose, ...lost } = frame({ ...guessed, dx: 0.05, lost: true });
  const shown = face.step(lost, 1.05);
  assert.equal(shown.lost, undefined);
  assert.equal(shown.cx, 960 + 96);
  assert.ok(shown.pose[12] > 4 && shown.pose[12] < 6, 'déplacement en centimètres');
});

test('visage bien suivi derrière une main, ou approché de la caméra : rien n’est changé', () => {
  const face = createHiddenFace();
  play(face, () => frame(), 0, 1);
  const drinking = frame({ u: 138, over: true });
  assert.equal(face.step(drinking, 1.05), drinking);
  const closer = createHiddenFace();
  play(closer, () => frame(), 0, 1);
  const leaning = frame({ u: 170 });
  assert.equal(closer.step(leaning, 1.05), leaning, 'sans main devant le visage');
});

test('les mains s’écartent, ou le visage redevient crédible : le vrai visage revient', () => {
  const face = createHiddenFace();
  play(face, () => frame(), 0, 1);
  play(face, () => frame(guessed), 1.05, 2);
  const clear = frame({ u: 121 });
  assert.equal(face.step(clear, 2.05), clear);
  play(face, () => frame(guessed), 2.1, 3);
  const peeking = frame({ u: 121, over: true });
  assert.notEqual(face.step(peeking, 3.05), peeking, 'une seule image ne suffit pas');
  assert.equal(play(face, () => peeking, 3.1, 3.6), peeking);
});

test('visage caché : sans repère, sans corps ou sans visage, la trame passe telle quelle', () => {
  const face = createHiddenFace();
  assert.equal(face.step(null, 0), null);
  const alone = frame({ body: null });
  assert.equal(face.step(alone, 0.05), alone);
  const first = frame({ ...guessed, lost: true });
  assert.equal(face.step(first, 0.1), first);
  play(face, () => frame(), 0.2, 1);
  face.reset();
  const after = frame(guessed);
  assert.equal(face.step(after, 1.05), after);
});
