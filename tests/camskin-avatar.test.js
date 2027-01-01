import test from 'node:test';
import assert from 'node:assert/strict';
import { behindHead, clavicleLift, elbowPole, handTarget, isMisread, mapBones, onePerCell, withinReach, wristTarget } from '../src/integrations/camskin/web/avatar-rig.js';
import { assignHands } from '../src/integrations/camskin/web/hand-assign.js';
import { blendSkeleton } from '../src/integrations/camskin/web/body-rig.js';
import { normalizeSkinManifest } from '../src/integrations/camskin/web/skin-manifest.js';

const user = { shoulder: [20, 0, -60], arm: 54, head: [0, 25, -45], headRadius: 11, middle: [0, 0, -60], width: 40 };
// Modèle trapu : grosse tête, bras courts, larges épaules.
const model = { shoulder: [30, 0, -60], arm: 40, head: [0, 35, -55], headRadius: 22, middle: [0, 0, -60], width: 60 };
const near = (a, b, eps = 0.01) => assert.ok(a.every((c, i) => Math.abs(c - b[i]) < eps), `${a} attendu ${b}`);

test('avatar : une main sur le visage arrive sur le visage du modèle, quelles que soient ses proportions', () => {
  // Sur la joue de la personne (un demi-rayon à côté du centre) : même endroit de la grosse tête.
  near(wristTarget([5.5, 25, -45], user, model), [11, 35, -55]);
});

test('avatar : devant le buste, la main garde sa place par rapport au buste (bras croisés)', () => {
  // Sur l'image, à la même part de la largeur du buste : 18 cm vus à la distance du buste, soit 27 sur ce modèle.
  const [x, y, z] = wristTarget([-15, -18, -50], user, model);
  near([(x * -60) / z, (y * -60) / z, z], [-27, -32.4, -45]);
});

test('avatar : bras écarté, même geste à l’échelle du bras du modèle, sans saut entre les zones', () => {
  near(wristTarget([74, 0, -60], user, model), [70, 0, -60]);
  let previous = null;
  for (let t = 0; t <= 1; t += 0.01) {
    const hand = wristTarget([5 + 60 * t, 25 - 30 * t, -45 - 10 * t], user, model);
    if (previous) assert.ok(Math.hypot(...hand.map((c, i) => c - previous[i])) < 4, `saut en ${t}`);
    previous = hand;
  }
});

test('avatar : le milieu de la main arrive au même endroit, quelle que soit la longueur de la main', () => {
  const wrist = [11, 20, -45];
  const tip = [1, 30, -45];
  const middle = wristTarget([6, 25, -45], user, model);
  for (const handLength of [10, 18, 30]) {
    const placed = handTarget(wrist, tip, user, model, handLength);
    const side = handLength / 2 / Math.SQRT2;
    near(placed, [middle[0] + side, middle[1] - side, middle[2]]);
  }
});

test('avatar : tête plus large que haute, la main sur le front ne passe pas au-dessus', () => {
  near(wristTarget([5.5, 30.5, -45], user, { ...model, headHeight: 11 }), [11, 40.5, -55]);
});

test('avatar : bras écarté, une grande main ne ramène pas le poignet vers le corps', () => {
  const free = wristTarget([74, 0, -60], user, model);
  for (const handLength of [10, 30]) near(handTarget([74, 0, -60], [86, 0, -60], user, model, handLength), free);
});

test('avatar : main derrière la tête reconnue sur le côté, jamais en plein visage', () => {
  const head = [0, 7, -63];
  assert.equal(behindHead([-18, 19, -87], head, 11), 1);
  assert.equal(behindHead([2, 8, -87], head, 11), 0);
  assert.equal(behindHead([18, 14, -60], head, 11), 0);
});

test('avatar : main retournée seulement dans le sens où la lecture se trompe', () => {
  for (const [side, sign] of [[0, 1], [1, -1]]) {
    assert.equal(isMisread(125 * sign, side, false), true); // bras croisés, main à moitié cachée
    assert.equal(isMisread(100 * sign, side, false), false);
    assert.equal(isMisread(100 * sign, side, true), true);
    assert.equal(isMisread(-137 * sign, side, false), false); // mains sur les yeux
  }
});

test('avatar : une main vue par la caméra garde sa place à l’image, même si le modèle a les épaules plus basses', () => {
  const low = { ...model, shoulder: [30, -14, -60], middle: [0, -14, -60] };
  const at = ([x, y, z]) => [x / z, y / z];
  for (const wrist of [[45, 5, -50], [30, -15, -40], [10, -20, -45]]) near(at(wristTarget(wrist, { ...user, seen: 1 }, low)), at(wrist), 1e-6);
  // Contre la tête, c'est toujours l'endroit équivalent de la tête du modèle.
  near(wristTarget([5.5, 25, -45], { ...user, seen: 1 }, low), [11, 35, -55]);
});

test('avatar : sur les oreilles la patte s’écarte des yeux, pas pour boire ni pour un cœur', () => {
  const middle = (wrist, tip) => { const w = handTarget(wrist, tip, user, model, 18); return w[0] + 9 * (tip[0] - wrist[0]) / Math.hypot(...tip.map((c, i) => c - wrist[i])); };
  // Main verticale contre l'oreille (un rayon de tête à côté du centre) : au-delà du rayon du modèle.
  assert.ok(middle([11, 16, -45], [11, 34, -45]) > 22 * 1.3);
  assert.ok(middle([-11, 16, -45], [-11, 34, -45]) < -22 * 1.3);
  // Doigts vers la bouche : la main reste où elle est.
  near([middle([18, 25, -45], [2, 25, -45])], [20]);
});

test('avatar : une cible trop loin est ramenée dans l’allonge du bras', () => {
  near(withinReach([0, 0, 0], [100, 0, 0], 40), [39.8, 0, 0]);
  near(withinReach([0, 0, 0], [10, 0, 0], 40), [10, 0, 0]);
});

test('avatar : os reconnus sur les squelettes Mixamo, Unreal et VRM', () => {
  const vroid = ['Hips', 'Spine', 'Chest', 'UpperChest', 'Neck', 'Head'].map((n) => `J_Bip_C_${n}`).concat(['L', 'R'].flatMap((s) => ['Shoulder', 'UpperArm', 'LowerArm', 'Hand', 'Little1', 'Little2', 'Little3', 'Thumb1'].map((n) => `J_Bip_${s}_${n}`)), ['J_Sec_L_Bust1', 'J_Adj_L_FaceEye']);
  const own = mapBones(vroid);
  assert.deepEqual(own.missing, []);
  assert.deepEqual(own.spine, ['J_Bip_C_Spine', 'J_Bip_C_Chest', 'J_Bip_C_UpperChest']);
  assert.equal(own.bones.clavicleL, 'J_Bip_L_Shoulder');
  assert.equal(own.bones.handR, 'J_Bip_R_Hand');
  assert.deepEqual(own.fingers.L[4], ['J_Bip_L_Little1', 'J_Bip_L_Little2', 'J_Bip_L_Little3']);
  const mixamo = ['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand', 'LeftHandIndex1', 'RightArm', 'RightForeArm', 'RightHand'].map((n) => `mixamorig${n}`);
  const found = mapBones(mixamo);
  assert.deepEqual(found.missing, []);
  assert.equal(found.bones.upperL, 'mixamorigLeftArm');
  assert.equal(found.bones.clavicleL, 'mixamorigLeftShoulder');
  assert.deepEqual(found.spine, ['mixamorigSpine', 'mixamorigSpine1', 'mixamorigSpine2']);
  assert.deepEqual(found.fingers.L[1], ['mixamorigLeftHandIndex1']);
  const epic = mapBones(['pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'head', 'clavicle_l', 'upperarm_l', 'lowerarm_l', 'hand_l', 'thumb_01_l', 'thumb_02_l', 'upperarm_r', 'lowerarm_r', 'hand_r']);
  assert.deepEqual(epic.missing, []);
  assert.equal(epic.bones.hips, 'pelvis');
  assert.equal(epic.bones.upperR, 'upperarm_r');
  assert.deepEqual(epic.fingers.L[0], ['thumb_01_l', 'thumb_02_l']);
  const vrm = mapBones(['hips', 'spine', 'chest', 'neck', 'head', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand']);
  assert.deepEqual(vrm.missing, []);
  assert.deepEqual(vrm.spine, ['spine', 'chest']);
  assert.deepEqual(mapBones(['Crane', 'BrasG'], { head: 'Crane', upperL: 'BrasG' }).missing, ['lowerL', 'handL', 'upperR', 'lowerR', 'handR']);
});

test('avatar : manifeste avec valeurs par défaut, et sans corps séparé', () => {
  const { avatar, body } = normalizeSkinManifest({ model: 'x.glb', avatar: { fit: 0.8 }, body: { model: 'y.glb' } });
  assert.equal(avatar.fit, 0.8);
  assert.equal(body, null);
  assert.equal(normalizeSkinManifest({ model: 'x.glb' }).avatar, null);
});

test('main vue par la tranche : un retournement bref est ignoré, un vrai retournement est suivi', () => {
  const skeleton = (thumb) => ({ scale: 1, shoulderWidth: 40, shoulderMid: [0, 0, -60], hipMid: [0, -45, -60],
    arms: [0, 1].map(() => ({ shoulder: [0, 0, -60], elbow: [0, -28, -60], wrist: [0, -20, -40], tip: [0, -10, -40], thumb })) });
  let shown = skeleton([1, 0, 0]);
  const run = (thumb, seconds) => {
    for (let t = 0; t < seconds; t += 1 / 60) shown = blendSkeleton(shown, skeleton(thumb), 0.67, 1 / 60);
    return shown.arms[0].thumb[0];
  };
  for (let i = 0; i < 6; i++) {
    assert.ok(run([-1, 0.1, 0], 0.15) > 0.9);
    assert.ok(run([1, 0, 0], 0.1) > 0.9);
  }
  assert.ok(run([-1, 0.1, 0], 0.8) < -0.9);
});

test('fausse main vue sur le menton : écartée ; vraie main au visage : gardée', () => {
  // Points mesurés sur une vraie vidéo : aucune main à l'image, poignets du corps invisibles et loin.
  const body = (wristY, visibility) => {
    const points = Array.from({ length: 15 }, () => [0.5, 1.6, 0, 0.05]);
    points[0] = [0.5, 0.35, 0, 1];
    points[3] = [0.66, 0.62, 0, 1];
    points[4] = [0.34, 0.6, 0, 1];
    points[7] = [0.7, wristY, 0, visibility];
    points[8] = [0.3, wristY, 0, visibility];
    return points;
  };
  const hand = { lm: Array.from({ length: 21 }, () => [0.48, 0.52, 0]), side: 1 };
  hand.lm[9] = [0.46, 0.45, 0];
  assert.deepEqual(assignHands([hand], body(1.4, 0.06), [null, null]), [null, null]);
  const real = body(1.4, 0.06);
  real[8] = [0.47, 0.54, 0, 0.7];
  assert.ok(assignHands([hand], real, [null, null])[1]);
});

test('avatar : mesures de la tête prises au manifeste, sinon laissées au moteur', () => {
  const { avatar } = normalizeSkinManifest({ model: 'x.glb', avatar: { head: { scale: 0.0145, at: [0, 0.1, 0], snoutCm: 25 } } });
  assert.deepEqual(avatar.head, { scale: 0.0145, at: [0, 0.1, 0], snoutCm: 25, radiusCm: 11, heightCm: 11 });
  assert.equal(normalizeSkinManifest({ model: 'x.glb', avatar: {} }).avatar.head, null);
});

test('avatar : le coude suit celui de la personne, jamais vers l’intérieur du buste', () => {
  const outward = [1, 0, 0];
  // Bras plié, coude levé sur le côté : suivi tel quel.
  near(elbowPole({ shoulder: [0, 0, 0], wrist: [0, 20, 0], elbow: [20, 10, 0], outward }), [1, 0, 0]);
  // Bras presque tendu : le bruit de mesure ne décide pas, le coude va vers le bas et l’extérieur.
  const straight = elbowPole({ shoulder: [0, 0, 0], wrist: [50, 0, 0], elbow: [25, 2, 1], outward });
  assert.ok(straight[1] < -0.8 && straight[0] > 0.4, String(straight));
  // Coude lu vers l’intérieur : cette part est retirée.
  const inside = elbowPole({ shoulder: [0, 0, 0], wrist: [0, 0, 30], elbow: [-15, -15, 15], outward });
  near(inside, [0, -1, 0]);
});

test('avatar : l’épaule monte avec le bras levé, jamais bras le long du corps', () => {
  const at = (deg) => clavicleLift([Math.sin((deg * Math.PI) / 180), -Math.cos((deg * Math.PI) / 180), 0]);
  assert.equal(at(0), 0);
  assert.equal(at(30), 0);
  assert.ok(Math.abs(at(90) - 20) < 1e-6);
  assert.equal(at(175), 28);
  // Même levée vers l’avant que sur le côté, et un coude confondu avec l’épaule ne casse rien.
  assert.ok(Math.abs(clavicleLift([0, 0, 25]) - 20) < 1e-6);
  assert.equal(clavicleLift([0, 0, 0]), 0);
});

test('avatar : la mesure de la tête ne dépend pas des endroits au maillage serré', () => {
  const skull = Array.from({ length: 21 }, (_, i) => ({ x: i - 10, y: 0, z: 0 }));
  const teeth = Array.from({ length: 500 }, (_, i) => ({ x: 8 + i / 5000, y: 0, z: 0 }));
  assert.equal(onePerCell([...skull, ...teeth], 1).length, skull.length);
});
