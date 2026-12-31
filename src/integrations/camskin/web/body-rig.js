// Corps d'un skin 3D : conversion des points de pose MediaPipe (epaules, coudes, poignets, mains,
// hanches) en squelette dans le repere de la camera virtuelle du rendu (cm), puis en reperes de
// segments. Module pur (aucune dependance) : testable sous Node et partage par le rendu et le serveur.
//
// Repere camera : +X vers la droite de l'image, +Y vers le haut, la camera regarde vers -Z (un
// point devant la camera a Z < 0). Les coordonnees de pose sont celles de l'image NON retournee.

/** Indices MediaPipe Pose conserves dans la trame, dans l'ordre : voir BODY_JOINT. */
export const BODY_LANDMARKS = [0, 7, 8, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 23, 24];

/** Position de chaque point dans le tableau de la trame (`body[BODY_JOINT.nose]`). */
export const BODY_JOINT = {
  nose: 0, earL: 1, earR: 2, shoulderL: 3, shoulderR: 4, elbowL: 5, elbowR: 6, wristL: 7, wristR: 8,
  pinkyL: 9, pinkyR: 10, indexL: 11, indexR: 12, hipL: 13, hipR: 14
};

const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
/** Transition douce de 0 (v <= lo) a 1 (v >= hi). */
function smoothstep(lo, hi, v) {
  const t = clamp((v - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
}
// Prediction : vitesse (largeur d'image par seconde) sous laquelle on n'extrapole pas, et a partir de laquelle on extrapole pleinement.
const PREDICT_MIN_SPEED = 0.04;
const PREDICT_FULL_SPEED = 0.15;

/**
 * Valide les points de corps d'une trame (le serveur local ne relaie rien de mal forme).
 * Chaque point : [x, y, z, visibilite] ; x/y = image normalisee (0..1, peut deborder un peu),
 * z = profondeur monde en metres relative aux hanches, visibilite 0..1.
 * @returns {number[][]|null} copie nettoyee, ou null si invalide
 */
export function sanitizeBody(raw) {
  if (!Array.isArray(raw) || raw.length !== BODY_LANDMARKS.length) return null;
  const out = [];
  for (const p of raw) {
    if (!Array.isArray(p) || p.length !== 4 || !p.every(finite)) return null;
    const [x, y, z, v] = p;
    if (x < -2 || x > 3 || y < -2 || y > 3 || Math.abs(z) > 5 || v < 0 || v > 1) return null;
    out.push([x, y, z, v]);
  }
  return out;
}

/**
 * Filtre anti-tremblement "One Euro" sur les points du corps : tres lisse quand on ne bouge pas
 * (le bruit du modele disparait), quasi sans retard quand on bouge vite. Un filtre par coordonnee
 * (x, y, z) de chaque point ; la visibilite est reprise telle quelle.
 * @param {{ minCutoff?: number, beta?: number, dCutoff?: number, vCutoff?: number }} [options] minCutoff (Hz) : lissage au repos ;
 *   beta : reactivite aux mouvements rapides ; dCutoff : lissage de la vitesse ; vCutoff : lissage de la vitesse de prediction ;
 *   brisk : points dont la hauteur garde un lissage fixe (`briskCutoff`, Hz). Un haussement d'epaules est trop petit pour
 *   accelerer le filtre : il arrivait 30 a 50 ms plus tard (mesure), contre 0 a 10 ainsi
 */
export function createBodyFilter({ minCutoff = 0.6, beta = 8, dCutoff = 1, vCutoff = 4, zMinCutoff = 0.25, zBeta = 1.5, visTau = 0.25, brisk = [], briskCutoff = 6 } = {}) {
  let state = null; // [point][axe] -> { x, dx, v } ; dx = vitesse tres lissee (reglage du filtre), v = vitesse pour la prediction
  let vis = null;
  let lastT = null;
  const alpha = (cutoff, dt) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
  return {
    reset() { state = null; vis = null; lastT = null; },
    /** @param {number[][]} body points valides ; @param {number} t horloge en secondes */
    filter(body, t) {
      const dt = lastT === null ? 0 : t - lastT;
      lastT = t;
      // Premiere mesure, horloge qui recule (changement de camera) ou trou trop long : on repart de zero.
      if (!state || dt <= 0 || dt > 0.5 || state.length !== body.length) {
        state = body.map((p) => [0, 1, 2].map((a) => ({ x: p[a], dx: 0, v: 0 })));
        vis = body.map((p) => p[3]);
        return body.map((p) => [...p]);
      }
      // Visibilite lissee : elle oscille d'une image a l'autre autour des seuils, ce qui ferait sauter les membres.
      const kVis = 1 - Math.exp(-dt / visTau);
      return body.map((p, i) => {
        const out = [0, 1, 2].map((a) => {
          const s = state[i][a];
          const before = s.x;
          const dx = (p[a] - s.x) / dt;
          s.dx += alpha(dCutoff, dt) * (dx - s.dx);
          // La profondeur (axe 2) est bien plus bruitee que la position dans l'image : filtre plus ferme.
          const eased = a === 2 ? zMinCutoff + zBeta * Math.abs(s.dx) : minCutoff + beta * Math.abs(s.dx);
          const cutoff = a === 1 && brisk.includes(i) ? Math.max(briskCutoff, eased) : eased;
          s.x += alpha(cutoff, dt) * (p[a] - s.x);
          s.v += alpha(vCutoff, dt) * ((s.x - before) / dt - s.v);
          return s.x;
        });
        vis[i] += (p[3] - vis[i]) * kVis;
        return [...out, vis[i]];
      });
    },
    /**
     * Points extrapoles `lead` secondes apres la derniere mesure (compense le retard de la mesure et
     * donne une position a chaque image affichee, meme si la pose est mesuree moins souvent).
     * Seuls x et y sont extrapoles : la profondeur est trop bruitee pour ca. Sous une petite vitesse
     * (immobile), rien n'est extrapole : la prediction n'ajoute pas de tremblement au repos.
     * @returns {number[][]|null} null sans mesure
     */
    predict(lead) {
      if (!state) return null;
      return state.map((axes, i) => {
        const speed = Math.hypot(axes[0].v, axes[1].v);
        const gain = lead * smoothstep(PREDICT_MIN_SPEED, PREDICT_FULL_SPEED, speed);
        return [axes[0].x + axes[0].v * gain, axes[1].x + axes[1].v * gain, axes[2].x, vis[i]];
      });
    }
  };
}

/**
 * Le corps detecte est-il plausible ? Quand il ne reste qu'un bras ou une main dans l'image, le modele du
 * corps "voit" parfois un petit corps fantome dessus. On le reconnait a ses proportions : epaules
 * minuscules, ou buste (epaules -> hanches bien visibles) beaucoup trop court pour sa largeur.
 * @param {number[][]} body points du corps (voir sanitizeBody)
 * @param {number} aspect largeur / hauteur de l'image
 */
export function isPlausibleBody(body, aspect) {
  const J = BODY_JOINT;
  const span = (a, b) => Math.hypot((body[a][0] - body[b][0]) * aspect, body[a][1] - body[b][1]); // en hauteurs d'image
  const shoulders = span(J.shoulderL, J.shoulderR);
  if (shoulders < MIN_SHOULDER_SPAN) return false;
  if (body[J.hipL][3] >= 0.5 && body[J.hipR][3] >= 0.5) {
    const torso = Math.hypot(
      ((body[J.shoulderL][0] + body[J.shoulderR][0] - body[J.hipL][0] - body[J.hipR][0]) / 2) * aspect,
      (body[J.shoulderL][1] + body[J.shoulderR][1] - body[J.hipL][1] - body[J.hipR][1]) / 2
    );
    if (torso < shoulders * MIN_TORSO_RATIO) return false;
  }
  return true;
}
// Ecart minimal des epaules (en hauteurs d'image) et hauteur minimale du buste rapportee a cet ecart
// (un vrai buste fait ~1,3 fois la largeur d'epaules ; marge large pour une personne penchee).
const MIN_SHOULDER_SPAN = 0.08;
const MIN_TORSO_RATIO = 0.7;

// Largeur d'epaules (fraction de la largeur de l'image) pour laquelle les distances du suivi sont reglees.
const REFERENCE_SPAN = 0.34;
const BODY_SCALE_RANGE = [0.4, 2];
/**
 * Taille de la personne a l'image, 1 pour la largeur d'epaules de reference : les distances qui servent a
 * reconnaitre une main ou un bras sont multipliees par elle, pour valoir quels que soient la carrure, la
 * distance a la camera et son objectif. 1 sans epaules visibles. Bornee : de profil, les epaules se confondent.
 */
export function bodyScale(points) {
  const [left, right] = points ? [points[BODY_JOINT.shoulderL], points[BODY_JOINT.shoulderR]] : [];
  if (!points || left[3] < 0.5 || right[3] < 0.5) return 1;
  return Math.min(BODY_SCALE_RANGE[1], Math.max(BODY_SCALE_RANGE[0], Math.hypot(left[0] - right[0], left[1] - right[1]) / REFERENCE_SPAN));
}

/** Nombre de points d'une main (MediaPipe Hand Landmarker) et indices utilises. */
export const HAND_POINTS = 21;
const HAND_JOINT = { wrist: 0, thumbTip: 4, indexBase: 5, indexTip: 8, middleBase: 9, middleTip: 12, ringTip: 16, pinkyBase: 17, pinkyTip: 20 };

/**
 * Valide les mains d'une trame : `[main gauche|null, main droite|null]` (gauche/droite de la personne,
 * meme ordre que les bras du squelette). Chaque main : 21 points [x, y, z] ; x/y = image normalisee,
 * z = profondeur relative au poignet (meme echelle que x, negatif = plus pres de la camera).
 * @returns {(number[][]|null)[]|null} copie nettoyee, ou null si invalide
 */
export function sanitizeHands(raw) {
  if (!Array.isArray(raw) || raw.length !== 2) return null;
  const out = [];
  for (const hand of raw) {
    if (hand === null) {
      out.push(null);
      continue;
    }
    if (!Array.isArray(hand) || hand.length !== HAND_POINTS) return null;
    const points = [];
    for (const q of hand) {
      if (!Array.isArray(q) || q.length !== 3 || !q.every(finite)) return null;
      if (q[0] < -2 || q[0] > 3 || q[1] < -2 || q[1] > 3 || Math.abs(q[2]) > 3) return null;
      points.push([q[0], q[1], q[2]]);
    }
    out.push(points);
  }
  return out;
}

// --- Petits outils vectoriels (tableaux [x, y, z]) ---------------------------------------
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = (a) => Math.hypot(a[0], a[1], a[2]);
const mix = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
const mid = (a, b) => mix(a, b, 0.5);
function normalize(a, fallback = [0, -1, 0]) {
  const l = length(a);
  return l > 1e-6 ? mul(a, 1 / l) : [...fallback];
}

/**
 * Point image (x, y normalises) place a la profondeur `depth` (cm devant la camera) dans le
 * repere camera du rendu. Un point garde le meme pixel quelle que soit sa profondeur : la
 * profondeur n'influence que la taille et l'orientation des segments, jamais l'alignement.
 */
export function unproject(x, y, w, h, depth, fovDeg) {
  const k = Math.tan((fovDeg * Math.PI) / 360);
  return [(2 * x - 1) * k * (w / h) * depth, (1 - 2 * y) * k * depth, -depth];
}

// Bornes de la distance des epaules deduite de leur ecart a l'image (cm).
const SHOULDER_DEPTH_RANGE = [15, 400];
// Part de la carrure vue de face en dessous de laquelle la mesure n'est plus que du bruit (plein profil).
const SHOULDER_FACING_MIN = 0.35;
const SHOULDER_FACING_TRUST = [0.55, 0.85];

/**
 * Distance des epaules a la camera (cm), deduite de leur ecart a l'image : `spanCm` est l'ecart reel des
 * articulations d'epaule de la personne (mesure tant que sa tete etait suivie). Sert de racine au corps
 * quand la tete sort du champ : le torse reste a sa place au lieu de disparaitre avec elle.
 * @param {number[][]} body points valides (voir sanitizeBody)
 * @param {{ w: number, h: number }} view taille de l'image
 * @param {number} spanCm ecart reel des articulations d'epaule (cm)
 * @param {number} [fovDeg] champ vertical de la camera du rendu
 * @returns {number|null} null si les epaules sont confondues a l'image ou l'ecart inconnu
 */
export function shoulderDepth(body, view, spanCm, fovDeg = 63, lastCm = null) {
  if (!(spanCm > 0) || !(view.w > 0) || !(view.h > 0)) return null;
  const k = Math.tan((fovDeg * Math.PI) / 360);
  const left = body[BODY_JOINT.shoulderL];
  const right = body[BODY_JOINT.shoulderR];
  // Ecart des epaules a la distance 1 (meme projection que `unproject`).
  const apparent = Math.hypot((left[0] - right[0]) * 2 * k * (view.w / view.h), (left[1] - right[1]) * 2 * k);
  if (!(apparent > 1e-3)) return null;
  // De profil, les epaules sont l'une derriere l'autre : seule la part de face de la carrure se voit a l'image. Sans cela
  // une personne tournee de cote etait jugee trois fois plus loin, et son modele rapetissait.
  // Presque de profil, 2 cm d'erreur en profondeur changent la distance de 30 % : la derniere fiable (`lastCm`) prend le relais.
  const facing = Math.max(SHOULDER_FACING_MIN, Math.sqrt(Math.max(0, 1 - (((left[2] - right[2]) * 100) / spanCm) ** 2)));
  const measured = Math.min(SHOULDER_DEPTH_RANGE[1], Math.max(SHOULDER_DEPTH_RANGE[0], (facing * spanCm) / apparent));
  return lastCm > 0 ? lastCm + (measured - lastCm) * smoothstep(...SHOULDER_FACING_TRUST, facing) : measured;
}

// Un ecart d'epaules lu trop petit (de dos, de profil) donne une distance trop grande, jamais l'inverse : le corps
// s'eloigne donc lentement et se rapproche vite. Parts de la distance par seconde, au-dela d'un vrai pas.
const RECEDE_RATE = 0.35;
const APPROACH_RATE = 2;

/** Distance des epaules (cm) bornee a ce qu'une personne peut parcourir en `dt` secondes depuis `lastCm`. */
export function paceDepth(cm, lastCm, dt) {
  if (cm === null || !(lastCm > 0)) return cm;
  return clamp(cm, lastCm * (1 - APPROACH_RATE * dt), lastCm * (1 + RECEDE_RATE * dt));
}

export const DEFAULT_BODY_PARAMS = {
  fov: 63,
  // Tete non suivie : la profondeur est rapportee aux epaules (voir solveBody).
  rootAtShoulders: false,
  // Recul des epaules sur la tete (cm) a garder quand le visage n'est plus suivi : de dos, le modele place le nez au
  // hasard en profondeur et tout le corps reculait de 40 cm. null : mesure.
  shoulderBehind: null,
  depthGain: 0.6,
  maxDepthOffset: 40,
  minVisibility: 0.5,
  // Depassement tolere d'une epaule hors de l'image (fraction de l'image) avant de renoncer au corps.
  shoulderOutside: 0.1,
  // Confiance d'un point = transition douce entre deux visibilites [debut, pleine]. Pas de seuil sec : un point
  // dont la visibilite oscille ferait sauter le membre entre sa position suivie et sa position de repos.
  // Coude : plage basse, car cache par le corps ou la main il garde une position estimee correcte (coude
  // sorti, main cachee : le bras s'ecarte quand meme).
  // Mesure sur une vraie webcam (bras croises sous l'image) : un coude a 0,2-0,3 de visibilite est
  // invente et saute de 4 % de la hauteur d'une image a l'autre ; sa confiance oscillait entre 0,07 et 1
  // et le bras avec. La plage part donc au-dessus.
  elbowVisibility: [0.35, 0.6],
  limbVisibility: [0.25, 0.5],
  hipVisibility: [0.3, 0.6],
  // Hors de l'image, le modele invente la position : la confiance tombe entre ces deux distances au bord
  // (en fraction de l'image). Plage courte, qui part du bord : mesure sur une vraie webcam, un coude
  // juste sous l'image (4 % dehors, visibilite 0,3) etait suivi a 90 % alors que sa position inventee
  // sautait de 6 % de la hauteur d'une image a l'autre, et le bras du modele avec.
  offFrame: [0, 0.06],
  // Confiance plancher d'un point cache mais dans l'image (main derriere la tete, dans le dos...), atteinte a
  // insideMargin du bord (fraction de l'image) ; au bord meme elle est nulle.
  occludedTrust: 0.85,
  insideMargin: 0.08,
  // Ce plancher ne vaut que pour un point que le modele situe vraiment : sous cette visibilite il
  // l'invente. Mesure (bras croises) : des poignets a 0,02-0,05 de visibilite sautaient de 25 a 35 % de
  // l'image, et des qu'ils retombaient dans l'image le plancher leur rendait 85 % de confiance.
  // Meme constat pour les coudes jusqu'a 0,33 de visibilite : le plancher ne commence qu'au-dessus.
  occludedVisibility: [0.35, 0.5],
  // Exception : mains sur la nuque. Le poignet a une visibilite nulle parce que la tete le cache, mais sa position est
  // bonne et stable (mesure sur une vraie webcam, 5 s d'affilee). Reconnu au coude bien vu et monte au-dessus de
  // l'epaule, et au poignet estime contre la tete ; bras croises, les coudes sont en bas. En largeurs d'epaules.
  napeElbowUp: [0, 0.12],
  napeReach: [0.6, 0.9],
  napeElbowVisibility: [0.15, 0.3], // mesure : un coude leve reste immobile et juste jusqu'a 0,35 de visibilite
  // Exception : bras croises. Chaque poignet est cache par l'autre bras, mais juste (mesure : 0,13 a 0,3 de visibilite,
  // immobile 5 s). Reconnu aux DEUX poignets passes de l'autre cote du buste, sous les epaules. Sous cette visibilite, il
  // est invente (voir occludedVisibility).
  crossedVisibility: [0.06, 0.13],
  crossedPast: [0, 0.08],
  // Coude leve au-dessus de l'epaule : le modele ne l'invente jamais la (il range un membre cache le long du corps), donc
  // il est cru meme a peine visible ou sorti par le haut. Mesure : bras tendus en l'air, 0,1 a 0,3. Largeurs d'epaules.
  raisedElbowUp: [0.1, 0.4],
  raisedVisibility: [0.06, 0.16],
  // Avant-bras dont le poignet n'est pas vu, coude bien vu : la direction donnee par le modele est bonne et stable
  // (mesure, 24 gestes assis et debout : elle varie de moins de 1 degre d'une mesure a l'autre), meme si le poignet est
  // hors de l'image. Visibilite du coude, et longueur lue (part de l'avant-bras) sous laquelle elle ne dit rien.
  aimVisibility: [0.35, 0.6],
  aimLength: [0.15, 0.4],
  // Longueur de la main du squelette. Les points index/auriculaire de la pose sont aux articulations des
  // doigts, pas au bout. Main mesuree : distance poignet -> articulations x knuckleReach (la patte couvre
  // alors la vraie main, quelle que soit sa taille a l'ecran), bornee a [handMin, handMax] x la longueur de
  // repos. Main non mesuree : longueur de repos x handReach.
  handReach: 1.45,
  knuckleReach: 1.85,
  handMin: 0.7,
  handMax: 2.6,
  // Main suivie par le modele des mains (21 points) : longueur = poignet -> base du majeur x palmReach
  // (stable que les doigts soient tendus ou replies) ; handDepthGain dose la profondeur relative des points.
  palmReach: 1.35,
  // Mesure sur une vraie webcam : a 1, les doigts pointaient vers la camera sur presque toutes les
  // images (mediane a 45 degres, main a plat comprise), et une patte aux longues griffes tournee vers
  // l'objectif parait enorme. La profondeur relative du modele des mains est surestimee : elle est
  // attenuee, et l'inclinaison de la main vers la camera ou a l'oppose est bornee (handLean : part
  // maximale de la direction des doigts le long de l'axe de vue, 0.45 ~ 27 degres).
  handDepthGain: 0.25,
  handLean: 0.45,
  // Profondeur d'une main suivie, deduite de sa taille a l'ecran : une paume (poignet -> base du majeur)
  // mesure environ palmRatio x l'ecart des articulations d'epaule ; plus elle parait grande, plus elle est
  // pres de la camera. Bien plus fiable que la profondeur du modele du corps. Bornee a
  // [handNear, handFar] x la distance de la tete (une main collee a la camera ferait exploser la perspective).
  // eyeSpan : ecart des coins externes des yeux en fraction de la largeur de l'image (fourni par le suivi du
  // visage, 0 = inconnu) ; palmToEyes : longueur d'une paume rapportee a cet ecart (anatomie, ~1).
  eyeSpan: 0,
  palmToEyes: 1,
  palmRatio: 0.27,
  // Mains seules (ni corps ni visage) : longueur reelle d'une paume (cm) et bornes de profondeur (cm).
  palmCm: 9.5,
  // Bras partiels : visibilite minimale d'une articulation pour etre dessinee (en plus d'etre dans l'image).
  partialVisibility: 0.6,
  handsOnlyDepth: [15, 200],
  handNear: 0.45,
  handFar: 1.5,
  // Ecartement des epaules autour de leur milieu : la pose donne le centre des articulations, nettement a
  // l'interieur de la silhouette ; > 1 les ramene vers le bord du buste (racine visible des bras).
  // Mesure sur une personne de face : bord des epaules ~1,15 x l'ecart des articulations, buste ~1,38 x.
  // Ce sont des rapports anatomiques, independants de la distance a la camera.
  shoulderSpread: 1,
  restShoulder: 40,
  lengths: { torso: 45, neck: 14, upperArm: 28, forearm: 26, hand: 10 }
};

/**
 * Coude d'un bras dont on connait l'epaule et le poignet (cinematique inverse a deux segments) : sur le
 * cercle des positions possibles, celle qui pointe le plus vers `pole`. Bras trop court pour atteindre
 * le poignet : coude sur la ligne epaule-poignet, au prorata des longueurs.
 */
export function bendElbow(shoulder, wrist, upper, lower, pole) {
  const delta = sub(wrist, shoulder);
  const dist = length(delta);
  if (dist < 1e-6) return add(shoulder, mul(pole, upper));
  const dir = mul(delta, 1 / dist);
  if (dist >= upper + lower) return add(shoulder, mul(dir, (dist * upper) / (upper + lower)));
  const along = clamp((upper * upper - lower * lower + dist * dist) / (2 * dist), -upper, upper);
  const height = Math.sqrt(Math.max(0, upper * upper - along * along));
  const side = normalize(sub(pole, mul(dir, dot(pole, dir))), [0, -1, 0]);
  return add(add(shoulder, mul(dir, along)), mul(side, height));
}

/** Longueur de la paume (poignet -> base du majeur) en fraction de la largeur de l'image, profondeur relative comprise. */
function palmSpan(lm, view) {
  const [a, b] = [lm[HAND_JOINT.wrist], lm[HAND_JOINT.middleBase]];
  return Math.hypot(b[0] - a[0], ((b[1] - a[1]) * view.h) / view.w, b[2] - a[2]);
}

/** Largeur de l'image (cm) a 1 cm de la camera. */
const imageWidthAt1 = (view, fov) => 2 * Math.tan((fov * Math.PI) / 360) * (view.w / view.h);

// Chaines de points de chaque doigt (pouce, index, majeur, annulaire, auriculaire), de la base au bout.
// Distance poignet -> bout du doigt / poignet -> base : main ouverte 1,55 a 2,3 ; poing 0,4 a 1.
const FIST_OPEN = 1.45;
const FIST_CLOSED = 1;
const FINGER_CHAINS = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];

/**
 * Repli des doigts d'une main suivie, pour une patte a un pouce et trois doigts : `[pouce, index, majeur,
 * exterieur]` (exterieur = moyenne annulaire/auriculaire). Chaque doigt : `[base, bend]` entre 0 et 1.
 * `bend` = enroulement du doigt (rapport entre la distance base -> bout et la longueur de ses phalanges : 1 quand
 * il est tendu, quelle que soit sa taille a l'ecran) ; `base` = flexion a la jointure avec la paume (doigts
 * tendus mais rabattus). Le pouce n'a pas de `base`. Poing ferme : le bout du doigt est aussi pres du poignet que sa
 * base ; les phalanges, cachees, sont alors mal lues et cette mesure les remplace.
 * @param {number[][]} points 21 points de la main, en 3D dans une meme unite
 * @returns {number[][]}
 */
export function fingerCurls(points) {
  const wrist = points[HAND_JOINT.wrist];
  const palmNormal = normalize(cross(sub(points[HAND_JOINT.indexBase], wrist), sub(points[HAND_JOINT.pinkyBase], wrist)), [0, 0, 1]);
  const curls = FINGER_CHAINS.map(([a, b, c, d], finger) => {
    const chain = length(sub(points[b], points[a])) + length(sub(points[c], points[b])) + length(sub(points[d], points[c]));
    const reach = chain > 1e-6 ? length(sub(points[d], points[a])) / chain : 1;
    if (finger === 0) return [0, clamp((0.97 - reach) / 0.2, 0, 1)];
    // Flexion de la jointure : inclinaison de la premiere phalange hors du plan de la paume (l'ecartement des
    // doigts, dans ce plan, ne compte pas).
    const knuckle = Math.asin(clamp(Math.abs(dot(normalize(sub(points[b], points[a])), palmNormal)), 0, 1));
    const closed = clamp((FIST_OPEN - length(sub(points[d], wrist)) / Math.max(1e-6, length(sub(points[a], wrist)))) / (FIST_OPEN - FIST_CLOSED), 0, 1);
    return [Math.max(closed, clamp((knuckle - 0.2) / 1.0, 0, 1)), Math.max(closed, clamp((0.95 - reach) / 0.5, 0, 1))];
  });
  const [thumb, index, middle, ring, pinky] = curls;
  return [thumb, index, middle, [(ring[0] + pinky[0]) / 2, (ring[1] + pinky[1]) / 2]];
}

// Ecartement naturel de chaque doigt (pouce -> auriculaire, radians, vers le pouce), pris depuis le majeur : il annule l'axe de
// la main, mal lu. Mesure sur les gestes filmes, index et auriculaire : -0,02 et -0,02 doigts serres, 0,10 et -0,26 ecartes.
const SPLAY_REST = [0.5, 0.04, 0, -0.05, -0.13];
const SPLAY_MOST = 0.4;
const SPLAY_GAIN = 1.5; // des doigts courts et epais : le meme angle s'y voit moins
const MIDDLE_LEAN = -0.12; // majeur replie : son inclinaison habituelle

/**
 * Ecartement des doigts dans le plan de la paume, par rapport a leur position naturelle : `[pouce, index, majeur, annulaire,
 * auriculaire]` en radians, > 0 vers le pouce. Un doigt replie n'en a pas : sa direction n'y est plus lisible.
 * @param {number[][]} points 21 points de la main, en 3D dans une meme unite
 * @returns {number[]}
 */
export function fingerSplay(points) {
  const up = normalize(sub(points[HAND_JOINT.middleBase], points[HAND_JOINT.wrist]));
  const across = sub(points[HAND_JOINT.indexBase], points[HAND_JOINT.pinkyBase]);
  const side = normalize(sub(across, mul(up, dot(across, up))), [1, 0, 0]);
  const leans = FINGER_CHAINS.map(([a, b, c, d], finger) => {
    const dir = sub(points[finger === 0 ? d : c], points[finger === 0 ? b : a]);
    const size = Math.max(1e-6, length(dir));
    const [along, aside] = [dot(dir, up), dot(dir, side)];
    const straight = smoothstep(0.6, 0.85, Math.hypot(along, aside) / size) * (finger === 0 ? smoothstep(-0.5, 0, along / size) : smoothstep(0.3, 0.6, along / size));
    return { angle: Math.atan2(aside, along), straight };
  });
  const middle = MIDDLE_LEAN + (leans[2].angle - MIDDLE_LEAN) * leans[2].straight;
  return leans.map(({ angle, straight }, finger) => (finger === 2 ? 0 : clamp((angle - middle - SPLAY_REST[finger]) * SPLAY_GAIN, -SPLAY_MOST, SPLAY_MOST) * straight));
}

// Borne la part d'une direction (unitaire) le long de l'axe de vue (Z) a `maxLean`, en gardant son
// orientation a l'image. Direction droit vers la camera : `fallback` decide de son orientation a l'image.
function limitLean(dir, maxLean, fallback) {
  if (Math.abs(dir[2]) <= maxLean) return dir;
  const flat = Math.hypot(dir[0], dir[1]);
  const [fx, fy] = flat > 1e-6 ? [dir[0] / flat, dir[1] / flat] : [fallback[0], fallback[1]];
  const keep = Math.sqrt(1 - maxLean * maxLean);
  return normalize([fx * keep, fy * keep, Math.sign(dir[2]) * maxLean], fallback);
}

/**
 * Pose 3D d'une main suivie, placee a `depth` cm de la camera : poignet, direction des doigts, longueur de
 * paume (cm), direction du pouce (auriculaire -> index, perpendiculaire aux doigts) et repli des doigts.
 */
function handPose(lm, view, depth, p, fallbackDir, fallbackThumb) {
  // z d'un point de main : fraction de la largeur de l'image ; converti en cm a cette profondeur.
  const span = imageWidthAt1(view, p.fov) * depth;
  const at = (i) => unproject(lm[i][0], lm[i][1], view.w, view.h, Math.max(10, depth + lm[i][2] * span * p.handDepthGain), p.fov);
  const wrist = at(HAND_JOINT.wrist);
  const middle = at(HAND_JOINT.middleBase);
  const fingers = limitLean(normalize(sub(middle, wrist), fallbackDir), p.handLean, fallbackDir);
  const across = sub(at(HAND_JOINT.indexBase), at(HAND_JOINT.pinkyBase));
  const points = lm.map((_, i) => at(i));
  return {
    wrist, fingers, palm: length(sub(middle, wrist)), thumb: normalize(sub(across, mul(fingers, dot(across, fingers))), fallbackThumb),
    curls: fingerCurls(points), splay: fingerSplay(points)
  };
}

/**
 * Mains seules, sans corps ni visage exploitables (personne presque sortie du champ, main tendue devant la
 * camera...) : chaque main suivie donne une patte, placee a une profondeur deduite de sa taille a l'ecran
 * (une paume mesure environ `palmCm`).
 * @param {(number[][]|null)[]} hands mains suivies (voir sanitizeHands)
 * @param {{ w: number, h: number }} view taille de l'image
 * @param {Partial<typeof DEFAULT_BODY_PARAMS>} [options]
 * @returns {({ wrist: number[], tip: number[], thumb: number[], curls: number[][], mirrored: boolean }|null)[]} une entree par
 *   main (gauche, droite) ; `curls` : repli des doigts (voir fingerCurls), `splay` : leur ecartement (voir fingerSplay)
 */
export function solveHands(hands, view, options = {}) {
  const p = { ...DEFAULT_BODY_PARAMS, ...options };
  return [0, 1].map((side) => {
    const lm = hands?.[side];
    if (!lm) return null;
    const palm = palmSpan(lm, view);
    if (palm < 1e-4) return null;
    const depth = clamp(p.palmCm / (palm * imageWidthAt1(view, p.fov)), p.handsOnlyDepth[0], p.handsOnlyDepth[1]);
    const pose = handPose(lm, view, depth, p, [0, 1, 0], [1, 0, 0]);
    return { wrist: pose.wrist, tip: add(pose.wrist, mul(pose.fingers, pose.palm * p.palmReach)), thumb: pose.thumb, curls: pose.curls, splay: pose.splay, mirrored: side === 0 };
  });
}

/**
 * Bras partiels, sans torse : quand le corps entier n'est pas exploitable (personne presque sortie du champ,
 * tete hors cadre...), on garde ce qui est REELLEMENT vu. Par cote : la main (suivie point par point, sinon
 * le poignet du modele du corps), puis l'avant-bras si le coude est vu, puis le haut du bras si l'epaule
 * l'est aussi. "Vu" = bien visible ET dans l'image : hors de l'image le modele invente, rien n'en est tire.
 * @param {number[][]|null} body points du corps (voir sanitizeBody), ou null
 * @param {(number[][]|null)[]|null} hands mains suivies (voir sanitizeHands), ou null
 * @param {{ w: number, h: number }} view taille de l'image
 * @param {Partial<typeof DEFAULT_BODY_PARAMS> & { defaultDepth?: number }} [options] defaultDepth : profondeur
 *   (cm) d'un bras sans main suivie (celle de la tete si elle est connue)
 * @returns {({ shoulder: number[]|null, elbow: number[]|null, wrist: number[], tip: number[], thumb: number[]|null,
 *   mirrored: boolean, outward: number[] }|null)[]} une entree par cote (gauche, droite de la personne)
 */
export function solveArms(body, hands, view, options = {}) {
  const p = { ...DEFAULT_BODY_PARAMS, defaultDepth: 60, ...options, lengths: { ...DEFAULT_BODY_PARAMS.lengths, ...options.lengths } };
  const J = BODY_JOINT;
  const seen = (i) => Boolean(body) && body[i][3] >= p.partialVisibility && Math.min(body[i][0], 1 - body[i][0], body[i][1], 1 - body[i][1]) > 0;
  const tracked = solveHands(hands, view, p);
  return [[J.shoulderL, J.elbowL, J.wristL], [J.shoulderR, J.elbowR, J.wristR]].map(([shoulderIndex, elbowIndex, wristIndex], side) => {
    const hand = tracked[side];
    if (!hand && !seen(wristIndex)) return null;
    // Dans l'image non retournee, le bras gauche de la personne est a droite : son exterieur est vers +X.
    const outward = [side === 0 ? 1 : -1, 0, 0];
    const depth = hand ? -hand.wrist[2] : p.defaultDepth;
    // Les autres articulations : meme pixel que la pose, profondeur relative au poignet (modele du corps).
    const at = (i) => {
      const offset = body ? clamp((body[i][2] - body[wristIndex][2]) * 100 * p.depthGain, -p.maxDepthOffset, p.maxDepthOffset) : 0;
      return unproject(body[i][0], body[i][1], view.w, view.h, Math.max(10, depth + offset), p.fov);
    };
    const wrist = hand ? hand.wrist : at(wristIndex);
    const elbowSeen = seen(elbowIndex);
    // Sans main suivie, la patte prolonge l'avant-bras : il faut donc le coude.
    if (!hand && !elbowSeen) return null;
    // Main suivie mais coude non vu (corps absent ou fantome) : l'avant-bras est suppose dans l'axe de la
    // main, a l'oppose des doigts. Juste tant que le poignet n'est pas plie ; mieux qu'une patte flottante.
    const elbow = elbowSeen ? at(elbowIndex) : add(hand.wrist, mul(normalize(sub(hand.wrist, hand.tip)), p.lengths.forearm));
    const shoulder = elbowSeen && seen(shoulderIndex) ? at(shoulderIndex) : null;
    const tip = hand ? hand.tip : add(wrist, mul(normalize(sub(wrist, elbow)), p.lengths.hand * p.handReach));
    return { shoulder, elbow, wrist, tip, thumb: hand ? hand.thumb : null, curls: hand ? hand.curls : null, splay: hand ? hand.splay : null, mirrored: side === 0, outward };
  });
}

/**
 * Squelette (cm, repere camera) deduit des points de corps et de la profondeur de la tete.
 * Les membres hors champ ou peu visibles retombent sur une pose de repos le long du corps.
 *
 * @param {number[][]} body points valides (voir sanitizeBody)
 * @param {{ w: number, h: number }} view taille de l'image
 * @param {number} headDepth distance de la tete a la camera (cm), tiree de la pose du visage
 * @param {Partial<typeof DEFAULT_BODY_PARAMS>} [options]
 * @param {(number[][]|null)[]|null} [hands] mains suivies (voir sanitizeHands) : position, taille et rotation reelles de chaque main
 * @returns {{ scale: number, shoulderWidth: number, shoulderMid: number[], hipMid: number[], hipsKnown: boolean,
 *   arms: { outward: number[], shoulder: number[], elbow: number[], wrist: number[], tip: number[], hasElbow: boolean, hasWrist: boolean }[] }|null}
 *   null si les epaules ne sont pas visibles (pas de corps a dessiner)
 */
export function solveBody(body, view, headDepth, options = {}, hands = null) {
  const p = { ...DEFAULT_BODY_PARAMS, ...options, lengths: { ...DEFAULT_BODY_PARAMS.lengths, ...options.lengths } };
  const J = BODY_JOINT;
  const vis = (i) => body[i][3];
  if (vis(J.shoulderL) < p.minVisibility || vis(J.shoulderR) < p.minVisibility) return null;
  // Une epaule nettement sortie de l'image est inventee par le modele (personne qui quitte le champ) : il
  // garde une bonne "visibilite" mais le squelette se deforme. Pas de corps plutot qu'un corps faux.
  for (const i of [J.shoulderL, J.shoulderR]) {
    const [x, y] = body[i];
    if (Math.max(-x, x - 1, -y, y - 1) > p.shoulderOutside) return null;
  }

  // Profondeur relative a la tete : moyenne nez/oreilles comme reference (monde en m -> cm). Tete non
  // suivie (`rootAtShoulders`) : nez et oreilles sont inventes par le modele, la reference devient le
  // milieu des epaules et `headDepth` est alors LEUR distance a la camera (voir shoulderDepth).
  const ref = p.rootAtShoulders
    ? (body[J.shoulderL][2] + body[J.shoulderR][2]) / 2
    : p.shoulderBehind !== null && p.depthGain > 0
      ? (body[J.shoulderL][2] + body[J.shoulderR][2]) / 2 - p.shoulderBehind / (100 * p.depthGain)
      : (body[J.nose][2] + body[J.earL][2] + body[J.earR][2]) / 3;
  const point = (i) => {
    const offset = clamp((body[i][2] - ref) * 100 * p.depthGain, -p.maxDepthOffset, p.maxDepthOffset);
    return unproject(body[i][0], body[i][1], view.w, view.h, Math.max(10, headDepth + offset), p.fov);
  };

  const jointL = point(J.shoulderL);
  const jointR = point(J.shoulderR);
  const shoulderMid = mid(jointL, jointR);
  // Carrure en 3D : la profondeur est attenuee pour la pose (depthGain), pas pour la mesure, sinon elle retrecit de profil.
  const across = sub(jointL, jointR);
  const deep = clamp((body[J.shoulderL][2] - body[J.shoulderR][2]) * 100, -p.maxDepthOffset, p.maxDepthOffset);
  const jointWidth = Math.max(1, Math.hypot(across[0], across[1], Math.max(Math.abs(across[2]), Math.abs(deep))));
  const shL = add(shoulderMid, mul(sub(jointL, shoulderMid), p.shoulderSpread));
  const shR = add(shoulderMid, mul(sub(jointR, shoulderMid), p.shoulderSpread));
  const shoulderWidth = Math.max(1, jointWidth * p.shoulderSpread);
  const scale = clamp(shoulderWidth / p.restShoulder, 0.25, 5);
  const down = [0, -1, 0];

  // Confiance (0..1) d'un point : visibilite, reduite quand il sort de l'image.
  const confidence = (i, [lo, hi]) => {
    const [x, y] = body[i];
    const outside = Math.max(0, -x, x - 1, -y, y - 1);
    // Marge au bord quand le point est dans l'image (> 0) : un point cache par le corps ou la tete a une
    // visibilite quasi nulle, mais sa position estimee reste bonne tant qu'il est dans l'image.
    const inside = Math.min(x, 1 - x, y, 1 - y);
    const occluded = p.occludedTrust * smoothstep(0, p.insideMargin, inside) * smoothstep(p.occludedVisibility[0], p.occludedVisibility[1], vis(i));
    return Math.max(smoothstep(lo, hi, vis(i)), occluded) * (1 - smoothstep(p.offFrame[0], p.offFrame[1], outside));
  };

  // Poignet cache par la tete (0..1) : voir napeElbowUp.
  const flatGap = (a, b) => Math.hypot(((a[0] - b[0]) * view.w) / view.h, a[1] - b[1]);
  const flatWidth = Math.max(1e-3, flatGap(body[J.shoulderL], body[J.shoulderR]));
  const crossing = [[J.wristL, J.elbowL, -1], [J.wristR, J.elbowR, 1]].map(([wrist, elbow, towards]) => {
    const middle = (body[J.shoulderL][0] + body[J.shoulderR][0]) / 2;
    const facing = Math.sign(body[J.shoulderL][0] - body[J.shoulderR][0]) || 1;
    const past = ((body[wrist][0] - middle) * towards * facing * view.w) / view.h / flatWidth;
    const below = (body[wrist][1] - (body[J.shoulderL][1] + body[J.shoulderR][1]) / 2) / flatWidth;
    const inside = Math.min(body[wrist][0], 1 - body[wrist][0], 1 - body[wrist][1]);
    return smoothstep(...p.crossedPast, past) * smoothstep(0, 0.15, below) * smoothstep(0, p.insideMargin, inside)
      * smoothstep(...p.crossedVisibility, Math.min(vis(wrist), vis(elbow)));
  });
  const crossedTrust = Math.min(...crossing);
  const behindNape = (side, elbowIndex, wristIndex) => {
    const raised = (body[side === 0 ? J.shoulderL : J.shoulderR][1] - body[elbowIndex][1]) / flatWidth;
    const away = flatGap(body[wristIndex], body[J.nose]) / flatWidth;
    return smoothstep(...p.napeElbowVisibility, vis(elbowIndex)) * smoothstep(...p.napeElbowUp, raised) * (1 - smoothstep(...p.napeReach, away));
  };

  // Coude leve (0..1), meme sorti par le haut : voir raisedElbowUp.
  const raisedElbow = (side, elbowIndex) => {
    const [x, y] = body[elbowIndex];
    const raised = (body[side === 0 ? J.shoulderL : J.shoulderR][1] - y) / flatWidth;
    return smoothstep(...p.raisedVisibility, vis(elbowIndex)) * smoothstep(...p.raisedElbowUp, raised) * (1 - smoothstep(...p.offFrame, Math.max(0, -x, x - 1)));
  };

  // Hanches : melange progressif entre la position mesuree et une position estimee sous les epaules.
  const hipRest = add(shoulderMid, mul(down, p.lengths.torso * scale));
  let hipWeight = Math.min(confidence(J.hipL, p.hipVisibility), confidence(J.hipR, p.hipVisibility));
  let hipMid = hipRest;
  if (hipWeight > 0) {
    const measured = mid(point(J.hipL), point(J.hipR));
    // Des hanches au-dessus des epaules ou presque : detection aberrante.
    if (shoulderMid[1] - measured[1] < 0.5 * shoulderWidth) hipWeight = 0;
    else hipMid = mix(hipRest, measured, hipWeight);
  }
  const hipsKnown = hipWeight > 0.5;

  const arms = [[J.shoulderL, J.elbowL, J.wristL, J.pinkyL, J.indexL, shL], [J.shoulderR, J.elbowR, J.wristR, J.pinkyR, J.indexR, shR]].map(
    ([, elbowIndex, wristIndex, pinkyIndex, indexIndex, shoulder], side) => {
      const outward = [Math.sign(shoulder[0] - shoulderMid[0]) || 1, 0, 0];
      const upper = p.lengths.upperArm * scale;
      const lower = p.lengths.forearm * scale;
      const handBase = p.lengths.hand * scale;
      // Chaque articulation glisse entre une position deduite et sa position mesuree, selon la confiance.
      // Le poignet est juge seul : main levee dans l'image avec le coude hors champ, c'est le cas courant
      // devant une webcam. Le coude manquant est alors deduit de l'epaule et du poignet (bras plie vers
      // le bas et l'exterieur) ; sans poignet non plus, le bras pend le long du corps.
      const hiddenTrust = Math.max(behindNape(side, elbowIndex, wristIndex), crossedTrust);
      const elbowWeight = Math.max(confidence(elbowIndex, p.elbowVisibility), hiddenTrust, raisedElbow(side, elbowIndex));
      const wristWeight = Math.max(confidence(wristIndex, p.limbVisibility), hiddenTrust);
      const handWeight = wristWeight * Math.min(confidence(pinkyIndex, p.limbVisibility), confidence(indexIndex, p.limbVisibility));
      const hanging = add(shoulder, mul(down, upper));
      const wristMeasured = wristWeight > 0 ? point(wristIndex) : null;
      const deduced = wristMeasured
        ? mix(hanging, bendElbow(shoulder, wristMeasured, upper, lower, normalize(add(down, mul(outward, 0.6)))), wristWeight)
        : hanging;
      let elbow = elbowWeight > 0 ? mix(deduced, point(elbowIndex), elbowWeight) : deduced;
      // Avant-bras invente (poignet hors de l'image) : dans l'axe du bras, mais jamais pointe vers la camera, ou la perspective
      // en ferait une patte geante devant le ventre.
      const upperDir = normalize(sub(elbow, shoulder));
      const along = normalize([upperDir[0], upperDir[1], Math.min(0, upperDir[2])], down);
      const aimed = sub(point(wristIndex), point(elbowIndex));
      const aimTrust = Math.max(smoothstep(...p.aimVisibility, vis(elbowIndex)) * confidence(elbowIndex, p.elbowVisibility), raisedElbow(side, elbowIndex))
        * smoothstep(...p.aimLength, Math.hypot(aimed[0], aimed[1]) / lower);
      const forearmDir = normalize(mix(along, normalize([aimed[0], aimed[1], Math.min(0, aimed[2])], along), aimTrust), along);
      let wrist = wristMeasured ? mix(add(elbow, mul(forearmDir, lower)), wristMeasured, wristWeight) : add(elbow, mul(forearmDir, lower));
      // Direction de la main : poignet -> milieu index/auriculaire, sinon dans le prolongement de l'avant-bras.
      const alongForearm = normalize(sub(wrist, elbow), forearmDir);
      let handDir = alongForearm;
      let hand = handBase * p.handReach;
      if (handWeight > 0) {
        handDir = normalize(mix(alongForearm, normalize(sub(mid(point(pinkyIndex), point(indexIndex)), wristMeasured), alongForearm), handWeight), alongForearm);
        // Taille mesuree dans le plan du poignet (la profondeur de chaque point est trop bruitee pour une longueur).
        const depth = -wristMeasured[2];
        const flat = (i) => unproject(body[i][0], body[i][1], view.w, view.h, depth, p.fov);
        const knuckles = length(sub(mid(flat(pinkyIndex), flat(indexIndex)), wristMeasured));
        const measured = clamp(knuckles * p.knuckleReach, handBase * p.handMin, handBase * p.handMax);
        hand += (measured - hand) * handWeight;
      }
      // Main suivie point par point : poignet, direction, taille et rotation viennent de la vraie main.
      // `thumb` = direction du cote du pouce (auriculaire -> index), perpendiculaire aux doigts : avec la
      // direction des doigts, elle fixe la rotation de la main (paume ou dos vers la camera).
      let thumb = null;
      let curls = null;
      let splay = null;
      let handAhead = null;
      let handAheadSize = null;
      let handAheadPose = null;
      const lm = hands?.[side];
      if (lm) {
        const wide = imageWidthAt1(view, p.fov);
        const palm = palmSpan(lm, view);
        let depth = wristMeasured ? -wristMeasured[2] : headDepth;
        if (palm > 1e-4) {
          // Reference preferee : l'ecart des yeux, mesure au meme endroit que la profondeur de la tete (meme
          // image, meme echelle). A defaut, la carrure (moins fiable : epaules en retrait, buste qui tourne).
          const estimate = p.eyeSpan > 0 ? (headDepth * p.eyeSpan * p.palmToEyes) / palm : (p.palmRatio * jointWidth) / (palm * wide);
          // Une main vue par la tranche, inclinee ou collee au visage parait plus petite, donc plus loin
          // qu'elle n'est. Second indice : la profondeur du poignet selon le modele du corps. On garde le
          // plus proche des deux : la main n'est jugee derriere la tete que si les deux le disent.
          handAheadSize = headDepth - estimate;
          handAheadPose = (ref - body[wristIndex][2]) * 100;
          depth = Math.max(10, clamp(headDepth - Math.max(handAheadSize, handAheadPose), headDepth * p.handNear, headDepth * p.handFar));
        }
        handAhead = headDepth - depth;
        const tracked = handPose(lm, view, depth, p, handDir, outward);
        thumb = tracked.thumb;
        curls = tracked.curls;
        splay = tracked.splay;
        wrist = tracked.wrist;
        // Coude cache ou douteux : deduit de la vraie main, meme si le poignet du corps est invisible.
        if (elbowWeight < 1) {
          const reached = bendElbow(shoulder, wrist, upper, lower, normalize(add(down, mul(outward, 0.6))));
          elbow = elbowWeight > 0 ? mix(reached, point(elbowIndex), elbowWeight) : reached;
        }
        handDir = tracked.fingers;
        hand = clamp(tracked.palm * p.palmReach, handBase * p.handMin, handBase * p.handMax);
      }
      return {
        // Part du bras que rien ne montre (0 vu, 1 entierement deduit).
        hidden: lm ? 0 : 1 - Math.max(elbowWeight, wristWeight),
        outward, shoulder, elbow, wrist, tip: add(wrist, mul(handDir, hand)), hasElbow: elbowWeight > 0.5, hasWrist: wristWeight > 0.5 || Boolean(lm),
        // `mirrored` : main gauche de la personne (le maillage, modele sur une main droite, est retourne).
        thumb, mirrored: side === 0,
        // Repli des doigts de la main suivie (voir fingerCurls) ; null sans main suivie.
        curls,
        // Ecartement des doigts (voir fingerSplay) ; null sans main suivie.
        splay,
        // Avance de la main suivie sur le plan du visage (cm, > 0 = devant la tete, < 0 = derriere) ; null sans main suivie.
        handAhead,
        // Les deux indices dont `handAhead` est tire (diagnostic) : taille de la main, modele du corps.
        handAheadSize, handAheadPose
      };
    }
  );
  // Hauteur des oreilles au-dessus des epaules, en largeurs d'epaules (voir shoulder-shrug.js) ; tete non suivie : inconnue.
  const neck = p.rootAtShoulders ? null : ((body[J.shoulderL][1] + body[J.shoulderR][1] - body[J.earL][1] - body[J.earR][1]) / 2) / flatWidth;
  // Hauteur des epaules a l'image, meme unite : un haussement la fait monter, une tete qui descend non.
  const height = neck === null ? null : -(body[J.shoulderL][1] + body[J.shoulderR][1]) / 2 / flatWidth;
  return { scale, shoulderWidth, shoulderMid, hipMid, hipsKnown, neck, height, flatWidth, arms };
}

/**
 * Lisse un squelette vers le suivant (moyenne exponentielle, `k` entre 0 et 1). Sans squelette
 * precedent, ou si les membres changent de mode (visible / hors champ), il est repris tel quel.
 */
const SCALE_SLOWDOWN = 0.15;
// Une carrure est toujours mesuree trop petite (de profil, de dos, bras en l'air), presque jamais trop grande : elle
// grandit vite et retrecit bien plus lentement.
const SCALE_SHRINK = 0.03;
// Glissade d'un bras qui change de source (main perdue ou retrouvee, attribution corrigee) : duree (s),
// constante de temps au depart (s), et ecart du poignet (cm, a l'echelle 1) qui la declenche.
const GLIDE_SECONDS = 0.45;
const GLIDE_TAU = 0.13;
const GLIDE_JUMP = 15;
// Main vue par la tranche : le modele des mains hesite entre paume et dos, et le cote du pouce s'inverse d'une
// mesure a l'autre sur une main immobile. Un retournement n'est accepte que s'il dure (s).
const FLIP_SECONDS = 0.35;
function settleThumb(old, arm, dt) {
  const against = arm.thumb && old.thumb && dot(arm.thumb, old.thumb) < -0.2 ? (old.flip ?? 0) + dt : 0;
  return dt > 0 && against > 0 && against < FLIP_SECONDS ? { thumb: old.thumb, flip: against } : { thumb: arm.thumb, flip: 0 };
}
/** `dt` (s) : duree de l'image ; 0 desactive la glissade des bras. */
export function blendSkeleton(prev, next, k, dt = 0) {
  if (!prev || !next) return next;
  const mixAll = (a, b) => mix(a, b, k);
  const steady = (a, b) => a + (b - a) * k * SCALE_SLOWDOWN * (b < a ? SCALE_SHRINK : 1);
  return {
    ...next,
    // La carrure d'une personne ne change pas d'une image a l'autre : echelle lissee bien plus fort (sinon le corps "respire").
    scale: steady(prev.scale, next.scale),
    shoulderWidth: steady(prev.shoulderWidth, next.shoulderWidth),
    shoulderMid: mixAll(prev.shoulderMid, next.shoulderMid),
    hipMid: mixAll(prev.hipMid, next.hipMid),
    arms: next.arms.map((arm, i) => {
      const old = prev.arms[i];
      const switched = Boolean(arm.thumb) !== Boolean(old.thumb) || length(sub(arm.wrist, old.wrist)) > GLIDE_JUMP * next.scale;
      let glide = Math.max(0, (old.glide ?? 0) - dt / GLIDE_SECONDS);
      if (dt > 0 && switched && glide === 0) glide = 1;
      const kArm = glide > 0 ? Math.min(k, 1 - Math.exp(-dt / (GLIDE_TAU * glide))) : k;
      const blend = (a, b) => mix(a, b, kArm);
      const { thumb, flip } = settleThumb(old, arm, dt);
      return {
        ...arm,
        glide,
        flip,
        shoulder: mixAll(old.shoulder, arm.shoulder),
        elbow: blend(old.elbow, arm.elbow),
        wrist: blend(old.wrist, arm.wrist),
        tip: blend(old.tip, arm.tip),
        thumb: thumb && old.thumb ? normalize(blend(old.thumb, thumb), thumb) : thumb
      };
    })
  };
}

/**
 * Repere d'un segment : origine en `from`, +Y vers `to`, +X aussi proche que possible de `hint`
 * (la direction "exterieure" du segment), +Z = X x Y.
 * @returns {{ position: number[], x: number[], y: number[], z: number[], length: number }}
 */
export function segmentFrame(from, to, hint, fallbackHint = [0, 0, 1]) {
  const delta = sub(to, from);
  const y = normalize(delta);
  const project = (v) => sub(v, mul(y, dot(v, y)));
  let x = project(hint);
  // Segment presque colineaire a l'indice : on se rabat sur une autre direction.
  if (length(x) < 0.25) x = project(fallbackHint);
  x = normalize(x, [1, 0, 0]);
  return { position: [...from], x, y, z: cross(x, y), length: length(delta) };
}

/**
 * Repere d'un segment de bras, sans retournement : la pose de repos (bras le long du corps, +Y vers le bas,
 * +X vers `outward`) est amenee sur la direction du segment par la plus petite rotation possible. Le bras
 * ne tourne donc pas sur lui-meme quand il passe a l'horizontale (un indice fixe y devient colineaire au
 * segment et ferait basculer le repere d'un quart de tour). Bras pointe droit vers le haut : demi-tour
 * dans le plan de l'image (bras leve par le cote).
 * @returns {{ position: number[], x: number[], y: number[], z: number[], length: number }}
 */
export function limbFrame(from, to, outward) {
  const down = [0, -1, 0];
  const dir = normalize(sub(to, from));
  const axis = cross(down, dir);
  const sin = length(axis);
  const cos = dot(down, dir);
  let x;
  if (sin < 1e-4) {
    x = cos > 0 ? [...outward] : mul(outward, -1);
  } else {
    const k = mul(axis, 1 / sin);
    // Rotation de Rodrigues de `outward` autour de k.
    x = add(add(mul(outward, cos), mul(cross(k, outward), sin)), mul(k, dot(k, outward) * (1 - cos)));
  }
  return segmentFrame(from, to, x, x);
}

/**
 * Sort un point du volume du torse, vers la camera : le torse d'un skin est plus bombe qu'un vrai buste,
 * un bras passe devant la poitrine s'y retrouverait enfoui. Le torse est approche par un ellipsoide
 * (demi-largeur, avancee du ventre, haut et bas le long de son axe) ; le point est avance le long de son
 * rayon de vue (la camera est a l'origine), donc il reste sur le meme pixel. Un point franchement derriere
 * le torse (main dans le dos) n'est pas touche.
 * @param {number[]} point position (cm, repere camera)
 * @param {{ position: number[], x: number[], y: number[], z: number[] }} torso repere du torse (voir torsoFrame)
 * @param {{ halfWidth: number, front: number, top: number, bottom: number }} shape dimensions du torse (cm)
 *   `power` (2 par defaut) : 2 = ellipsoide, plus = buste plus carre, epais jusqu'a ses bords
 * @param {number} radius rayon du membre (cm) : marge gardee devant la surface
 * @returns {number[]} le point, eventuellement avance
 */
export function clearTorso(point, torso, shape, radius) {
  const local = sub(point, torso.position);
  const u = dot(local, torso.x);
  const v = dot(local, torso.y);
  const w = dot(local, torso.z);
  const centerV = (shape.top + shape.bottom) / 2;
  const nu = u / (shape.halfWidth + radius);
  const nv = (v - centerV) / ((shape.bottom - shape.top) / 2 + radius);
  const power = shape.power ?? 2;
  const inside = 1 - Math.abs(nu) ** power - Math.abs(nv) ** power;
  if (inside <= 0) return point;
  const surface = (shape.front + radius) * Math.sqrt(inside);
  if (w >= surface || w < -surface * 0.5) return point;
  // Avance le long du rayon de vue ; borne pour ne jamais atteindre la camera.
  const toCamera = normalize(mul(point, -1), [0, 0, 1]);
  const gain = Math.max(0.3, dot(toCamera, torso.z));
  const step = Math.min((surface - w) / gain, length(point) * 0.6);
  return add(point, mul(toCamera, step));
}

// Rapprochement maximal d'une main vers la camera, et largeur (en rayons) sur laquelle il s'installe.
const LIMB_MIN_FACTOR = 0.55;
const LIMB_FADE = [1.5, 1];
const LIMB_SAMPLES = 12;

/**
 * Sort une main du volume d'un bras (segment `from` -> `to`), vers la camera : bras croises, la main posee
 * sur l'autre bras s'y retrouverait enfouie. N'a de sens que pour une main que la camera voit : elle est
 * alors forcement devant ce qu'elle recouvre. Rend le facteur a appliquer a la main entiere (ses points
 * restent sur leur pixel), 1 si elle ne recouvre pas le bras. Il s'installe progressivement a l'approche
 * du bras, sans saut.
 * @param {number[][]} points points de la main (cm, repere camera)
 * @param {number[]} from debut du segment (cm)
 * @param {number[]} to fin du segment (cm)
 * @param {number} radius rayon du bras plus demi-epaisseur de la main (cm)
 * @returns {number} facteur, entre LIMB_MIN_FACTOR et 1
 */
export function limbClearance(points, from, to, radius) {
  let factor = 1;
  for (const point of points) {
    const depth = length(point);
    if (depth < 1e-6) continue;
    const ray = mul(point, 1 / depth);
    for (let s = 0; s <= LIMB_SAMPLES; s++) {
      const center = mix(from, to, s / LIMB_SAMPLES);
      const along = dot(center, ray);
      const gap = length(sub(center, mul(ray, along)));
      const weight = smoothstep(-LIMB_FADE[0], -LIMB_FADE[1], -gap / radius);
      if (weight === 0) continue;
      const front = along - Math.sqrt(Math.max(0, radius * radius - gap * gap));
      if (front < depth) factor = Math.min(factor, 1 - (1 - front / depth) * weight);
    }
  }
  return Math.max(LIMB_MIN_FACTOR, factor);
}

/**
 * Repere d'une main suivie (voir `thumb` dans solveBody) : +Y vers les doigts, +X vers le pouce, +Z sortant
 * de la paume. Le maillage est modele sur une main droite ; pour une main gauche le repere est construit
 * avec le pouce a l'oppose et `mirror` vaut -1 (echelle X a appliquer au maillage), ce qui remet le pouce
 * du bon cote sans retourner la paume.
 * @param {{ thumb: number[], mirrored: boolean, wrist: number[], tip: number[] }} arm bras avec main suivie
 * @param {number} [palmSide] 1 si la paume du maillage est du cote +Z, -1 si elle est du cote -Z (manifeste : `hand.palmSide`)
 * @returns {{ position: number[], x: number[], y: number[], z: number[], length: number, mirror: number }}
 */
export function handFrame(arm, palmSide = 1) {
  const mirror = (arm.mirrored ? -1 : 1) * palmSide;
  const hint = mul(arm.thumb, mirror);
  return { ...segmentFrame(arm.wrist, arm.tip, hint, hint), mirror };
}

/**
 * Repere du torse : de la mi-epaules vers la mi-hanches ; +X vers la gauche de l'image (donc le
 * ventre, +Z, regarde la camera quand la personne est debout et de face).
 */
export function torsoFrame(skeleton) {
  const [left, right] = [skeleton.arms[0].shoulder, skeleton.arms[1].shoulder];
  const toImageLeft = sub(left[0] <= right[0] ? left : right, left[0] <= right[0] ? right : left);
  return segmentFrame(skeleton.shoulderMid, skeleton.hipMid, toImageLeft);
}
