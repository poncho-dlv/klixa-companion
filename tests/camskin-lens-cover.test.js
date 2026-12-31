import test from 'node:test';
import assert from 'node:assert/strict';
import { BODY_JOINT, BODY_LANDMARKS } from '../src/integrations/camskin/web/body-rig.js';
import { createLensCover } from '../src/integrations/camskin/web/lens-cover.js';
import { decorSeen } from '../src/integrations/camskin/web/plate-silhouette.js';

const J = BODY_JOINT;

function bodyAt(dx = 0, dy = 0) {
  const body = BODY_LANDMARKS.map(() => [0.5 + dx, 0.6 + dy, 0, 0.9]);
  body[J.shoulderL] = [0.7 + dx, 0.8 + dy, 0, 1];
  body[J.shoulderR] = [0.3 + dx, 0.8 + dy, 0, 1];
  return body;
}

const face = (cy, extra = {}) => ({ w: 1280, h: 720, cx: 640, cy, u: 120, pose: [1], blend: { jawOpen: 1 }, lip: 0.2, body: bodyAt(), ...extra });
/** Main levee : `ratio` = longueur de sa paume en ecarts des yeux. */
const hand = (ratio) => Array.from({ length: 21 }, (_, i) => [0.45, 0.6 - (i === 9 ? (ratio * 120) / 720 : 0), 0]);
const covered = { filled: true, decor: 0.02 };

/** Images sans visage de `from` a `to`, au rythme d'une webcam ; rend la derniere decision. */
function unseen(cover, image, from, to) {
  let last = null;
  for (let t = from; t <= to + 1e-9; t += 0.05) last = cover.decide(image, t);
  return last;
}

/** Visage suivi pendant une seconde, d'apres sa hauteur a chaque instant. */
function seated(cover, height = () => 330) {
  for (let t = 0; t <= 1; t += 0.05) cover.see(face(height(t), { body: bodyAt(0, (height(t) - height(0)) / 720) }), t);
}

test('objectif bouché : le modèle garde sa place, bras au repos', () => {
  const cover = createLensCover();
  seated(cover);
  const { hold, torso } = cover.decide(covered, 1.05);
  assert.equal(torso, false, 'surtout pas de buste debout, replacé au-dessus de l’image');
  assert.equal(hold.cover, undefined);
  assert.equal(hold.lost, true);
  assert.equal(hold.pose, undefined);
  assert.equal(hold.hands, undefined);
  assert.deepEqual(hold.blend, {});
  assert.deepEqual(hold.body[J.shoulderL], [0.7, 0.8, 0, 1]);
  assert.ok(cover.decide(covered, 60).hold, 'aussi longtemps que la main reste');
});

test('objectif bouché : la patte du même côté refait le geste, l’autre bras garde sa pose', () => {
  const cover = createLensCover();
  seated(cover);
  cover.see(face(330, { hands: [hand(0.8), hand(1.9)] }), 1.05);
  const { hold } = cover.decide(covered, 1.1);
  assert.equal(hold.cover, 1);
  assert.deepEqual(hold.hands, [hand(0.8), hand(1.9)]);
  assert.equal(cover.decide(covered, 30).hold.cover, 1, 'geste tenu aussi longtemps que la main');
});

test('objectif bouché sans main approchée (lumière éteinte) : aucun geste', () => {
  const cover = createLensCover();
  seated(cover);
  cover.see(face(330, { hands: [null, hand(1.2)] }), 1.05);
  assert.equal(cover.decide(covered, 1.1).hold.cover, undefined);
});

test('main retirée : les mains fantômes géantes sont ignorées, les vraies gardées', () => {
  const cover = createLensCover();
  seated(cover);
  cover.see(face(330, { hands: [null, hand(2.5)] }), 1.05);
  cover.decide(covered, 1.1);
  assert.deepEqual(cover.see(face(330, { hands: [hand(1), hand(5.5)] }), 1.3).hands, [hand(1), null]);
  assert.equal(cover.decide(covered, 1.35).hold.cover, undefined, 'un ancien geste ne sert pas deux fois');
});

test('objectif bouché : corps inventé ailleurs ignoré, corps encore en place gardé', () => {
  const cover = createLensCover();
  seated(cover);
  assert.ok(cover.decide({ ...covered, body: bodyAt(0.2, -0.15) }, 1.05).hold);
  assert.equal(cover.decide({ ...covered, body: bodyAt(0.02, 0.02) }, 1.1).hold, null);
});

test('objectif en train d’être bouché : épaules parties d’un coup ignorées un instant, puis suivies', () => {
  const cover = createLensCover();
  seated(cover);
  const moved = { body: bodyAt(0.2, -0.15), filled: false, decor: 0.2 };
  assert.ok(cover.decide({ ...moved, decor: 0.5 }, 1.05).hold);
  assert.ok(cover.decide(moved, 1.3).hold, 'le décor disparaît : une main arrive');
  assert.equal(unseen(cover, moved, 1.35, 1.6).hold, null, 'image jamais remplie : la personne a vraiment bougé');
});

test('personne qui sort sur le côté : son corps est suivi, pas figé au bord', () => {
  const cover = createLensCover();
  seated(cover);
  const leaving = (dx, decor) => ({ body: bodyAt(-dx, 0), filled: false, decor });
  cover.decide(leaving(0.2, 0.7), 1.05);
  assert.equal(cover.decide(leaving(0.3, 0.8), 1.2).hold, null);
});

test('personne qui se tourne : un visage qui saute vers le haut sans les épaules n’est pas quelqu’un qui se lève', () => {
  const cover = createLensCover();
  seated(cover);
  cover.see(face(330, { u: 60 }), 1.05);
  cover.see(face(200), 1.2);
  assert.equal(cover.decide({ body: bodyAt(), filled: true, decor: 0.3 }, 1.25).torso, false);
});

test('retour du visage : le corps gardé sert tant que le vrai n’est pas retrouvé', () => {
  const cover = createLensCover();
  seated(cover);
  cover.decide(covered, 1.05);
  assert.deepEqual(cover.see(face(330, { body: undefined }), 1.1).body[J.shoulderL], [0.7, 0.8, 0, 1]);
  const found = face(330, { body: bodyAt(0.05) });
  assert.equal(cover.see(found, 1.2), found);
  assert.equal(cover.see(face(330, { body: undefined }), 1.8).body, undefined, 'pas de corps figé longtemps');
});

test('objectif dégagé : maintien court le temps de retrouver le visage, puis plus rien', () => {
  const cover = createLensCover();
  seated(cover);
  cover.decide(covered, 1.05);
  const empty = { filled: false, decor: 0.9 };
  assert.ok(cover.decide(empty, 1.3).hold);
  assert.deepEqual(unseen(cover, empty, 1.35, 2), { hold: null, torso: false });
});

test('personne qui se lève : la tête sort par le haut, le buste debout reste permis', () => {
  const slow = createLensCover();
  seated(slow, (t) => 330 - 240 * t);
  assert.deepEqual(slow.decide({ filled: true, decor: 0.3 }, 1.05), { hold: null, torso: true });
  const fast = createLensCover();
  seated(fast, (t) => (t < 0.8 ? 400 : 400 - 600 * (t - 0.8)));
  assert.equal(fast.decide({ filled: true, decor: 0.3 }, 1.05).torso, true, 'visage perdu en plein mouvement');
});

test('personne levée derrière la main : le maintien cesse quand le décor revient', () => {
  const cover = createLensCover();
  seated(cover);
  cover.decide(covered, 1.05);
  assert.ok(cover.decide({ filled: true, decor: 0.4 }, 1.1).hold);
  assert.equal(cover.decide({ filled: true, decor: 0.4 }, 2.1).torso, false, 'main qui s’écarte lentement : le visage peut encore revenir');
  assert.equal(cover.decide({ filled: true, decor: 0.4 }, 2.7).torso, true);
});

test('aucune tête jamais vue : buste debout permis seulement si le décor se voit encore', () => {
  assert.equal(createLensCover().decide({ filled: true, decor: 0.3 }, 1).torso, true);
  assert.equal(createLensCover().decide(covered, 1).torso, false);
});

test('skin lancé debout : la silhouette sert de référence de carrure, pas de corps minuscule ensuite', () => {
  const cover = createLensCover();
  const silhouette = { w: 1280, h: 720, body: bodyAt(0, -0.86), fromSilhouette: true };
  const crushed = bodyAt();
  crushed[J.shoulderL] = [0.31, 0.8, 0, 1];
  cover.standing(null, silhouette, 1);
  assert.equal(cover.standing({ w: 1280, h: 720, lost: true, body: crushed }, null, 1.1), silhouette);
});

test('suivi bloqué un instant pendant le maintien : le modèle ne disparaît pas', () => {
  const cover = createLensCover();
  seated(cover);
  assert.ok(cover.decide(covered, 1.05).hold);
  assert.ok(cover.decide({ filled: false, decor: 0.05 }, 1.85).hold, 'le temps bloqué ne compte pas');
  assert.equal(unseen(cover, { filled: false, decor: 0.05 }, 1.9, 2.8).hold, null, 'puis le délai normal s’applique');
});

/** Corps de profil : épaules presque confondues à l’image, l’une derrière l’autre. */
function sideways() {
  const body = bodyAt();
  body[J.shoulderL] = [0.52, 0.8, -0.28, 1];
  body[J.shoulderR] = [0.45, 0.8, 0, 1];
  return body;
}

test('personne de profil : corps suivi, et une main ordinaire ne bouche pas l’objectif', () => {
  const cover = createLensCover();
  seated(cover);
  const turned = { w: 1280, h: 720, lost: true, body: sideways() };
  assert.ok(cover.standing(turned, null, 1.1), 'carrure crédible en profondeur');
  assert.ok(cover.standing(turned, null, 1.1).body);
  // De profil, l’écart des yeux tombe au tiers : la paume (0,8 écart de face) paraît trois fois plus grande.
  cover.see(face(330, { u: 40, hands: [null, hand(0.8)], body: sideways() }), 1.2);
  assert.equal(cover.decide(covered, 1.25).hold.cover, undefined);
});

test('main qui quitte l’objectif : une carrure inventée est remplacée par le corps gardé', () => {
  const cover = createLensCover();
  seated(cover);
  cover.see(face(330, { hands: [null, hand(2)] }), 1.05);
  cover.decide(covered, 1.1);
  const invented = bodyAt();
  invented[J.shoulderL] = [0.5, 0.6, -0.02, 1];
  invented[J.shoulderR] = [0.62, 0.8, 0, 1];
  const shown = cover.standing({ w: 1280, h: 720, lost: true, handsOnly: true, body: invented }, null, 1.8);
  assert.deepEqual(shown.body[J.shoulderL], [0.7, 0.8, 0, 1]);
  assert.equal(shown.cover, undefined, 'la patte a quitté l’objectif');
});

test('visage retrouvé mais épaules inventées : le dernier corps crédible suit la tête, un temps seulement', () => {
  const cover = createLensCover();
  seated(cover);
  const tilted = bodyAt();
  tilted[J.shoulderL] = [0.55, 0.65, 0, 1];
  tilted[J.shoulderR] = [0.5, 0.8, 0, 1];
  const shown = cover.see(face(330, { cx: 768, body: tilted }), 1.1);
  assert.ok(Math.abs(shown.body[J.shoulderL][0] - 0.8) < 1e-9 && shown.body[J.shoulderL][1] === 0.8);
  // Personne qui recule : yeux et épaules se rapprochent ensemble, son corps reste suivi.
  const far = bodyAt();
  far[J.shoulderL] = [0.6, 0.7, 0, 1];
  far[J.shoulderR] = [0.4, 0.7, 0, 1];
  assert.equal(cover.see(face(330, { u: 60, body: far }), 1.2).body, far);
  assert.notEqual(cover.see(face(330, { body: tilted }), 4).body, tilted, 'même après une longue main sur l’objectif');
  assert.equal(cover.see(face(330, { body: tilted }), 5.6).body, tilted, 'puis la mesure finit par l’emporter');
});

test('décor reconnaissable : insensible à l’exposition, nul derrière une main', () => {
  const [width, height] = [40, 24];
  const image = (value) => Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => value(Math.floor(i / 4) % width));
  const plate = image((x) => (x % 8 < 4 ? 40 : 140));
  assert.equal(decorSeen(plate, plate, width, height), 1);
  assert.equal(decorSeen(image((x) => (x % 8 < 4 ? 60 : 210)), plate, width, height), 1);
  assert.equal(decorSeen(image(() => 120), plate, width, height), 0);
  assert.equal(decorSeen(plate, image(() => 90), width, height), 1);
});

test('buste debout : des épaules inventées (collées ou très au-dessus de l’image) cèdent la place à la silhouette', () => {
  const cover = createLensCover();
  seated(cover);
  const crushed = bodyAt();
  crushed[J.shoulderL] = [0.51, 0.9, 0, 1];
  crushed[J.shoulderR] = [0.5, 0.9, 0, 1];
  const silhouette = { w: 1280, h: 720, body: bodyAt(0, -0.86), fromSilhouette: true };
  const good = { w: 1280, h: 720, lost: true, body: bodyAt(0, -0.75) };
  assert.equal(cover.standing(good, silhouette, 1.1), good, 'épaules crédibles : gardées');
  const guessed = { w: 1280, h: 720, lost: true, body: good.body.map((q, i) => (i === J.wristL ? [0.5, 0.9, 0, 0.1] : q)) };
  const { body: shown } = cover.standing(guessed, silhouette, 1.15);
  assert.deepEqual([shown[J.wristL][3], shown[J.elbowL][3], shown[J.wristR][3]], [0, 0, 0.9], 'poignet inventé : ce bras pend, l’autre est suivi');
  assert.equal(cover.standing({ w: 1280, h: 720, lost: true, body: crushed }, silhouette, 1.2), silhouette);
  assert.equal(cover.standing({ w: 1280, h: 720, lost: true, body: bodyAt(0, -1) }, silhouette, 1.3), silhouette);
  assert.equal(cover.standing({ w: 1280, h: 720, lost: true, body: crushed }, null, 1.5), silhouette, 'trou court : dernier buste crédible');
  assert.equal(cover.see(face(400, { body: undefined }), 1.6), silhouette, 'visage inventé sur les vêtements : ignoré');
  assert.equal(cover.see(face(330), 1.6).body[J.shoulderL][1], 0.8, 'vrai retour : suivi aussitôt');
  assert.deepEqual(cover.standing({ w: 1280, h: 720, lost: true, body: crushed }, null, 3), { w: 1280, h: 720, lost: true }, 'jamais de corps minuscule');
});

test('main géante restée du geste précédent : elle ne rebouche pas l’objectif quand on se tourne', () => {
  const cover = createLensCover();
  seated(cover);
  cover.see(face(330, { hands: [null, hand(2.5)] }), 1.05);
  assert.equal(cover.decide(covered, 1.1).hold.cover, 1);
  for (let t = 1.15; t <= 3.5; t += 0.05) cover.see(face(330, { hands: [null, hand(3)] }), t);
  assert.equal(cover.decide(covered, 3.55).hold.cover, undefined);
  // Main redescendue, puis approchee de nouveau : vrai geste.
  cover.see(face(330, { hands: [null, hand(0.8)] }), 6);
  cover.see(face(330, { hands: [null, hand(2)] }), 6.05);
  assert.equal(cover.decide(covered, 6.1).hold.cover, 1);
});
