// Pose d'un avatar complet : un modele humanoide avec son squelette, qui garde ses proportions quelle que soit
// la personne. Le squelette mesure (body-rig.js) donne les gestes ; ici ils sont reportes sur le modele : buste
// d'apres les epaules, tete d'apres le visage, bras par cinematique inverse vers la cible de avatar-rig.js.
import * as THREE from '/vendor-three/three.module.js';
import { bendElbow, clearTorso, limbClearance } from './body-rig.js';
import { createWingSpring } from './wing-spring.js';
import { createShoulderShrug } from './shoulder-shrug.js';
import { akimbo, armLength, armStraightness, behindHead, clavicleLift, crossedArms, elbowPole, facingPalms, straighten, handTarget, isMisread, joinHands, mapBones, onEar, onEyes, pressPalms, shrugLift, torsoTurn, wristTarget, withinReach } from './avatar-rig.js';

const FORWARD = new THREE.Vector3(0, 0, 1);
const UP = new THREE.Vector3(0, 1, 0);
const IDENTITY = new THREE.Quaternion();
// Mesures de la personne dans le repere du suivi : rayon de tete du visage canonique (cm) et longueur du bras a l'echelle 1.
const USER_HEAD_RADIUS = 11;
const USER_ARM = 54;
const SCALE_TAU = 0.8; // s : taille du modele (la carrure mesuree fluctue, le modele ne doit pas « respirer »)
const TORSO_TAU = 0.12;
const CLAVICLE_TAU = 0.12;
const SHRUG_TAU = 0.04; // haussement d'epaules : mouvement bref, deja lisse par le suivi
// Vitesse maximale d'une main (longueurs de bras/s, soit ~5 m/s) et de sa rotation (rad/s) : au-dela d'un vrai geste vif.
// Un geste reel n'est donc jamais retarde ; une main qui apparait ou disparait du suivi fait le trajet au lieu de sauter.
const HAND_SPEED = 9;
const HAND_TURN = 30;
const HAND_GAP = 0.3; // s sans image : la main repart directement a sa place
const WING_LENGTH = 2; // aile / largeur d'epaules : un ecart du buste vaut d'autant moins d'angle que l'aile est longue
const FINGER_TAU = 0.06;
const NECK_SHARE = 0.4;
const PALM_SHARE = 0.36; // paume / avant-bras, pour un squelette sans doigts
const AWAY_YAW = [0.35, 0.6]; // rad
const AWAY_TAU = 0.2;
const AWAY_HEAD = 1.3; // la tete tourne un peu plus que le buste
const REST_ASIDE = 0.2; // bras que personne ne voit : il pend, legerement ecarte du buste
const UPPER_TWIST = 0.5; // meme chose pour le bras : toute la rotation du coude prise a l'epaule refermait la peau du modele
const CROSS_TAU = 0.15; // s : une main qui passe dessus ou dessous, bras croises
// Bras croises : montee de l'avant-bras (main dessous, main dessus), avance et ecart des coudes, en longueurs de bras.
const CROSS_RISE = [0.1, 0.4];
const CROSS_FORWARD = [0.3, 0.7];
const CROSS_WIDE = [0.15, 0.65];
const TUCKED = [0.7, 0.7]; // doigts de la main glissee sous l'autre bras
const EAR_TAU = 0.08; // s : une main levee vers les yeux passe a cote des oreilles
const EAR_LEAVE = 0.25; // s : temps de passer de l'oreille a la nuque
const EAR_SETTLED = 0.5; // s : posee pour de bon
const EAR_GAP = 0.8; // main sur l'oreille : distance de l'os a la tete, en epaisseurs de paume
const FOREARM_TWIST = 0.5; // part de la rotation de la main prise par l'avant-bras (sinon le poignet s'entortille)
// Une main avancee vers la camera (devant un museau, un ventre) grossirait a l'image : elle est reduite d'autant.
const HAND_SIZE_MIN = 0.5;
const HAND_SIZE_TAU = 0.08;
// Patte posee sur la camera : duree d'installation (s), distance de la paume et point de la main place au centre de
// l'image (parts de la longueur de la main), doigts a plat.
const COVER_TAU = 0.1;
const COVER_DEPTH = 0.42;
const COVER_CENTER = 0.42;
const COVER_CURL = [0, 0.05];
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
    rest.set(node, { local: node.quaternion.clone(), at: node.position.clone(), world: node.getWorldQuaternion(new THREE.Quaternion()), position: node.getWorldPosition(new THREE.Vector3()) });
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
  const wingSpring = createWingSpring();
  const shoulderShrug = createShoulderShrug();
  const state = { splay: [0, 1].map(() => [0, 0, 0, 0, 0]), scale: 0, over: [0.5, 0.5], ears: [0, 0], offEars: [Infinity, Infinity], onEars: [0, 0], cover: [0, 0], clavicles: [0, 0], raised: [0, 0], yaw: 0, away: 0, shrug: 0, wrists: [null, null], turns: [null, null], torso: new THREE.Quaternion(), fingers: [0, 1].map(() => [0, 1, 2, 3].map(() => [...RELAXED])) };

  function quantile(values, q) {
    return values.sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))] ?? 0;
  }

  /** Points du maillage au repos (20 000 au plus par maillage), chacun avec l'os qui le porte le plus. */
  function eachVertex(visit) {
    model.traverse((mesh) => {
      if (!mesh.isSkinnedMesh) return;
      const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
      const step = Math.max(1, Math.floor(position.count / 20000));
      for (let i = 0; i < position.count; i += step) {
        let best = 0;
        for (let k = 1; k < 4; k++) if (skinWeight.getComponent(i, k) > skinWeight.getComponent(i, best)) best = k;
        visit(mesh.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(mesh.matrixWorld), mesh.skeleton.bones[skinIndex.getComponent(i, best)]);
      }
    });
  }

  // Tete et poitrine du modele, d'apres les points que portent leurs os (unites du modele).
  function measureModel() {
    const headBones = new Set();
    bone('head').traverse((node) => headBones.add(node));
    const chestBones = new Set(map.spine.map((name) => nodes[name]));
    const head = [];
    const chest = [];
    eachVertex((point, owner) => (headBones.has(owner) ? head : chestBones.has(owner) ? chest : null)?.push(point));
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
      const aside = new THREE.Vector3().crossVectors(dir, thumbDir).normalize().applyQuaternion(rest.get(node).world.clone().invert());
      return { node, axis, aside };
    }));
    // Epaisseur de la main, de l'os a la paume : deux paumes se touchent par la peau.
    const inside = palm.clone().normalize();
    const owners = new Set([hand, ...digits.slice(1).map((chain) => chain[0])]);
    const depths = [];
    eachVertex((point, owner) => { if (owners.has(owner)) depths.push(point.sub(w).dot(inside)); });
    const palmDepth = Math.max(fingersDir.length() * 0.1, quantile(depths, 0.9));
    return {
      palmDepth, upperSwing: upperDir.clone().normalize(),
      clavicle: bone(`clavicle${tag}`), clavicleShare: bone(`clavicle${tag}`) ? s.distanceTo(rest.get(bone(`clavicle${tag}`)).position) / measure.width : 1, upper, lower, hand, fingers, side,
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

  // Visage perdu parce que la personne se tourne : sa derniere orientation est souvent fausse (nez au plafond), la tete
  // regarde alors la ou va le buste. Buste de face (tete baissee, main devant), elle garde sa pose.
  function headTurn(seen, lost, dt) {
    const away = lost ? THREE.MathUtils.smoothstep(Math.abs(state.yaw), ...AWAY_YAW) : 0;
    state.away += (away - state.away) * ratio(dt, AWAY_TAU);
    if (state.away < 0.002) return seen;
    const goal = new THREE.Quaternion().setFromAxisAngle(UP, state.yaw * AWAY_HEAD);
    return seen.clone().slerp(goal, state.away);
  }

  function poseTorso(skeleton, headQuat, dt) {
    const [left, right] = skeleton.arms.map((arm) => arm.shoulder);
    const across = left.map((c, i) => c - right[i]);
    const { yaw, roll } = torsoTurn(across, state.yaw);
    state.yaw = yaw;
    const pitchDeg = Math.asin(THREE.MathUtils.clamp(-FORWARD.clone().applyQuaternion(headQuat).y, -1, 1)) / -DEG;
    state.shrug = shoulderShrug.step({ neck: skeleton.neck ?? null, height: skeleton.height ?? null, width: skeleton.flatWidth, pitchDeg, turn: yaw, busy: skeleton.arms.some((arm) => arm.thumb) }, dt);
    state.torso.slerp(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, roll, 'YXZ')), ratio(dt, TORSO_TAU));
    map.spine.forEach((name, i) => orient(nodes[name], new THREE.Quaternion().slerpQuaternions(IDENTITY, state.torso, (i + 1) / map.spine.length)));
    // Clavicules au repos jusqu'a poseClavicles : les reperes du buste sont pris sans la levee de l'image d'avant.
    for (const { clavicle } of sides) {
      orient(clavicle, state.torso);
      clavicle?.position.copy(rest.get(clavicle).at);
    }
    orient(bone('neck'), new THREE.Quaternion().slerpQuaternions(state.torso, headQuat, NECK_SHARE));
    orient(bone('head'), headQuat);
  }

  // Epaules : elles montent avec les bras leves (voir clavicleLift), sinon le bras semble visse au buste.
  function poseClavicles(skeleton, dt) {
    const back = state.torso.clone().invert();
    skeleton.arms.forEach((arm, i) => {
      const node = sides[i].clavicle;
      if (!node) return;
      const upper = vec(arm.elbow).sub(vec(arm.shoulder)).applyQuaternion(back);
      const [led, shrugged] = [clavicleLift(upper.toArray()), shrugLift(state.shrug, sides[i].clavicleShare)];
      const lift = Math.max(led, shrugged);
      state.clavicles[i] += (lift * DEG - state.clavicles[i]) * ratio(dt, shrugged > led ? SHRUG_TAU : CLAVICLE_TAU);
      orient(node, state.torso.clone().multiply(bend.setFromAxisAngle(FORWARD, state.clavicles[i] * (i === 0 ? 1 : -1))));
      // Clavicule courte (grenouille) : tournee, elle ne leve presque pas l'epaule ; toute l'epaule monte du reste.
      const turned = Math.sin(shrugLift(state.shrug, sides[i].clavicleShare) * DEG) * sides[i].clavicleShare;
      state.raised[i] += (Math.max(0, state.shrug - turned) - state.raised[i]) * ratio(dt, SHRUG_TAU);
      const up = UP.clone().applyQuaternion(state.torso).multiplyScalar(state.raised[i] * measure.width * state.scale);
      const from = node.parent.getWorldPosition(new THREE.Vector3());
      node.position.copy(rest.get(node).at).add(node.parent.worldToLocal(from.add(up)));
    });
    group.updateMatrixWorld(true);
  }

  // Ailes (os facultatifs `WingL` / `WingR`) : battement lent autour de l'axe avant du modele, plus leur inertie.
  function flapWings(dt) {
    if (!nodes.WingL && !nodes.WingR) return;
    const unit = Math.max(1e-6, measure.width * state.scale) * WING_LENGTH;
    const roll = new THREE.Euler().setFromQuaternion(state.torso, 'YXZ').z;
    const swing = wingSpring.step({ x: group.position.x / unit, y: group.position.y / unit, roll }, dt);
    const { restDeg, flapDeg, periodSec } = spec.wings;
    const angle = (restDeg + Math.sin((2 * Math.PI * performance.now()) / 1000 / periodSec) * flapDeg) * DEG;
    [['WingL', 1], ['WingR', -1]].forEach(([name, side], i) => {
      orient(nodes[name], state.torso.clone().multiply(new THREE.Quaternion().setFromAxisAngle(FORWARD, (angle + swing[i]) * side)));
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
  /** Mains sur les oreilles, suivies dans le temps : une main qui ne fait que passer a cote de la tete n'y est pas. */
  function watchEars(arms, head, dt) {
    const place = (arm, side, led) => (arm.thumb ? onEar(arm, head, USER_HEAD_RADIUS, side, led) : 0);
    const eyes = arms.map((arm) => (arm.thumb ? onEyes(arm, head, USER_HEAD_RADIUS) : 0));
    const on = Math.max(...state.ears);
    arms.forEach((arm, i) => {
      const resting = place(arm, i, { on, recent: 0 }) > 0.5;
      state.onEars[i] = resting || state.offEars[i] < EAR_LEAVE ? state.onEars[i] + dt : 0;
      state.offEars[i] = resting && state.onEars[i] > EAR_SETTLED ? 0 : state.offEars[i] + dt;
      const recent = Math.max(0, Math.min(1, 2 - state.offEars[i] / EAR_LEAVE));
      const goal = arm.thumb ? place(arm, i, { on, recent }) * (1 - eyes[1 - i]) : 0;
      state.ears[i] = arm.thumb ? state.ears[i] + (goal - state.ears[i]) * ratio(dt, EAR_TAU) : 0;
    });
  }

  function reach(rig, arm, context) {
    const { scale } = state;
    const shoulder = rig.upper.getWorldPosition(new THREE.Vector3()).toArray();
    const [upper, lower] = rig.lengths.map((l) => l * scale);
    const span = upper + lower;
    const straight = armStraightness(arm);
    const user = { seen: arm.thumb ? 1 : arm.hasWrist ? 1 - straight : 0, shoulder: arm.shoulder, arm: armLength(arm, USER_ARM * context.userScale), head: context.userHead, headRadius: USER_HEAD_RADIUS, middle: context.userMiddle, width: context.userWidth };
    // Epaule levee avec le bras : un bras tendu le reste (la main monte avec elle), une main posee ne bouge pas.
    const anchor = context.shoulders[rig.side].map((c, i) => c + (shoulder[i] - c) * straight);
    const own = { shoulder: anchor, arm: span, head: context.head, headRadius: context.contactRadius, headHeight: context.contactHeight, middle: context.torso.position, width: measure.width * scale };
    const handLength = rig.handLength * scale * rig.handSize;
    let wrist = arm.thumb ? handTarget(arm.wrist, arm.tip, user, own, handLength) : wristTarget(arm.wrist, user, own);
    const aimed = Math.hypot(...wrist);
    const dir = vec(arm.tip).sub(vec(arm.wrist)).normalize();
    const outward = context.torso.x.map((c) => c * (rig.side === 0 ? 1 : -1));
    // Une main qui quitte l'oreille pour la nuque passe par le cote de la tete, jamais devant les yeux.
    const behind = arm.thumb ? behindHead(arm.wrist.map((c, i) => (c + arm.tip[i]) / 2), context.userHead, USER_HEAD_RADIUS) : 0;
    const ear = state.ears[rig.side] * (1 - behind);
    if (ear > 0) {
      // Main plaquee contre le cote de la tete du modele, doigts dans le plan de ce cote, vue par la tranche.
      dir.addScaledVector(vec(outward), -dir.dot(vec(outward)) * ear).normalize();
      const flat = context.contactRadius + rig.palmDepth * scale * EAR_GAP;
      const height = ((arm.wrist[1] + arm.tip[1]) / 2 - context.userHead[1]) * (context.contactHeight / USER_HEAD_RADIUS);
      const place = context.head.map((c, i) => c + outward[i] * flat + (i === 1 ? height : 0) - dir.getComponent(i) * handLength * 0.5);
      wrist = wrist.map((c, i) => c + (place[i] - c) * ear);
    }
    const radius = spec.armRadius * scale * measure.width;
    const hand = (w) => [w, w.map((c, i) => c + dir.getComponent(i) * handLength)];
    const closer = (from, to) => Math.hypot(...to) / Math.max(1e-6, Math.hypot(...from));
    let factor = Math.min(...hand(wrist).map((p) => closer(p, clearTorso(p, context.torso, context.chest, radius))));
    // Une main que la camera voit est devant la tete du modele, dont le museau avance plus qu'un visage ; sauf une
    // main derriere la tete, qui depasse sur le cote : la ramener devant la poserait sur le nez.
    if (arm.thumb) {
      const front = limbClearance(hand(wrist), context.head, context.snout, context.headRadius * 0.9 + radius * 0.6);
      factor = Math.min(factor, front + (1 - front) * Math.max(behind, ear));
    }
    wrist = withinReach(shoulder, wrist.map((c) => c * factor), span);
    // Main sur la hanche : bras et avant-bras dans les directions de ceux de la personne, main sur le cote du buste.
    const inTorso = (p) => { const d = p.map((c, i) => (c - arm.shoulder[i]) / context.userWidth); return [outward, context.torso.y.map((c) => -c), context.torso.z].map((axis) => axis.reduce((sum, c, i) => sum + c * d[i], 0)); };
    const local = inTorso(arm.wrist);
    const hip = akimbo(inTorso(arm.elbow), local);
    let led = arm;
    if (hip > 0) {
      const elbow = vec(arm.elbow).sub(vec(arm.shoulder)).setLength(upper).add(vec(shoulder));
      const end = vec(arm.wrist).sub(vec(arm.elbow)).setLength(lower).add(elbow);
      const aside = end.clone().sub(vec(context.torso.position)).dot(vec(outward));
      end.addScaledVector(vec(outward), Math.max(0, context.chest.halfWidth + radius - aside));
      wrist = withinReach(shoulder, wrist.map((c, i) => c + (end.getComponent(i) - c) * hip), span);
      led = { shoulder, elbow: elbow.toArray(), wrist: end.toArray() };
    }
    // Bras cache (de dos, sous l'image) : sa place lue ne vaut rien, et la sortir du buste le tendait vers la camera. Il pend.
    const hidden = arm.thumb ? 0 : arm.hidden ?? 0;
    if (hidden > 0) {
      const hanging = vec(context.torso.y).add(vec(outward).multiplyScalar(REST_ASIDE)).normalize().multiplyScalar(span * 0.97).add(vec(shoulder)).toArray();
      wrist = wrist.map((c, i) => c + (hanging[i] - c) * hidden);
    }
    if (straight > 0 && !(hidden > 0)) wrist = straighten(shoulder, wrist, span, straight);
    const pole = elbowPole({ ...arm, outward });
    if (hip > 0) elbowPole({ ...led, outward }).forEach((c, i) => { pole[i] += (c - pole[i]) * hip; });
    const thumb = ear > 0 ? vec(arm.thumb).lerp(vec(context.torso.z).negate(), ear).toArray() : arm.thumb;
    const result = { rig, arm: { ...arm, thumb }, local, sure: ear, shoulder, aimed, wrist, upper, lower, pole, radius, dir, hand };
    if (hidden > 0.5 || hip > 0.5 || ear > 0.5) return result;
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

  /**
   * Geste « main sur la camera » : la patte vient se coller a l'objectif, paume vers lui, sans que le buste bouge.
   * Le bras s'allonge s'il est trop court (il est vu dans l'axe, derriere la main). `weight` : 0 bras suivi, 1 pose finale.
   */
  function coverLens(r, weight) {
    if (weight < 0.002) return r;
    const { rig, arm } = r;
    const span = r.upper + r.lower;
    const side = rig.side === 0 ? 1 : -1;
    const up = new THREE.Vector3(side * 0.12, 1, 0).normalize();
    // La camera est a l'origine et regarde vers -Z.
    const reachOut = (stretch) => {
      const size = rig.handLength * state.scale * stretch;
      return [0, 0, -size * COVER_DEPTH].map((c, i) => c - up.getComponent(i) * size * COVER_CENTER);
    };
    const distance = (stretch) => Math.hypot(...reachOut(stretch).map((c, i) => c - r.shoulder[i]));
    let needed = 1;
    for (let pass = 0; pass < 4; pass++) needed = Math.max(1, distance(needed) / (span * 0.97));
    const stretch = 1 + (needed - 1) * weight;
    const wrist = r.wrist.map((c, i) => c + (reachOut(needed)[i] - c) * weight);
    const facing = new THREE.Vector3(-side, 0, 0);
    const thumb = (arm.thumb ? vec(arm.thumb) : facing.clone()).lerp(facing, weight);
    return {
      ...r, stretch, weight, dir: r.dir.clone().lerp(up, weight).normalize(), upper: r.upper * stretch, lower: r.lower * stretch,
      wrist: withinReach(r.shoulder, wrist, span * stretch),
      arm: { ...arm, thumb: thumb.lengthSq() > 1e-4 ? thumb.normalize().toArray() : facing.toArray(), curls: weight > 0.3 ? [0, 1, 2, 3].map(() => COVER_CURL) : arm.curls, splay: weight > 0.3 ? null : arm.splay }
    };
  }

  /**
   * Bras croises : coudes sur les cotes, avant-bras l'un sur l'autre en travers de la poitrine. La main vue se pose sur le bras
   * oppose, l'autre est glissee dessous. L'ecart des coudes est ce qu'il faut pour que les mains s'arretent au bras oppose,
   * quelles que soient les longueurs du modele.
   */
  function crossArms(arms, context, weight, dt) {
    const { x, y, z } = context.torso;
    const width = measure.width * state.scale;
    arms.forEach((r, i) => {
      const { rig, arm, radius, upper, lower } = r;
      state.over[i] += ((arm.thumb ? 1 : 0) - state.over[i]) * ratio(dt, CROSS_TAU);
      if (weight === 0) return;
      const over = state.over[i];
      const out = i === 0 ? 1 : -1;
      const hand = rig.handLength * state.scale * rig.handSize;
      const rise = lower * (CROSS_RISE[0] + (CROSS_RISE[1] - CROSS_RISE[0]) * over);
      const front = context.chest.front + radius * (1 + 1.3 * over);
      // Coudes avances jusqu'au ventre : l'avant-bras n'use pas sa longueur a en faire le tour.
      const ahead = THREE.MathUtils.clamp((front - 0.2 * lower) / upper, ...CROSS_FORWARD);
      const forward = upper * ahead;
      const flat = Math.sqrt(Math.max(lower * lower * 0.2, lower * lower - rise * rise - (front - forward) ** 2));
      const wide = THREE.MathUtils.clamp((flat + hand * 0.95 - width - radius * over) / upper, ...CROSS_WIDE);
      const low = Math.sqrt(Math.max(0.1, 1 - wide * wide - ahead * ahead)) * upper;
      const at3 = (lateral, down, depth) => vec(r.shoulder).addScaledVector(vec(x), lateral * out).addScaledVector(vec(y), down).addScaledVector(vec(z), depth);
      const elbow = at3(wide * upper, low, forward);
      const wrist = at3(wide * upper - flat, low - rise, front).toArray();
      const dir = vec(x).multiplyScalar(-out).addScaledVector(vec(y), -0.25 * over).normalize();
      r.wrist = withinReach(r.shoulder, r.wrist.map((c, k) => c + (wrist[k] - c) * weight), upper + lower);
      const pole = elbow.sub(vec(r.shoulder).add(vec(wrist)).multiplyScalar(0.5)).normalize();
      r.pole = vec(r.pole).lerp(pole, weight).normalize().toArray();
      r.dir.lerp(dir, weight).normalize();
      r.sure = Math.max(r.sure, weight);
      // Pouce vers le haut : la paume est contre le bras.
      const thumb = arm.thumb && vec(arm.thumb).lerp(vec(y).negate(), weight).toArray();
      r.arm = { ...arm, thumb, curls: arm.thumb || weight < 0.5 ? arm.curls : [0, 1, 2, 3].map(() => TUCKED), splay: arm.thumb ? arm.splay : null };
    });
  }

  // Poignet ramene a une vitesse humaine, mesuree par rapport a l'epaule (le corps qui se deplace n'est pas freine).
  function paceWrist(r, dt) {
    const { side } = r.rig;
    const span = r.upper + r.lower;
    const goal = vec(r.wrist).sub(vec(r.shoulder)).divideScalar(span);
    const last = state.wrists[side];
    if (last && dt < HAND_GAP) goal.sub(last).clampLength(0, HAND_SPEED * dt).add(last);
    state.wrists[side] = goal;
    r.wrist = goal.clone().multiplyScalar(span).add(vec(r.shoulder)).toArray();
  }

  function paceTurn(side, goal, dt) {
    const last = state.turns[side];
    state.turns[side] = last && dt < HAND_GAP ? last.rotateTowards(goal, HAND_TURN * dt) : goal.clone();
    return state.turns[side].clone();
  }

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
    rig.flipped = Boolean(arm.thumb) && !(r.weight > 0.3) && !(r.sure > 0.5) && isMisread(twistAround(tracked, fore, axis) / DEG, rig.side, rig.flipped);
    if (rig.flipped) tracked = frame(r.dir, vec(arm.thumb).negate()).multiply(rig.handRest);
    tracked = paceTurn(rig.side, tracked, dt);
    rig.upper.scale.setScalar(r.stretch ?? 1);
    const swing = new THREE.Quaternion().setFromUnitVectors(rig.upperSwing.clone().applyQuaternion(state.torso), upperDir.clone().normalize()).multiply(state.torso);
    orient(rig.upper, swing.slerp(frame(upperDir, rig.lastHinge).multiply(rig.upperRest), UPPER_TWIST));
    // Rotation propre de la main autour de l'avant-bras, dont l'avant-bras prend sa part.
    orient(rig.lower, new THREE.Quaternion().setFromAxisAngle(axis, twistAround(tracked, fore, axis) * FOREARM_TWIST).multiply(fore));
    orient(rig.hand, tracked);
    const size = arm.thumb && !(r.weight > 0.3) ? THREE.MathUtils.clamp(Math.hypot(...r.wrist) / r.aimed, HAND_SIZE_MIN, 1) : 1;
    rig.handSize += (size - rig.handSize) * ratio(dt, HAND_SIZE_TAU);
    rig.hand.scale.setScalar(rig.handSize);
    poseFingers(rig, arm, dt);
  }

  const bend = new THREE.Quaternion();
  const spread = new THREE.Quaternion();
  function poseFingers(rig, { curls, splay }, dt) {
    const k = ratio(dt, FINGER_TAU);
    const fan = state.splay[rig.side];
    fan.forEach((c, i) => { fan[i] = c + ((curls && splay ? splay[i] : 0) - c) * k; });
    rig.fingers.forEach((chain, digit) => {
      const slot = Math.min(3, digit);
      const current = state.fingers[rig.side][slot];
      const wanted = curls?.[slot] ?? RELAXED;
      if (digit <= 3) current.forEach((c, i) => { current[i] = c + (wanted[i] - c) * k; });
      // Patte a trois doigts : le dernier tient lieu d'annulaire et d'auriculaire.
      const lean = digit === 3 && rig.fingers.length < 5 ? (fan[3] + fan[4]) / 2 : fan[Math.min(4, digit)];
      chain.forEach(({ node, axis, aside }, i) => {
        const angle = digit === 0 ? current[1] * THUMB_BEND[i] : current[0] * FINGER_BEND[i][0] + current[1] * FINGER_BEND[i][1];
        node.quaternion.copy(rest.get(node).local);
        if (i === 0) node.quaternion.multiply(spread.setFromAxisAngle(aside, lean));
        node.quaternion.multiply(bend.setFromAxisAngle(axis, angle * spec.fistBend * DEG));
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
     * @param {boolean} [lost] visage non suivi : sa derniere orientation peut etre fausse
     * @param {number|null} [cover] bras (0 gauche, 1 droit) dont la patte bouche la camera
     */
    update(skeleton, seenHead, dt, cover = null, lost = false) {
      const head = { position: seenHead.position, quaternion: headTurn(seenHead.quaternion, lost && cover === null, dt) };
      poseTorso(skeleton, head.quaternion, dt);
      place(skeleton, head, dt);
      flapWings(dt);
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
      // La main vise le meme endroit, epaule levee ou non : ses reperes sont pris avant.
      context.shoulders = sides.map((rig) => rig.upper.getWorldPosition(new THREE.Vector3()).toArray());
      poseClavicles(skeleton, dt);
      watchEars(skeleton.arms, context.userHead, dt);
      const arms = skeleton.arms.map((arm, i) => reach(sides[i], arm, context));
      if (skeleton.arms.every((arm) => arm.thumb)) {
        const joined = joinHands(skeleton.arms, arms.map((r) => r.wrist), sides[0].handLength * scale * (sides[0].handSize + sides[1].handSize) / 2);
        const { facing, contact } = facingPalms(skeleton.arms);
        const palms = pressPalms(arms.map((r, i) => {
          const size = scale * r.rig.handSize;
          const across = new THREE.Vector3().crossVectors(r.dir, FORWARD).multiplyScalar(i === 0 ? -1 : 1);
          return { wrist: joined[i], dir: r.dir.toArray(), palm: across.normalize().toArray(), length: r.rig.handLength * size, depth: r.rig.palmDepth * size };
        }));
        arms.forEach((r, i) => {
          r.wrist = withinReach(r.shoulder, joined[i].map((c, k) => c + (palms[i].wrist[k] - c) * contact), r.upper + r.lower);
          r.dir.lerp(vec(palms[i].dir), contact).normalize();
          r.sure = Math.max(r.sure, facing);
          if (facing > 0) r.arm = { ...r.arm, thumb: vec(r.arm.thumb).lerp(FORWARD.clone().negate(), facing).toArray() };
        });
      }
      crossArms(arms, context, crossedArms(arms.map((r) => r.local)), dt);
      // Bras croises : une main vue par la camera passe devant l'autre bras.
      const elbows = arms.map(elbowOf);
      const cleared = arms.map((r, i) => {
        if (!r.arm.thumb) return 1;
        const other = arms[1 - i];
        const end = elbows[1 - i].map((c, k) => c + (other.wrist[k] - c) * 0.7);
        return Math.min(limbClearance(r.hand(r.wrist), other.shoulder, elbows[1 - i], r.radius * 1.6), limbClearance(r.hand(r.wrist), elbows[1 - i], end, r.radius * 1.6));
      });
      const posed = arms.map((r, i) => {
        r.wrist = withinReach(r.shoulder, r.wrist.map((c) => c * cleared[i]), r.upper + r.lower);
        paceWrist(r, dt);
        state.cover[i] += ((cover === i ? 1 : 0) - state.cover[i]) * ratio(dt, COVER_TAU);
        const final = coverLens(r, state.cover[i]);
        poseArm(final, dt);
        return final;
      });
      group.updateMatrixWorld(true);
      return posed.map((r) => ({ shoulder: r.shoulder, elbow: elbowOf(r), wrist: r.wrist, tip: r.hand(r.wrist)[1], thumb: r.arm.thumb }));
    }
  };
}
