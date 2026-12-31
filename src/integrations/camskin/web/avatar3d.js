// Pose d'un avatar complet : un modele humanoide avec son squelette, qui garde ses proportions quelle que soit
// la personne. Le squelette mesure (body-rig.js) donne les gestes ; ici ils sont reportes sur le modele : buste
// d'apres les epaules, tete d'apres le visage, bras par cinematique inverse vers la cible de avatar-rig.js.
import * as THREE from '/vendor-three/three.module.js';
import { bendElbow, clearTorso, limbClearance } from './body-rig.js';
import { behindHead, elbowPole, handTarget, isMisread, mapBones, wristTarget, withinReach } from './avatar-rig.js';

const FORWARD = new THREE.Vector3(0, 0, 1);
const IDENTITY = new THREE.Quaternion();
// Mesures de la personne dans le repere du suivi : rayon de tete du visage canonique (cm) et longueur du bras a l'echelle 1.
const USER_HEAD_RADIUS = 11;
const USER_ARM = 54;
const SCALE_TAU = 0.8; // s : taille du modele (la carrure mesuree fluctue, le modele ne doit pas « respirer »)
const TORSO_TAU = 0.12;
const FINGER_TAU = 0.06;
const TORSO_YAW_GAIN = 0.6; // la profondeur des epaules est bruitee
const NECK_SHARE = 0.4;
const PALM_SHARE = 0.36; // paume / avant-bras, pour un squelette sans doigts
const FOREARM_TWIST = 0.5; // part de la rotation de la main prise par l'avant-bras (sinon le poignet s'entortille)
// Une main avancee vers la camera (devant un museau, un ventre) grossirait a l'image : elle est reduite d'autant.
const HAND_SIZE_MIN = 0.5;
const HAND_SIZE_TAU = 0.08;
const DEG = Math.PI / 180;
// Repli des phalanges (degres) : [jointure, enroulement] par phalange, puis pouce.
const FINGER_BEND = [[70, 25], [0, 85], [0, 60]];
const THUMB_BEND = [15, 30, 40];
const RELAXED = [0.1, 0.25];

const vec = (a) => new THREE.Vector3().fromArray(a);
const ratio = (dt, tau) => 1 - Math.exp(-dt / tau);

// Rotation d'un repere : axe Y selon `dir`, axe X au plus pres de `hint`.
function frame(dir, hint, out = new THREE.Quaternion()) {
  const y = dir.clone().normalize();
  const x = hint.clone().addScaledVector(y, -hint.dot(y));
  if (x.lengthSq() < 1e-8) x.set(1, 0, 0).addScaledVector(y, -y.x);
  x.normalize();
  return out.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, new THREE.Vector3().crossVectors(x, y)));
}

// Angle (radians, -pi..pi) dont `to` tourne autour de `axis` par rapport a `from`.
function twistAround(to, from, axis) {
  const relative = to.clone().multiply(from.clone().invert());
  const angle = 2 * Math.atan2(relative.x * axis.x + relative.y * axis.y + relative.z * axis.z, relative.w);
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

/**
 * @param {THREE.Object3D} model scene glTF, dans sa pose de repos
 * @param {{ fit: number, bones: Record<string, string>, armRadius: number, fistBend: number, offset: number[],
 *   wings: { restDeg: number, flapDeg: number, periodSec: number } }} spec section `avatar` du manifeste
 */
export function createAvatar(model, spec) {
  const group = new THREE.Group();
  group.add(model);
  group.updateMatrixWorld(true);
  const nodes = {};
  model.traverse((node) => {
    if (node.isBone) nodes[node.name] = node;
    if (node.isSkinnedMesh) node.frustumCulled = false;
  });
  const map = mapBones(Object.keys(nodes), spec.bones);
  if (map.missing.length) throw new Error(`avatar : os introuvables (${map.missing.join(', ')})`);
  const rest = new Map();
  const at = (name) => nodes[name].getWorldPosition(new THREE.Vector3());
  for (const node of Object.values(nodes)) {
    rest.set(node, { local: node.quaternion.clone(), world: node.getWorldQuaternion(new THREE.Quaternion()), position: node.getWorldPosition(new THREE.Vector3()) });
  }
  const bone = (key) => nodes[map.bones[key]] ?? null;

  const measure = measureModel();
  if (spec.head) {
    // Tete rapportee (voir attachHead) : ses mesures sont celles du repere des skins, en cm.
    measure.headOffset.fromArray(spec.head.at);
    measure.headRadius = USER_HEAD_RADIUS * spec.head.scale;
    measure.contactRadius = spec.head.radiusCm * spec.head.scale;
    measure.contactHeight = (spec.head.heightCm ?? spec.head.radiusCm) * spec.head.scale;
    measure.snout = rest.get(bone('head')).position.z + spec.head.at[2] + spec.head.snoutCm * spec.head.scale;
  }
  const sides = ['L', 'R'].map(prepareArm);
  const state = { scale: 0, torso: new THREE.Quaternion(), fingers: [0, 1].map(() => [0, 1, 2, 3].map(() => [...RELAXED])) };

  // Tete et poitrine du modele, d'apres les points que portent leurs os (unites du modele).
  function measureModel() {
    const headBones = new Set();
    bone('head').traverse((node) => headBones.add(node));
    const chestBones = new Set(map.spine.map((name) => nodes[name]));
    const head = [];
    const chest = [];
    const point = new THREE.Vector3();
    model.traverse((mesh) => {
      if (!mesh.isSkinnedMesh) return;
      const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
      const step = Math.max(1, Math.floor(position.count / 20000));
      for (let i = 0; i < position.count; i += step) {
        let best = 0;
        for (let k = 1; k < 4; k++) if (skinWeight.getComponent(i, k) > skinWeight.getComponent(i, best)) best = k;
        const owner = mesh.skeleton.bones[skinIndex.getComponent(i, best)];
        const list = headBones.has(owner) ? head : chestBones.has(owner) ? chest : null;
        if (list) list.push(mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld).clone());
      }
    });
    const quantile = (values, q) => values.sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))] ?? 0;
    const shoulders = at(map.bones.upperL).add(at(map.bones.upperR)).multiplyScalar(0.5);
    const width = at(map.bones.upperL).distanceTo(at(map.bones.upperR));
    const center = new THREE.Vector3(...['x', 'y', 'z'].map((axis) => quantile(head.map((p) => p[axis]), 0.5)));
    return {
      width, shoulders,
      headOffset: head.length ? center.sub(rest.get(bone('head')).position) : new THREE.Vector3(0, width * 0.25, 0),
      headRadius: head.length ? quantile(head.map((p) => p.distanceTo(center.clone().add(rest.get(bone('head')).position))), 0.6) : width * 0.28,
      snout: head.length ? quantile(head.map((p) => p.z), 0.97) : 0,
      chestFront: chest.length ? Math.max(0, quantile(chest.map((p) => p.z - shoulders.z), 0.92)) : width * 0.3,
      torso: shoulders.y - (bone('hips') ? at(map.bones.hips).y : shoulders.y - width * 1.4)
    };
  }

  function prepareArm(tag, side) {
    const [upper, lower, hand] = ['upper', 'lower', 'hand'].map((key) => bone(key + tag));
    const [s, e, w] = [upper, lower, hand].map((node) => rest.get(node).position);
    const upperDir = e.clone().sub(s);
    const foreDir = w.clone().sub(e);
    const digits = map.fingers[tag].map((names) => names.map((name) => nodes[name]));
    const base = (i) => (digits[i]?.[0] ? rest.get(digits[i][0]).position : null);
    const fingersDir = (base(2) ?? base(1))?.clone().sub(w) ?? foreDir.clone().multiplyScalar(PALM_SHARE);
    // Cote du pouce au repos : d'apres les doigts, sinon vers l'avant (bras le long du corps ou en T).
    const thumbDir = base(1) && (base(4) ?? base(3)) ? base(1).clone().sub(base(4) ?? base(3)) : FORWARD.clone();
    // Axe du coude : un bras se plie vers l'avant.
    const hinge = new THREE.Vector3().crossVectors(upperDir, FORWARD);
    const palm = new THREE.Vector3().crossVectors(fingersDir, thumbDir).multiplyScalar(side === 0 ? 1 : -1);
    const fingers = digits.map((chain) => chain.map((node) => {
      const next = node.children.find((child) => child.isBone);
      const dir = next ? rest.get(next).position.clone().sub(rest.get(node).position) : fingersDir.clone();
      const axis = new THREE.Vector3().crossVectors(dir, palm).normalize().applyQuaternion(rest.get(node).world.clone().invert());
      return { node, axis };
    }));
    return {
      clavicle: bone(`clavicle${tag}`), upper, lower, hand, fingers, side,
      lengths: [upperDir.length(), foreDir.length()],
      upperRest: frame(upperDir, hinge).invert(), lowerRest: frame(foreDir, hinge).invert(), handRest: frame(fingersDir, thumbDir).invert(),
      handLength: fingersDir.length() * 1.9, handSize: 1, lastHinge: hinge.clone().normalize()
    };
  }

  // Oriente un os dans le monde : `delta` = rotation depuis la pose de repos.
  const parentWorld = new THREE.Quaternion();
  function orient(node, delta) {
    if (!node) return;
    node.parent.updateWorldMatrix(true, false);
    node.parent.getWorldQuaternion(parentWorld).invert();
    node.quaternion.copy(parentWorld).multiply(delta).multiply(rest.get(node).world);
  }

  function poseTorso(skeleton, headQuat, dt) {
    const [left, right] = skeleton.arms.map((arm) => arm.shoulder);
    const across = left.map((c, i) => c - right[i]);
    const roll = THREE.MathUtils.clamp(Math.atan2(across[1], across[0]), -0.7, 0.7);
    const yaw = THREE.MathUtils.clamp(-Math.atan2(across[2], across[0]) * TORSO_YAW_GAIN, -0.7, 0.7);
    state.torso.slerp(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, roll, 'YXZ')), ratio(dt, TORSO_TAU));
    map.spine.forEach((name, i) => orient(nodes[name], new THREE.Quaternion().slerpQuaternions(IDENTITY, state.torso, (i + 1) / map.spine.length)));
    orient(bone('neck'), new THREE.Quaternion().slerpQuaternions(state.torso, headQuat, NECK_SHARE));
    orient(bone('head'), headQuat);
  }

  // Ailes (os facultatifs `WingL` / `WingR`) : battement lent autour de l'axe avant du modele.
  function flapWings() {
    const { restDeg, flapDeg, periodSec } = spec.wings;
    const angle = (restDeg + Math.sin((2 * Math.PI * performance.now()) / 1000 / periodSec) * flapDeg) * DEG;
    [['WingL', 1], ['WingR', -1]].forEach(([name, side]) => {
      orient(nodes[name], state.torso.clone().multiply(new THREE.Quaternion().setFromAxisAngle(FORWARD, angle * side)));
    });
  }

  // Taille : moyenne de ce que demandent la carrure et la tete (un modele a grosse tete ou larges epaules
  // reste dans le cadre). Position : le buste a la distance des epaules, et la tete du modele la ou est celle de
  // la personne A L'IMAGE. Sa distance a elle ne convient pas : le visage est bien plus pres que les epaules.
  function place(skeleton, head, dt) {
    const size = Math.sqrt((skeleton.shoulderWidth / measure.width) * ((USER_HEAD_RADIUS * skeleton.shoulderMid[2]) / head.position.z / measure.headRadius)) * spec.fit;
    state.scale = state.scale ? state.scale + (size - state.scale) * ratio(dt, SCALE_TAU) : size;
    group.scale.setScalar(state.scale);
    group.position.set(0, 0, 0);
    group.updateMatrixWorld(true);
    const mid = at(map.bones.upperL).add(at(map.bones.upperR)).multiplyScalar(0.5);
    const center = headCenter(head);
    const depth = skeleton.shoulderMid[2] - mid.z;
    const zoom = (center.z + depth) / head.position.z;
    group.position.set(head.position.x * zoom - center.x, head.position.y * zoom - center.y, depth).add(vec(spec.offset));
    group.updateMatrixWorld(true);
  }

  const headCenter = (head) => measure.headOffset.clone().multiplyScalar(state.scale).applyQuaternion(head.quaternion).add(bone('head').getWorldPosition(new THREE.Vector3()));

  // Cible du poignet et coude pour un bras, sortis du buste et de la tete du modele.
  function reach(rig, arm, context) {
    const { scale } = state;
    const shoulder = rig.upper.getWorldPosition(new THREE.Vector3()).toArray();
    const [upper, lower] = rig.lengths.map((l) => l * scale);
    const span = upper + lower;
    const user = { shoulder: arm.shoulder, arm: USER_ARM * context.userScale, head: context.userHead, headRadius: USER_HEAD_RADIUS, middle: context.userMiddle, width: context.userWidth };
    const own = { shoulder, arm: span, head: context.head, headRadius: context.contactRadius, headHeight: context.contactHeight, middle: context.torso.position, width: measure.width * scale };
    const handLength = rig.handLength * scale * rig.handSize;
    let wrist = arm.thumb ? handTarget(arm.wrist, arm.tip, user, own, handLength) : wristTarget(arm.wrist, user, own);
    const aimed = Math.hypot(...wrist);
    const dir = vec(arm.tip).sub(vec(arm.wrist)).normalize();
    const radius = spec.armRadius * scale * measure.width;
    const hand = (w) => [w, w.map((c, i) => c + dir.getComponent(i) * handLength)];
    const closer = (from, to) => Math.hypot(...to) / Math.max(1e-6, Math.hypot(...from));
    let factor = Math.min(...hand(wrist).map((p) => closer(p, clearTorso(p, context.torso, context.chest, radius))));
    // Une main que la camera voit est devant la tete du modele, dont le museau avance plus qu'un visage ; sauf une
    // main derriere la tete, qui depasse sur le cote : la ramener devant la poserait sur le nez.
    if (arm.thumb) {
      const front = limbClearance(hand(wrist), context.head, context.snout, context.headRadius * 0.9 + radius * 0.6);
      const behind = behindHead(arm.wrist.map((c, i) => (c + arm.tip[i]) / 2), context.userHead, USER_HEAD_RADIUS);
      factor = Math.min(factor, front + (1 - front) * behind);
    }
    wrist = withinReach(shoulder, wrist.map((c) => c * factor), span);
    const result = { rig, arm, shoulder, aimed, wrist, upper, lower, pole: elbowPole(arm), radius, dir, hand };
    // L'avant-bras aussi doit passer devant la poitrine : le poignet avance jusqu'a ce que ce soit le cas.
    for (let pass = 0; pass < 4; pass++) {
      const elbow = elbowOf(result);
      const push = Math.min(...[0.3, 0.55, 0.8].map((t) => {
        const p = elbow.map((c, i) => c + (result.wrist[i] - c) * t);
        // Le milieu de l'avant-bras avance moins que le poignet : l'avance demandee est ramenee a lui.
        return 1 - (1 - closer(p, clearTorso(p, context.torso, context.chest, radius))) / Math.max(0.5, t);
      }));
      if (push > 0.995) break;
      result.wrist = withinReach(shoulder, result.wrist.map((c) => c * Math.max(0.6, push)), span);
    }
    return result;
  }
  const elbowOf = (r) => bendElbow(r.shoulder, r.wrist, r.upper, r.lower, r.pole);

  function poseArm(r, dt) {
    const { rig, arm } = r;
    const [s, e, w] = [vec(r.shoulder), vec(elbowOf(r)), vec(r.wrist)];
    const upperDir = e.clone().sub(s);
    const foreDir = w.clone().sub(e);
    const hinge = new THREE.Vector3().crossVectors(upperDir, foreDir);
    // Bras presque tendu : l'axe du coude n'est plus defini, le dernier est garde.
    if (hinge.length() > 0.12 * r.upper * r.lower) rig.lastHinge.lerp(hinge.normalize(), ratio(dt, 0.05)).normalize();
    const fore = frame(foreDir, rig.lastHinge).multiply(rig.lowerRest);
    const axis = foreDir.clone().normalize();
    let tracked = arm.thumb ? frame(r.dir, vec(arm.thumb)).multiply(rig.handRest) : fore.clone();
    // Main lue a l'envers (vue par la tranche, paume et dos se confondent) : elle demanderait a l'avant-bras plus
    // d'un demi-tour depuis sa position neutre. L'autre lecture est alors la bonne.
    rig.flipped = Boolean(arm.thumb) && isMisread(twistAround(tracked, fore, axis) / DEG, rig.side, rig.flipped);
    if (rig.flipped) tracked = frame(r.dir, vec(arm.thumb).negate()).multiply(rig.handRest);
    orient(rig.upper, frame(upperDir, rig.lastHinge).multiply(rig.upperRest));
    // Rotation propre de la main autour de l'avant-bras, dont l'avant-bras prend sa part.
    orient(rig.lower, new THREE.Quaternion().setFromAxisAngle(axis, twistAround(tracked, fore, axis) * FOREARM_TWIST).multiply(fore));
    orient(rig.hand, tracked);
    const size = arm.thumb ? THREE.MathUtils.clamp(Math.hypot(...r.wrist) / r.aimed, HAND_SIZE_MIN, 1) : 1;
    rig.handSize += (size - rig.handSize) * ratio(dt, HAND_SIZE_TAU);
    rig.hand.scale.setScalar(rig.handSize);
    poseFingers(rig, arm.curls, dt);
  }

  const bend = new THREE.Quaternion();
  function poseFingers(rig, curls, dt) {
    const k = ratio(dt, FINGER_TAU);
    rig.fingers.forEach((chain, digit) => {
      const slot = Math.min(3, digit);
      const current = state.fingers[rig.side][slot];
      const wanted = curls?.[slot] ?? RELAXED;
      if (digit <= 3) current.forEach((c, i) => { current[i] = c + (wanted[i] - c) * k; });
      chain.forEach(({ node, axis }, i) => {
        const angle = digit === 0 ? current[1] * THUMB_BEND[i] : current[0] * FINGER_BEND[i][0] + current[1] * FINGER_BEND[i][1];
        node.quaternion.copy(rest.get(node).local).multiply(bend.setFromAxisAngle(axis, angle * spec.fistBend * DEG));
      });
    });
  }

  return {
    group,
    /** Fixe une tete a part (un skin de tete habituel, en cm) sur l'os de la tete : elle garde ses expressions. */
    attachHead(root) {
      const holder = new THREE.Group();
      const node = bone('head');
      const back = rest.get(node).world.clone().invert();
      const scale = node.getWorldScale(new THREE.Vector3()).x / group.scale.x;
      holder.quaternion.copy(back);
      holder.position.fromArray(spec.head.at).applyQuaternion(back).divideScalar(scale);
      holder.scale.setScalar(spec.head.scale / scale);
      holder.add(root);
      node.add(holder);
    },
    /**
     * @param {object} skeleton squelette lisse de la personne (voir solveBody)
     * @param {{ position: THREE.Vector3, quaternion: THREE.Quaternion }} head pose de la tete de la personne
     */
    update(skeleton, head, dt) {
      poseTorso(skeleton, head.quaternion, dt);
      flapWings();
      place(skeleton, head, dt);
      const { scale } = state;
      const headNode = bone('head');
      const headAt = headNode.getWorldPosition(new THREE.Vector3());
      const toWorld = (v) => v.clone().multiplyScalar(scale).applyQuaternion(head.quaternion).add(headAt).toArray();
      const snoutLocal = new THREE.Vector3(measure.headOffset.x, measure.headOffset.y, Math.max(measure.headOffset.z, measure.snout - rest.get(headNode).position.z - measure.headRadius * 0.5));
      const axes = [[1, 0, 0], [0, -1, 0], [0, 0, 1]].map((a) => vec(a).applyQuaternion(state.torso).toArray());
      const mid = at(map.bones.upperL).add(at(map.bones.upperR)).multiplyScalar(0.5).toArray();
      const context = {
        userScale: skeleton.scale, userHead: head.position.toArray(), userMiddle: skeleton.shoulderMid, userWidth: skeleton.shoulderWidth,
        head: toWorld(measure.headOffset), snout: toWorld(snoutLocal), headRadius: measure.headRadius * scale, contactRadius: (measure.contactRadius ?? measure.headRadius) * scale,
        contactHeight: (measure.contactHeight ?? measure.headRadius) * scale,
        torso: { position: mid, x: axes[0], y: axes[1], z: axes[2] },
        chest: { halfWidth: measure.width * scale * 0.5, front: measure.chestFront * scale, top: -measure.width * scale * 0.1, bottom: measure.torso * scale, power: 4 }
      };
      const arms = skeleton.arms.map((arm, i) => reach(sides[i], arm, context));
      // Bras croises : une main vue par la camera passe devant l'autre bras.
      const elbows = arms.map(elbowOf);
      const cleared = arms.map((r, i) => {
        if (!r.arm.thumb) return 1;
        const other = arms[1 - i];
        const end = elbows[1 - i].map((c, k) => c + (other.wrist[k] - c) * 0.7);
        return Math.min(limbClearance(r.hand(r.wrist), other.shoulder, elbows[1 - i], r.radius * 1.6), limbClearance(r.hand(r.wrist), elbows[1 - i], end, r.radius * 1.6));
      });
      arms.forEach((r, i) => {
        r.wrist = withinReach(r.shoulder, r.wrist.map((c) => c * cleared[i]), r.upper + r.lower);
        poseArm(r, dt);
      });
      group.updateMatrixWorld(true);
      return arms.map((r) => ({ shoulder: r.shoulder, elbow: elbowOf(r), wrist: r.wrist, tip: r.hand(r.wrist)[1], thumb: r.arm.thumb }));
    }
  };
}
