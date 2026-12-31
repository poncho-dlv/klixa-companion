// Gestes de la personne reproduits par l'avatar : règles mesurées sur des vidéos de vrais gestes, assis et debout.
import test from 'node:test';
import assert from 'node:assert/strict';
import { akimbo, armLength, armStraightness, crossedArms, facingPalms, joinHands, onEar, onEyes, pressPalms, shrugLift, straighten, torsoTurn } from '../src/integrations/camskin/web/avatar-rig.js';
import { BODY_JOINT, blendSkeleton, paceDepth, solveBody } from '../src/integrations/camskin/web/body-rig.js';
import { assignHands } from '../src/integrations/camskin/web/hand-assign.js';
import { createHandHold } from '../src/integrations/camskin/web/hand-hold.js';
import { createMouthMotion } from '../src/integrations/camskin/web/mouth-motion.js';
import { createShoulderShrug } from '../src/integrations/camskin/web/shoulder-shrug.js';

const J = BODY_JOINT;
const VIEW = { w: 1920, h: 1080 };
const DT = 1 / 60;
const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} attendu ${b}`);

/** Personne de face, bras le long du corps, poignets sous l'image. `overrides` : points remplacés. */
function person(overrides = {}) {
  const body = [];
  const points = {
    nose: [0.5, 0.4, -0.2, 1], earL: [0.53, 0.4, -0.1, 1], earR: [0.47, 0.4, -0.1, 1],
    shoulderL: [0.6, 0.6, 0, 1], shoulderR: [0.4, 0.6, 0, 1], elbowL: [0.62, 0.9, 0, 0.9], elbowR: [0.38, 0.9, 0, 0.9],
    wristL: [0.62, 1.2, 0, 0.05], wristR: [0.38, 1.2, 0, 0.05], pinkyL: [0.62, 1.25, 0, 0.05], pinkyR: [0.38, 1.25, 0, 0.05],
    indexL: [0.62, 1.25, 0, 0.05], indexR: [0.38, 1.25, 0, 0.05], hipL: [0.57, 1.1, 0, 0.1], hipR: [0.43, 1.1, 0, 0.1], ...overrides
  };
  for (const [name, point] of Object.entries(points)) body[J[name]] = point;
  return body;
}
/** Main de 21 points, doigts vers le haut, dont la paume mesure `palm` (fraction de la hauteur). */
const handUp = (x, y, side, palm = 0.08) => ({ side, lm: Array.from({ length: 21 }, (_, i) => [x, y - (i === 0 ? 0 : palm), 0]) });
const solve = (overrides) => solveBody(person(overrides), VIEW, 60);

test('buste : tourné autant que la personne, sans pencher de profil', () => {
  near(torsoTurn([40, 0, 0]).yaw, 0);
  near(torsoTurn([40, 8, 0]).roll, Math.atan2(8, 40));
  // Presque de profil, l'écart de hauteur des épaules à l'image n'est plus une pente.
  near(torsoTurn([4, 8, -39]).roll, 0, 0.02);
  assert.ok(torsoTurn([20, 0, -35]).yaw > 0.8 && torsoTurn([20, 0, 35]).yaw < -0.8);
});

test('buste : de dos, il reste tourné du côté où il l’était', () => {
  assert.ok(torsoTurn([-30, 0, 20], 0.9).yaw > 0.8);
  assert.ok(torsoTurn([-30, 0, -20], -0.9).yaw < -0.8);
  assert.equal(torsoTurn([0, 0, 0], 0.4).yaw, 0.4);
});

test('haussement d’épaules : reconnu pour un cou long ou court, pas pour une tête baissée', () => {
  const rest = { height: -1, width: 0.4, pitchDeg: 0, turn: 0 };
  for (const neck of [0.3, 0.5, 0.7]) {
    const shrug = createShoulderShrug();
    const calm = () => { for (let i = 0; i < 300; i++) near(shrug.step({ ...rest, neck }, DT), 0); };
    calm();
    assert.ok(shrug.step({ ...rest, neck: neck - 0.1, height: -0.9 }, DT) > 0.15, `cou ${neck}`);
    calm();
    near(shrug.step({ ...rest, neck: neck - 0.1, height: -0.9, pitchDeg: -15 }, DT), 0);
    calm();
    near(shrug.step({ ...rest, neck: neck - 0.1 }, DT), 0, 0.001);
    near(shrug.step({ ...rest, neck, height: -0.9 }, DT), 0, 0.001);
    // Buste de profil ou mesure absente : rien à en dire.
    assert.equal(shrug.step({ ...rest, neck: neck - 0.1, height: -0.9, turn: 0.9 }, DT), 0);
    assert.equal(shrug.step({ ...rest, neck: null }, DT), 0);
    shrug.reset();
    assert.equal(shrug.step({ ...rest, neck: neck - 0.1, height: -0.9 }, DT), 0);
  }
  // Personne qui s'approche : sa carrure grandit à l'image, ses épaules n'ont pas monté.
  const closer = createShoulderShrug();
  closer.step({ ...rest, neck: 0.7, height: -1.8, width: 0.3 }, DT);
  for (let i = 0; i < 60; i++) near(closer.step({ ...rest, neck: 0.55, height: -1.3 }, DT), 0);
  // Petit haussement (0,035 largeur d'épaules) juste après un geste qui raccourcissait le cou : encore bien visible.
  const small = createShoulderShrug();
  for (let i = 0; i < 180; i++) small.step({ ...rest, neck: 0.4 }, DT);
  for (let i = 0; i < 60; i++) small.step({ ...rest, neck: 0.5 }, DT);
  assert.ok(shrugLift(small.step({ ...rest, neck: 0.465, height: -0.965 }, DT), 0.4) > 6);
  // Haussements enchaînés, presque effacés par le suivi (0,02 d'amplitude) : ils se voient quand même, un bruit non.
  const wave = (size) => {
    const shrug = createShoulderShrug();
    let most = 0;
    for (let i = 0; i < 300; i++) {
      const up = Math.sin(i * DT * 2 * Math.PI * 2.5) * size;
      const out = shrug.step({ ...rest, neck: 0.5 - up, height: -1 + up }, DT);
      if (i > 120) most = Math.max(most, out);
    }
    return most;
  };
  assert.ok(wave(0.01) > 0.08, `${wave(0.01)}`);
  assert.ok(wave(0.002) < 0.01);
  assert.equal(shrugLift(0, 0.3), 0);
  assert.ok(shrugLift(0.1, 0.3) > 15 && shrugLift(5, 0.3) <= 28);
});

test('bras tendu : le modèle tend aussi le sien, plié il ne bouge pas', () => {
  const straight = { shoulder: [0, 0, 0], elbow: [25, 0, 0], wrist: [50, 0, 0], hasElbow: true, hasWrist: true };
  const bent = { ...straight, wrist: [25, 25, 0] };
  assert.equal(armStraightness(straight), 1);
  assert.equal(armStraightness(bent), 0);
  near(straighten([0, 0, 0], [36, 0, 0], 40, 1)[0], 40);
  near(straighten([0, 0, 0], [20, 0, 0], 40, 1)[0], 26); // borné : la main ne vise pas trop loin de sa place
  assert.deepEqual(straighten([0, 0, 0], [36, 0, 0], 40, 0), [36, 0, 0]);
  assert.deepEqual(straighten([0, 0, 0], [45, 0, 0], 40, 1), [45, 0, 0]);
  // Longueur du bras : celle de la personne, ou l'habituelle si une partie est cachée.
  assert.equal(armLength(bent, 54), 50);
  assert.equal(armLength({ ...bent, hasElbow: false }, 54), 54);
});

const handOf = (x, tipX = x, thumb = [0, 0, -1]) => ({ wrist: [x, 0, -50], tip: [tipX, 18, -50], thumb });

test('mains jointes : elles se touchent aussi sur un modèle aux épaules larges', () => {
  const wrists = [[15, 0, -50], [-15, 0, -40]];
  // Mains de la personne à 5 cm l'une de l'autre, mains du modèle deux fois plus grandes : 10 cm.
  const [left, right] = joinHands([handOf(2.5), handOf(-2.5)], wrists, 36);
  near(left[0] - right[0], 10);
  near(left[0] + right[0], 0);
  near(left[2] - right[2], 0);
  // Mains écartées, ou modèle dont les mains sont déjà plus proches : rien ne change.
  assert.equal(joinHands([handOf(30), handOf(-30)], wrists, 36), wrists);
  const close = [[2, 0, -50], [-2, 0, -50]];
  assert.equal(joinHands([handOf(3), handOf(-3)], close, 36), close);
  assert.equal(joinHands([{ wrist: [0, 0, 0], tip: [0, 0, 0] }, { wrist: [0, 0, 0], tip: [0, 0, 0] }], wrists, 36), wrists);
});

test('paumes face à face : applaudir ou prier, ni un cœur ni un double salut', () => {
  assert.deepEqual(facingPalms([handOf(3), handOf(-3)]), { facing: 1, contact: 1 });
  assert.equal(facingPalms([handOf(7, -8), handOf(-7, 8)]).facing, 0, 'cœur : doigts inclinés l’un vers l’autre');
  assert.equal(facingPalms([handOf(9, 9, [-1, 0, 0]), handOf(-9, -9, [1, 0, 0])]).facing, 0, 'paumes vers la caméra');
  assert.deepEqual(facingPalms([handOf(20), handOf(-20)]), { facing: 0, contact: 0 }, 'mains écartées');
  assert.equal(facingPalms([{ wrist: [0, 0, 0], tip: [0, 0, 0], thumb: [0, 0, -1] }, handOf(5)]).facing, 0);
  // Claquement vu par une webcam : bouts de doigts qui se touchent, poignets encore écartés, paumes lues vers la caméra.
  assert.ok(facingPalms([handOf(7, 1.5, [-1, 0, 0]), handOf(-7, -1.5, [1, 0, 0])]).contact > 0.9);
});

test('applaudir : les paumes du modèle se touchent, à l’épaisseur de ses mains près', () => {
  const [left, right] = pressPalms([
    { wrist: [8, 0, -50], dir: [-0.2, 0.98, 0], palm: [-1, 0, 0], length: 20, depth: 2 },
    { wrist: [-6, 2, -50], dir: [0.2, 0.98, 0], palm: [1, 0, 0], length: 20, depth: 2 }
  ]);
  near(left.wrist[0] - right.wrist[0], 4);
  near(left.wrist[1], right.wrist[1]);
  near(left.dir[1], 1);
  assert.deepEqual(left.dir, right.dir);
});

test('main sur l’oreille : reconnue contre la tête, pas pour des paumes montrées, boire ou un coucou', () => {
  const head = [0, 0, -60];
  const hand = (aside, tip, height, ahead) => ({ wrist: [2 * aside - tip, height - 0.8, ahead].map((c, i) => c * 11 + head[i]), tip: [tip, height + 0.8, ahead].map((c, i) => c * 11 + head[i]) });
  const ear = (...args) => onEar(hand(...args), head, 11, 0);
  assert.ok(ear(1.25, 1.05, 0, 0.1) > 0.95);
  assert.ok(ear(1.15, 1.12, -0.4, 0.2) > 0.95);
  assert.ok(onEar(hand(-1.25, -1.05, 0, 0.1), head, 11, 1) > 0.95, 'main droite, de l’autre côté');
  assert.equal(ear(-1.25, -1.05, 0, 0.1), 0, 'main gauche sur l’oreille droite');
  assert.equal(ear(1.7, 1.6, -0.45, 1.4), 0, 'paumes vers la caméra');
  assert.equal(ear(2, 1.7, -0.5, 1.6), 0, 'coucou');
  assert.equal(ear(0.95, 0.68, -0.3, 0.3), 0, 'boire');
  assert.equal(ear(1, 0.6, 1.1, -2.5), 0, 'nuque');
  const led = (...args) => onEar(hand(...args), head, 11, 0, { on: 1, recent: 0 });
  const leaving = (...args) => onEar(hand(...args), head, 11, 0, { on: 1, recent: 1 });
  assert.ok(leaving(0.83, 0.72, -0.08, 0) > 0.95, 'en partant vers la nuque : des doigts penchés vers la tête ne l’en décollent pas');
  assert.ok(led(0.8, 0.67, 0.1, -0.06) < 0.1, 'mains devant les yeux');
  assert.ok(onEyes(hand(0.53, 0.4, 0, 0.7), head, 11) > 0.7);
  assert.equal(onEyes(hand(0.85, 0.9, 0, 0.3), head, 11), 0, 'main sur l’oreille');
  assert.equal(onEyes(hand(0.5, 0.4, -1.5, 0.5), head, 11), 0, 'main sous le menton');
  assert.ok(led(0.94, 0.71, -0.5, 0.05) > 0.95);
  assert.equal(led(0.3, 0.1, 0, 0.5), 0, 'main passée devant les yeux');
});

test('main sur la hanche : coude écarté et main ramenée, pas les mains jointes devant soi ni sur le ventre', () => {
  assert.equal(akimbo([0.44, -0.28, -0.1], [0.17, -0.85, -0.2]), 1);
  assert.equal(akimbo([0.13, -0.62, 0.1], [-0.1, -1, 0.05]), 0, 'mains jointes, coudes au corps');
  assert.equal(akimbo([0.4, -0.45, 0.1], [0, -0.7, 0.4]), 0, 'main sur le ventre');
  assert.equal(akimbo([0.3, -0.5, 0], [0.35, -1.1, 0]), 0, 'bras le long du corps');
  assert.equal(akimbo([0.4, -0.2, 0], [0.1, -0.1, 0]), 0, 'main devant le buste');
});

test('bras croisés : poignets qui se dépassent, pas des mains jointes ni un geste devant soi', () => {
  assert.equal(crossedArms([[-0.67, -0.57, 0], [-0.84, -0.55, 0.05]]), 1);
  assert.equal(crossedArms([[-0.59, -0.6, 0], [-0.8, -0.4, 0.1]]), 1);
  assert.equal(crossedArms([[-0.45, -0.8, 0.2], [-0.48, -0.8, 0.2]]), 0, 'mains jointes');
  assert.equal(crossedArms([[-0.14, -0.2, 0.4], [-0.74, -0.2, 0.3]]), 0, 'une seule main passe de l’autre côté');
  assert.equal(crossedArms([[-0.7, 0.3, 0.2], [-0.8, 0.3, 0.2]]), 0, 'poignets croisés au-dessus des épaules');
  assert.equal(crossedArms([[-0.7, -1.3, 0], [-0.8, -1.3, 0]]), 0, 'poignets croisés sur les genoux');
});

test('bouche : les syllabes rapides se voient, une bouche tenue ouverte ou fermée ne change pas', () => {
  const mouth = createMouthMotion();
  for (let t = 0; t < 1; t += DT) assert.equal(mouth.step(0, DT), 0);
  // Parole rapide : 5 syllabes par seconde, lèvres jamais refermées.
  const seen = [];
  for (let t = 0; t < 2; t += DT) seen.push(mouth.step(0.45 + 0.07 * Math.sin(2 * Math.PI * 5 * t), DT));
  const talk = seen.slice(60);
  assert.ok(Math.max(...talk) - Math.min(...talk) > 0.3, `variation ${Math.max(...talk) - Math.min(...talk)}`);
  let held = 0;
  for (let t = 0; t < 4; t += DT) held = mouth.step(0.45, DT);
  near(held, 0.45);
  for (let t = 0; t < 1; t += DT) held = mouth.step(3, DT);
  assert.ok(held <= 1);
  assert.equal(mouth.step(0, DT), 0, 'lèvres fermées : fermée aussitôt');
});

test('corps : un coude levé est cru même à peine visible', () => {
  const high = { elbowL: [0.62, 0.25, 0, 0.2], wristL: [0.62, -0.1, 0, 0.1] };
  const { arms } = solve(high);
  assert.ok(arms[0].elbow[1] > arms[0].shoulder[1] && arms[0].wrist[1] > arms[0].elbow[1], 'bras en l’air');
  assert.ok(arms[0].hidden < 0.2);
  // Aussi mal vu, mais en bas : le modèle range là les membres cachés, le bras pend.
  const low = solve({ elbowL: [0.8, 0.8, 0, 0.2], wristL: [0.9, 1.1, 0, 0.1] }).arms[0];
  near(low.elbow[0], low.shoulder[0]);
  near(low.hidden, 1);
});

test('corps : poignet hors de l’image, l’avant-bras garde la direction du coude bien vu', () => {
  const inwards = solve({ elbowL: [0.7, 0.85, 0, 0.95], wristL: [0.55, 1.1, 0, 0.1] }).arms[0];
  assert.ok(inwards.wrist[0] < inwards.elbow[0] - 5, 'main ramenée vers la hanche');
  const outwards = solve({ elbowL: [0.65, 0.85, 0, 0.95], wristL: [0.8, 1.1, 0, 0.1] }).arms[0];
  assert.ok(outwards.wrist[0] > outwards.elbow[0] + 5);
});

test('corps : la carrure ne rétrécit pas de profil', () => {
  const front = solve();
  const side = solve({ shoulderL: [0.53, 0.6, -0.17, 1], shoulderR: [0.47, 0.6, 0.17, 1] });
  assert.ok(side.shoulderWidth > front.shoulderWidth * 0.75, `${side.shoulderWidth} contre ${front.shoulderWidth}`);
  // Une mesure trop petite n'est suivie que très lentement, une plus grande vite.
  const wider = blendSkeleton(front, { ...front, scale: front.scale * 1.5 }, 0.5, DT).scale - front.scale;
  const thinner = front.scale - blendSkeleton(front, { ...front, scale: front.scale * 0.5 }, 0.5, DT).scale;
  assert.ok(wider > 10 * thinner && thinner > 0);
});

test('corps : la hauteur du cou se mesure en largeurs d’épaules', () => {
  near(solve().neck, 0.2 / ((0.2 * 16) / 9));
  assert.equal(solveBody(person(), VIEW, 60, { rootAtShoulders: true }).neck, null);
});

test('corps : la distance ne change pas plus vite qu’une personne ne bouge', () => {
  near(paceDepth(200, 100, 0.1), 103.5);
  near(paceDepth(20, 100, 0.1), 80);
  assert.equal(paceDepth(101, 100, 0.1), 101);
  assert.equal(paceDepth(200, null, 0.1), 200);
  assert.equal(paceDepth(null, 100, 0.1), null);
});

test('mains : une main inventée sur le col est écartée, une vraie main vers l’objectif est gardée', () => {
  for (const k of [0.5, 1, 1.3]) {
    const about = ([x, y, ...rest]) => [0.5 + (x - 0.5) * k, 0.62 + (y - 0.62) * k, ...rest];
    // Poignets sous l'image quelle que soit la taille de la personne.
    const points = person({}).map((p, i) => (i === J.wristL || i === J.wristR ? [p[0], 1.2, ...p.slice(2)] : about(p)));
    const hand = (palm) => ({ side: 0, lm: handUp(0.5, 0.62, 0, palm).lm.map(about) });
    assert.deepEqual(assignHands([hand(0.06)], points, [null, null]), [null, null], `échelle ${k}`);
    assert.ok(assignHands([hand(0.3)], points, [null, null]).some(Boolean), `échelle ${k}`);
  }
});

test('mains : un petit objet du décor loin des deux poignets n’est pas une main', () => {
  // Mains sur les hanches, faux relevé à côté d'une épaule (vu en direct, tenu 6 s).
  for (const seen of [0.05, 0.3]) {
    const points = person({ wristL: [0.6, 0.95, 0, seen], wristR: [0.4, 0.95, 0, seen] });
    assert.deepEqual(assignHands([handUp(0.66, 0.52, 1, 0.08)], points, [null, null]), [null, null]);
    assert.ok(assignHands([handUp(0.66, 0.52, 1, 0.13)], points, [null, null]).some(Boolean), 'une main levée est plus grande');
    assert.ok(assignHands([handUp(0.61, 0.9, 1, 0.08)], points, [null, null]).some(Boolean), 'petite, mais contre un poignet');
  }
});

test('mains : la même main vue deux fois, un peu décalée, ne sert qu’un bras', () => {
  const points = person({ wristL: [0.52, 0.85, 0, 0.4], wristR: [0.2, 0.9, 0, 0.4] });
  const slots = assignHands([handUp(0.5, 0.85, 0, 0.1), handUp(0.55, 0.85, 1, 0.09)], points, [null, null]);
  assert.equal(slots.filter(Boolean).length, 1);
  // Mains jointes : chaque poignet est près des deux, les deux mains comptent.
  const joined = person({ wristL: [0.53, 0.85, 0, 0.9], wristR: [0.47, 0.85, 0, 0.9] });
  assert.equal(assignHands([handUp(0.53, 0.85, 0), handUp(0.47, 0.85, 1)], joined, [null, null]).filter(Boolean).length, 2);
});

test('mains : un poignet à moitié caché mais nettement plus proche désigne le bras', () => {
  const points = person({ wristL: [0.42, 0.85, 0, 0.35], wristR: [0.15, 0.85, 0, 0.35] });
  const slots = assignHands([handUp(0.41, 0.86, 1)], points, [null, null]);
  assert.ok(slots[0] && !slots[1], 'bras gauche passé devant le corps');
});

test('maintien : une main vue un instant, ou réapparue ailleurs, n’est pas tenue', () => {
  const body = person();
  const hold = createHandHold();
  hold.track(0, [0.6, 0.7], body, 0);
  assert.equal(hold.keeps(0, body, 0.1), true);
  assert.equal(hold.keeps(0, body, 0.3), false);
  for (let i = 0; i <= 10; i++) hold.track(0, [0.6, 0.7], body, 1 + i / 10);
  assert.equal(hold.keeps(0, body, 2.5), true);
  // Perdue une demi-seconde puis détectée loin de là : c'est une autre main, à croire de nouveau.
  hold.track(0, [0.4, 0.4], body, 2.6);
  assert.equal(hold.keeps(0, body, 2.9), false);
});
