import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { sourceCameras } from '../src/integrations/camskin/web/camera-list.js';
import { plateMatches } from '../src/integrations/camskin/web/camera-output.js';
import { BODY_JOINT, blendSkeleton, limbClearance, shoulderDepth, solveBody } from '../src/integrations/camskin/web/body-rig.js';
import { assignHands } from '../src/integrations/camskin/web/hand-assign.js';
import { createHandHold } from '../src/integrations/camskin/web/hand-hold.js';
import { GRID_WIDTH, bodyFromTorso, createPlateSilhouette, differenceMask, estimateDrift, torsoFromMask } from '../src/integrations/camskin/web/plate-silhouette.js';

const require = createRequire(import.meta.url);
const { createCameraSink, isSupportedSize } = require('../desktop/camskin/camera-sink.cjs');

// Fausse bibliothèque native : note les appels, sans DLL.
function fakeNative({ createResult = () => ({ id: 1 }) } = {}) {
  const calls = [];
  return {
    calls,
    api: {
      create: (width, height, framerate) => {
        calls.push(['create', width, height, framerate]);
        return createResult();
      },
      remove: (camera) => calls.push(['remove', camera]),
      send: (camera, pixels) => calls.push(['send', camera, pixels.length]),
      connected: () => true
    }
  };
}

const frame = (width, height) => new Uint8Array(width * height * 4);

test('caméras proposées : jamais la caméra virtuelle des skins, ni un micro', () => {
  const camera = (label) => ({ kind: 'videoinput', label });
  const devices = [camera('Klixa Camera'), camera('Logitech StreamCam'), { kind: 'audioinput', label: 'Micro' }, camera('OBS Virtual Camera')];
  assert.deepEqual(sourceCameras(devices).map(({ label }) => label), ['Logitech StreamCam', 'OBS Virtual Camera']);
});

test('taille de caméra : multiples de 4, bornes', () => {
  assert.equal(isSupportedSize(1920, 1080), true);
  assert.equal(isSupportedSize(1280, 720), true);
  assert.equal(isSupportedSize(1366, 768), false);
  assert.equal(isSupportedSize(0, 720), false);
  assert.equal(isSupportedSize(8192, 4320), false);
  assert.equal(isSupportedSize(1280.5, 720), false);
});

test('pont caméra : crée le périphérique à la première image, sans cadence imposée', () => {
  const native = fakeNative();
  const sink = createCameraSink({ dllPath: 'x.dll', load: () => native.api });
  assert.equal(sink.send(frame(1280, 720), 1280, 720), true);
  assert.equal(sink.send(frame(1280, 720), 1280, 720), true);
  assert.deepEqual(native.calls.map((call) => call[0]), ['create', 'send', 'send']);
  assert.deepEqual(native.calls[0], ['create', 1280, 720, 0]);
  assert.equal(sink.isWatched(), true);
});

test('pont caméra : recrée le périphérique quand la taille de l’image change', () => {
  const native = fakeNative();
  const sink = createCameraSink({ dllPath: 'x.dll', load: () => native.api });
  sink.send(frame(1280, 720), 1280, 720);
  sink.send(frame(1920, 1080), 1920, 1080);
  assert.deepEqual(native.calls.map((call) => call[0]), ['create', 'send', 'remove', 'create', 'send']);
  assert.deepEqual(native.calls[3], ['create', 1920, 1080, 0]);
});

test('pont caméra : refuse une image mal formée sans toucher au périphérique', () => {
  const native = fakeNative();
  const sink = createCameraSink({ dllPath: 'x.dll', load: () => native.api });
  assert.equal(sink.send(frame(1280, 720), 1920, 1080), false);
  assert.equal(sink.send(new Uint8Array(10), 1366, 768), false);
  assert.equal(sink.send(Array.from({ length: 16 * 16 * 4 }), 16, 16), false);
  assert.deepEqual(native.calls, []);
  assert.equal(sink.isWatched(), false);
});

test('pont caméra : périphérique déjà tenu par un autre processus', () => {
  const native = fakeNative({ createResult: () => null });
  const sink = createCameraSink({ dllPath: 'x.dll', load: () => native.api });
  assert.equal(sink.send(frame(1280, 720), 1280, 720), false);
  assert.equal(sink.send(frame(1280, 720), 1280, 720), false);
  // Une nouvelle tentative à chaque image : l'autre processus peut libérer le périphérique.
  assert.deepEqual(native.calls.map((call) => call[0]), ['create', 'create']);
});

test('pont caméra : DLL illisible signalée une seule fois', () => {
  const errors = [];
  let loads = 0;
  const sink = createCameraSink({
    dllPath: 'absente.dll',
    load: () => {
      loads++;
      throw new Error('introuvable');
    },
    onError: (message) => errors.push(message)
  });
  assert.equal(sink.send(frame(1280, 720), 1280, 720), false);
  assert.equal(sink.send(frame(1280, 720), 1280, 720), false);
  assert.equal(loads, 1);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /introuvable/);
});

test('pont caméra : stop libère le périphérique, l’image suivante le recrée', () => {
  const native = fakeNative();
  const sink = createCameraSink({ dllPath: 'x.dll', load: () => native.api });
  sink.send(frame(1280, 720), 1280, 720);
  sink.stop();
  sink.stop();
  sink.send(frame(1280, 720), 1280, 720);
  assert.deepEqual(native.calls.map((call) => call[0]), ['create', 'send', 'remove', 'create', 'send']);
});

// Corps de face : épaules à l'image, tout le reste invisible. Points [x, y, z monde (m), visibilité]
// dans l'ordre de BODY_LANDMARKS.
function bodyWithShoulders(left, right, { headZ = 0, shoulderZ = 0 } = {}) {
  const body = Array.from({ length: 15 }, () => [0.5, 1.6, 0, 0.02]);
  for (const joint of [BODY_JOINT.nose, BODY_JOINT.earL, BODY_JOINT.earR]) body[joint] = [0.5, -0.4, headZ, 0.1];
  body[BODY_JOINT.shoulderL] = [...left, shoulderZ, 1];
  body[BODY_JOINT.shoulderR] = [...right, shoulderZ, 1];
  return body;
}

test('racine au torse : la distance des épaules se déduit de leur écart à l’image', () => {
  const view = { w: 1920, h: 1080 };
  const near = shoulderDepth(bodyWithShoulders([0.7, 0.8], [0.3, 0.8]), view, 36);
  const far = shoulderDepth(bodyWithShoulders([0.6, 0.8], [0.4, 0.8]), view, 36);
  // Deux fois plus serrées à l'image : deux fois plus loin.
  assert.ok(Math.abs(far / near - 2) < 1e-9);
  // Replacées à cette distance, les épaules retrouvent leur écart réel.
  const skeleton = solveBody(bodyWithShoulders([0.7, 0.8], [0.3, 0.8]), view, near, { shoulderSpread: 1, rootAtShoulders: true });
  assert.ok(Math.abs(skeleton.shoulderWidth - 36) < 0.01);
  assert.equal(shoulderDepth(bodyWithShoulders([0.5, 0.8], [0.5, 0.8]), view, 36), null);
  assert.equal(shoulderDepth(bodyWithShoulders([0.7, 0.8], [0.3, 0.8]), view, 0), null);
});

test('racine au torse : la tête hors champ ne déplace plus le corps', () => {
  const view = { w: 1920, h: 1080 };
  const solve = (headZ) => solveBody(bodyWithShoulders([0.7, 0.8], [0.3, 0.8], { headZ }), view, 80, { rootAtShoulders: true });
  // Nez et oreilles inventés par le modèle (profondeur quelconque) : le torse reste à la même place.
  assert.deepEqual(solve(-0.5).shoulderMid, solve(0.5).shoulderMid);
  // Sans la racine au torse, cette même profondeur inventée déplace le corps.
  const drift = (headZ) => solveBody(bodyWithShoulders([0.7, 0.8], [0.3, 0.8], { headZ }), view, 80).shoulderMid[2];
  assert.notEqual(drift(-0.5), drift(0.5));
});

// Main détectée : seul le poignet (premier point) compte pour l'attribution.
const handAt = (x, y, side) => ({ lm: [[x, y, 0]], side });

test('mains : une main garde son bras d’une mesure à l’autre, quoi que disent le corps et le modèle', () => {
  // Poignets du corps cachés (inventés, ils sautent d'un côté à l'autre) et côté annoncé qui change.
  const body = (wristLX, wristRX) => {
    const points = bodyWithShoulders([0.67, 0.75], [0.33, 0.75]);
    points[BODY_JOINT.wristL] = [wristLX, 0.9, 0, 0.02];
    points[BODY_JOINT.wristR] = [wristRX, 0.9, 0, 0.02];
    return points;
  };
  let previous = [null, null];
  const sides = [];
  for (let i = 0; i < 20; i++) {
    const slots = assignHands([handAt(0.68, 0.98, i % 2)], i % 3 ? body(0.69, 0.3) : body(0.3, 0.69), previous);
    previous = slots.map((lm) => (lm ? [lm[0][0], lm[0][1]] : null));
    sides.push(slots[0] ? 0 : 1);
  }
  // Main à droite de l'image non retournée = côté de l'épaule gauche de la personne, et elle y reste.
  assert.deepEqual([...new Set(sides)], [0]);
});

test('mains : le poignet du corps bien vu l’emporte sur l’épaule, deux mains croisées gardent leur bras', () => {
  const points = bodyWithShoulders([0.67, 0.75], [0.33, 0.75]);
  // Bras gauche passé devant le corps : son poignet, bien vu, est du côté de l'épaule droite.
  points[BODY_JOINT.wristL] = [0.35, 0.6, 0, 0.9];
  const crossed = assignHands([handAt(0.36, 0.6, 1)], points, [null, null]);
  assert.ok(crossed[0] && !crossed[1]);
  // Une erreur passée ne reste pas collée : la main était portée par le bras droit à la mesure
  // précédente, le poignet gauche bien vu la reprend.
  const corrected = assignHands([handAt(0.36, 0.6, 1)], points, [null, [0.36, 0.6]]);
  assert.ok(corrected[0] && !corrected[1]);
  // Deux mains échangées, les deux poignets bien vus : chacune retrouve son bras.
  points[BODY_JOINT.wristL] = [0.7, 0.6, 0, 0.9];
  points[BODY_JOINT.wristR] = [0.3, 0.6, 0, 0.9];
  const swapped = assignHands([handAt(0.7, 0.61, 1), handAt(0.3, 0.61, 0)], points, [[0.3, 0.6], [0.7, 0.6]]);
  assert.equal(swapped[0][0][0], 0.7);
  assert.equal(swapped[1][0][0], 0.3);
  // Deux mains suivies qui échangent leurs positions petit à petit, l'une au-dessus de l'autre :
  // chacune garde son bras.
  let previous = [[0.6, 0.55], [0.4, 0.65]];
  for (let step = 1; step <= 10; step++) {
    const left = 0.6 - 0.02 * step;
    const right = 0.4 + 0.02 * step;
    const slots = assignHands([handAt(right, 0.65, 0), handAt(left, 0.55, 1)], null, previous);
    assert.equal(slots[0][0][0], left);
    assert.equal(slots[1][0][0], right);
    previous = slots.map((lm) => [lm[0][0], lm[0][1]]);
  }
});

// Bras croisés mesurés sur une vraie vidéo : coudes bas, main droite passée du côté de l'épaule gauche.
// Une main n'est maintenue que si elle a été suivie assez longtemps : une seconde suffit pour la durée maximale.
const trackUntil = (hold, slot, wrist, points, end) => { for (let i = 10; i >= 0; i--) hold.track(slot, wrist, points, end - i / 10); };

const crossedBody = () => {
  const points = bodyWithShoulders([0.67, 0.55], [0.33, 0.55]);
  points[BODY_JOINT.elbowL] = [0.7, 0.93, 0, 0.7];
  points[BODY_JOINT.elbowR] = [0.35, 0.92, 0, 0.5];
  return points;
};
const crossedHand = (side) => {
  const lm = Array.from({ length: 21 }, () => [0.61, 0.8, 0]);
  lm[9] = [0.66, 0.76, 0];
  return { lm, side };
};

test('mains : bras croisés, la main va au bras qui peut la porter, même mal attribuée avant', () => {
  for (const previous of [[null, null], [[0.61, 0.8], null]]) {
    const slots = assignHands([crossedHand(0)], crossedBody(), previous);
    assert.ok(!slots[0] && slots[1]);
  }
});

test('mains : mêmes décisions pour une personne plus petite ou plus loin de la caméra', () => {
  const shrink = ([x, y, ...rest], k) => [0.5 + (x - 0.5) * k, 0.5 + (y - 0.5) * k, ...rest];
  for (const k of [0.45, 0.7, 1, 1.3]) {
    const points = crossedBody().map((p) => shrink(p, k));
    const hand = { lm: crossedHand(0).lm.map((p) => shrink(p, k)), side: 0 };
    const slots = assignHands([hand], points, [null, null]);
    assert.ok(!slots[0] && slots[1], `échelle ${k}`);
    // Maintien : un coude déplacé d'un quart de largeur d'épaules lâche la main à toute distance.
    const hold = createHandHold();
    trackUntil(hold, 1, hand.lm[0], points, 0);
    const moved = crossedBody();
    moved[BODY_JOINT.elbowR] = [0.27, 0.92, 0, 0.5];
    assert.equal(hold.keeps(1, points, 0.2), true, `échelle ${k}`);
    moved[BODY_JOINT.elbowR][0] = 0.25;
    assert.equal(hold.keeps(1, moved.map((p) => shrink(p, k)), 0.3), false, `échelle ${k}`);
  }
});

test('mains : une main détectée deux fois ne sert qu’un bras', () => {
  const slots = assignHands([crossedHand(0), crossedHand(1)], crossedBody(), [null, null]);
  assert.equal(slots.filter(Boolean).length, 1);
});

test('bras : la main perdue fait glisser le bras vers le repos, puis il s’y pose', () => {
  const skeleton = (wrist, thumb) => ({ scale: 1, shoulderWidth: 40, shoulderMid: [0, 0, -60], hipMid: [0, -45, -60],
    arms: [0, 1].map(() => ({ shoulder: [0, 0, -60], elbow: [0, -28, -60], wrist, tip: wrist, thumb })) });
  const rest = skeleton([0, -54, -60], null);
  let shown = skeleton([0, 0, -40], [1, 0, 0]);
  const travel = [];
  for (let i = 0; i < 60; i++) {
    const next = blendSkeleton(shown, rest, 0.67, 1 / 60);
    travel.push(Math.hypot(...next.arms[0].wrist.map((c, a) => c - shown.arms[0].wrist[a])));
    shown = next;
  }
  assert.ok(Math.max(...travel) < 12, `plus grand pas ${Math.max(...travel)}`);
  assert.ok(Math.abs(shown.arms[0].wrist[1] + 54) < 0.5);
});

test('main posée sur l’autre bras : ramenée devant lui, sur les mêmes pixels, sans saut à l’approche', () => {
  const from = [10, 0, -60];
  const to = [10, -28, -60];
  const hand = (x, z) => [0, 0.5, 1].map((t) => [x * (-z / 60), (-14 + 4 * t) * (-z / 60), z]);
  // Enfouie dans le bras, ou jugée derrière lui : elle ressort devant.
  for (const z of [-60, -66]) {
    const points = hand(10, z);
    const factor = limbClearance(points, from, to, 9);
    assert.ok(factor < 1);
    assert.ok(points.every((p) => -p[2] * factor < 60 - 7), `profondeur ${-points[0][2] * factor}`);
  }
  assert.equal(limbClearance(hand(10, -45), from, to, 9), 1, 'déjà devant');
  assert.equal(limbClearance(hand(-20, -66), from, to, 9), 1, 'à côté du bras');
  // La main glisse jusqu'au bras : aucun à-coup d'un pas à l'autre.
  let previous = 1;
  for (let x = -20; x <= 10; x += 0.5) {
    const factor = limbClearance(hand(x, -66), from, to, 9);
    assert.ok(Math.abs(factor - previous) < 0.04, `saut de ${previous} à ${factor} en x=${x}`);
    previous = factor;
  }
});

test('mains : sans repère, le côté annoncé par le modèle des mains décide', () => {
  const slots = assignHands([handAt(0.5, 0.5, 1)], null, [null, null]);
  assert.ok(!slots[0] && slots[1]);
});

test('maintien d’une main : tenue quand le suivi décroche, elle suit les épaules', () => {
  const hold = createHandHold({ seconds: 2 });
  const body = bodyWithShoulders([0.67, 0.75], [0.33, 0.75]);
  assert.equal(hold.keeps(0, body, 0), false, 'rien à maintenir avant un premier suivi');
  trackUntil(hold, 0, [0.4, 0.8], body, 10);
  assert.equal(hold.keeps(0, body, 10.5), true);
  // Le buste se décale de 5 % vers la droite et descend un peu : la main maintenue aussi.
  const moved = bodyWithShoulders([0.72, 0.77], [0.38, 0.77]);
  assert.deepEqual(hold.shift(0, moved).map((v) => Math.round(v * 100) / 100), [0.05, 0.02]);
  assert.deepEqual(hold.wrist(0, moved).map((v) => Math.round(v * 100) / 100), [0.45, 0.82]);
  // Délai écoulé : la main est lâchée, et oubliée.
  assert.equal(hold.keeps(0, body, 12.1), false);
  assert.equal(hold.has(0), false);
});

test('maintien d’une main : lâchée dès que le corps montre que le bras a bougé', () => {
  const withArm = (elbow, wrist) => {
    const points = bodyWithShoulders([0.67, 0.75], [0.33, 0.75]);
    points[BODY_JOINT.elbowL] = elbow;
    points[BODY_JOINT.wristL] = wrist;
    return points;
  };
  const crossed = withArm([0.7, 0.95, 0, 0.6], [0.4, 0.8, 0, 0.03]);
  // Poignet du corps bien vu, loin de la main maintenue : le bras est ailleurs.
  const hold = createHandHold();
  trackUntil(hold, 0, [0.4, 0.8], crossed, 0);
  assert.equal(hold.keeps(0, withArm([0.7, 0.95, 0, 0.6], [0.8, 0.5, 0, 0.9]), 0.2), false);
  // Coude bien vu avant et maintenant, déplacé : idem.
  trackUntil(hold, 0, [0.4, 0.8], crossed, 0);
  assert.equal(hold.keeps(0, withArm([0.85, 0.8, 0, 0.6], [0.4, 0.8, 0, 0.03]), 0.2), false);
  // Poignet caché (inventé) ailleurs et coude en place : la main reste maintenue.
  trackUntil(hold, 0, [0.4, 0.8], crossed, 0);
  assert.equal(hold.keeps(0, withArm([0.71, 0.95, 0, 0.6], [0.9, 1.4, 0, 0.03]), 0.2), true);
});

// Masque 40 x 20 : un buste (colonnes `from` à `to`) sur les lignes `rows`.
function maskWithTorso(from, to, rows = [0, 20]) {
  const width = 40;
  const height = 20;
  const mask = new Uint8Array(width * height);
  for (let y = rows[0]; y < rows[1]; y++) mask.fill(1, y * width + from, y * width + to);
  return { mask, width, height };
}

test('silhouette : centre et largeur du buste qui touche le haut de l’image', () => {
  const { mask, width, height } = maskWithTorso(10, 26);
  assert.deepEqual(torsoFromMask(mask, width, height), { center: 18 / 40, width: 16 / 40 });
  // Un trou étroit (pli de vêtement, reflet) ne coupe pas le buste en deux.
  mask[2 * width + 17] = 0;
  assert.deepEqual(torsoFromMask(mask, width, height), { center: 18 / 40, width: 16 / 40 });
});

test('silhouette : refusée si le buste ne touche pas le haut, est trop étroit ou morcelé', () => {
  const away = maskWithTorso(10, 26, [6, 20]);
  assert.equal(torsoFromMask(away.mask, away.width, away.height), null);
  const thin = maskWithTorso(10, 13);
  assert.equal(torsoFromMask(thin.mask, thin.width, thin.height), null);
  const short = maskWithTorso(10, 26, [0, 3]);
  assert.equal(torsoFromMask(short.mask, short.width, short.height), null);
});

test('silhouette : la différence avec le décor donne le masque et la part d’image changée', () => {
  const plate = new Uint8ClampedArray(4 * 4).fill(100);
  const frame = plate.slice();
  frame.set([250, 100, 100, 255], 4);
  frame.set([110, 110, 110, 255], 8);
  const mask = new Uint8Array(4);
  assert.equal(differenceMask(frame, plate, mask), 0.25);
  assert.deepEqual([...mask], [0, 1, 0, 0]);
});

test('silhouette : mesure refusée quand presque toute l’image diffère (éclairage changé)', () => {
  const pixels = (value) => new Uint8ClampedArray(GRID_WIDTH * 90 * 4).fill(value);
  const finder = createPlateSilhouette({ sample: (source) => source });
  finder.setPlate(pixels(40), GRID_WIDTH / 90);
  // Bords incohérents avec le décor (bruit fort) : aucune dérive fiable, donc aucune correction.
  const noisy = pixels(40);
  for (let i = 0; i < noisy.length; i += 4) noisy.fill(i % 8 ? 250 : 5, i, i + 3);
  assert.equal(finder.measure(noisy), null);
  assert.equal(finder.info().coverage, 1);
  assert.deepEqual(finder.info().gains, [1, 1, 1]);
});

test('silhouette : la dérive d’exposition de la caméra est retirée avant la comparaison', () => {
  // Décor en dégradé, image 1,5 fois plus claire partout (exposition automatique), plus un buste sombre.
  const width = 40;
  const height = 20;
  const plate = new Uint8ClampedArray(width * height * 4);
  const frame = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const base = 60 + x * 2;
      plate.set([base, base, base, 255], p);
      const torso = x >= 14 && x < 28;
      frame.set(torso ? [10, 10, 10, 255] : [base * 1.5, base * 1.5, base * 1.5, 255], p);
    }
  }
  const gains = estimateDrift(frame, plate, width, height);
  assert.ok(gains.every((gain) => Math.abs(gain - 1.5) < 0.1), `gains ${gains}`);
  const raw = new Uint8Array(width * height);
  const corrected = new Uint8Array(width * height);
  // Sans correction, une bonne part du décor passe pour la personne ; avec, il ne reste que le buste.
  assert.ok(differenceMask(frame, plate, raw) > 0.6);
  assert.equal(differenceMask(frame, plate, corrected, 90, gains), 14 / 40);
  assert.deepEqual(torsoFromMask(corrected, width, height), { center: 21 / 40, width: 14 / 40 });
});

test('silhouette : les épaules déduites du buste donnent un torse au squelette', () => {
  const body = bodyFromTorso({ center: 0.5, width: 0.5 });
  const view = { w: 1920, h: 1080 };
  const depth = shoulderDepth(body, view, 36);
  const skeleton = solveBody(body, view, depth, { shoulderSpread: 1, rootAtShoulders: true });
  assert.ok(skeleton, 'les épaules placées juste au-dessus de l’image restent acceptées');
  assert.ok(Math.abs(skeleton.shoulderWidth - 36) < 0.01);
  // Bras au repos : rien n'est mesuré en dessous des épaules.
  assert.equal(skeleton.arms.every((arm) => !arm.hasElbow && !arm.hasWrist), true);
});

test('décor vide : accepté au même format d’image seulement', () => {
  assert.equal(plateMatches({ width: 1920, height: 1080 }, 1280, 720), true);
  assert.equal(plateMatches({ width: 1280, height: 720 }, 1280, 720), true);
  assert.equal(plateMatches({ width: 1280, height: 960 }, 1280, 720), false);
  assert.equal(plateMatches(null, 1280, 720), false);
  assert.equal(plateMatches({ width: 0, height: 0 }, 1280, 720), false);
  assert.equal(plateMatches({ width: 1280, height: 720 }, 0, 0), false);
});
