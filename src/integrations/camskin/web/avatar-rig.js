// Avatar complet (un seul modele avec son squelette) : passage des gestes de la personne aux proportions du
// modele. Module pur (teste sous Node) ; la pose des os est dans avatar3d.js.
// Copier les angles ne suffit pas : avec d'autres longueurs de bras, une main posee sur le visage arriverait a
// cote. Copier les positions non plus : la tete et les epaules du modele ne sont pas aux memes endroits. La
// main vise donc un endroit DU MODELE quand elle touche la tete ; sinon, vue par la camera, elle vise sa propre place A
// L'IMAGE. Rapportee a l'epaule du modele, plus basse que celle de la personne (grosse tete, long cou), elle arrivait 8 a
// 13 cm trop bas. Main non vue ou bras tendu : l'endroit equivalent de son buste, ou par rapport a son epaule.

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const smooth = (lo, hi, v) => {
  const t = clamp((v - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
};
const sub = (a, b) => a.map((c, i) => c - b[i]);
const length = (a) => Math.hypot(...a);

// Distance au centre de la tete (en rayons de tete) ou la main vise la tete du modele, et ou elle ne la vise plus.
const HEAD_NEAR = 1.3;
const HEAD_FAR = 2.2;
// Meme chose pour le buste : distance a son centre, en largeurs d'epaules. Centre a ce niveau sous les epaules.
const TORSO_NEAR = 0.45;
const TORSO_FAR = 0.8;
const TORSO_CENTER = 0.45;
// Part de la distance du repere sous laquelle une main proche de la camera n'est plus rapprochee (perspective extreme).
const SIGHT_MIN = 0.3;

/**
 * Point du modele equivalent a `point` par rapport a un repere (`from` chez la personne, `to` sur le modele), a l'echelle
 * `scale` (par axe). L'ecart est celui vu A L'IMAGE : une main tendue vers la camera est vue plus loin du visage qu'elle ne
 * l'est, et le bras du modele, plus court, ne l'avance pas autant ; ses mains se posaient devant sa bouche.
 */
function transpose(point, from, to, scale) {
  const z = to[2] + (point[2] - from[2]) * scale[2];
  const seen = from[2] / Math.min(point[2], from[2] * SIGHT_MIN);
  const back = Math.max(z / to[2], SIGHT_MIN);
  return [0, 1].map((i) => (to[i] + (point[i] * seen - from[i]) * scale[i]) * back).concat(z);
}

/**
 * Poignet du modele pour un poignet de la personne (tout en cm, repere camera).
 * @param {number[]} wrist poignet de la personne
 * @param {{ shoulder: number[], arm: number, head: number[], headRadius: number, middle: number[], width: number }} user epaule du meme bras, longueur
 *   du bras (epaule -> poignet), centre et rayon de la tete, milieu et largeur des epaules
 * @param {{ shoulder: number[], arm: number, head: number[], headRadius: number, middle: number[], width: number }} model les memes mesures sur le modele
 *   `user.seen` (0..1, 0 par defaut) : part de la place a l'image dans la cible, main ailleurs que sur la tete
 * @returns {number[]}
 */
export function wristTarget(wrist, user, model) {
  const relative = transpose(wrist, user.shoulder, model.shoulder, Array(3).fill(model.arm / user.arm));
  const { seen = 0 } = user;
  const chest = sub(wrist, user.middle);
  const inside = 1 - smooth(TORSO_NEAR, TORSO_FAR, Math.hypot(chest[0], chest[1] + TORSO_CENTER * user.width) / user.width);
  const onChest = transpose(wrist, user.middle, model.middle, Array(3).fill(model.width / user.width));
  const equivalent = relative.map((c, i) => c + (onChest[i] - c) * inside);
  const zoom = relative[2] / Math.min(wrist[2], user.shoulder[2] * SIGHT_MIN);
  const inPlace = [wrist[0] * zoom, wrist[1] * zoom, relative[2]];
  const onBody = equivalent.map((c, i) => c + (inPlace[i] - c) * seen);
  const offset = sub(wrist, user.head);
  const near = 1 - smooth(HEAD_NEAR, HEAD_FAR, length(offset) / user.headRadius);
  if (near === 0) return onBody;
  // Une tete plus large que haute (grenouille) : la hauteur a sa propre echelle, sinon la main vise au-dessus des yeux.
  const fromHead = transpose(wrist, user.head, model.head, [model.headRadius, model.headHeight ?? model.headRadius, model.headRadius].map((r) => r / user.headRadius));
  return onBody.map((c, i) => c + (fromHead[i] - c) * near);
}

/** 1 si la main touche la tete ou le buste (ou en est tout pres), 0 si le bras est ecarte. */
function contact(point, user) {
  const chest = sub(point, user.middle);
  const inside = (1 - (user.seen ?? 0)) * (1 - smooth(TORSO_NEAR, TORSO_FAR, Math.hypot(chest[0], chest[1] + TORSO_CENTER * user.width) / user.width));
  return Math.max(inside, 1 - smooth(HEAD_NEAR, HEAD_FAR, length(sub(point, user.head)) / user.headRadius));
}

/**
 * Meme chose pour une main vue par la camera : c'est le milieu de la main qui vise l'endroit equivalent, pas le
 * poignet. Une main de modele plus longue que celle de la personne depasserait sinon sa cible (doigts croises devant
 * le visage, main a cote de la tete). Bras ecarte, rien n'est vise : le poignet suit le geste, sinon une grande main
 * ramenerait le bras vers le corps.
 * @param {number[]} wrist poignet de la personne
 * @param {number[]} tip bout de la main de la personne
 * @param {number} handLength longueur de la main du modele (cm)
 */
// Main sur le cote de la tete (oreille, casque) : ecart a son centre, en rayons, ou elle s'ecarte, et de combien. La patte
// est bien plus epaisse qu'une main : posee au meme endroit, elle couvrait les yeux.
// Juge au bout des doigts : mesure sur video, a 0,22 largeur d'epaules au moins du centre sur les oreilles, 0,15 au plus
// pour boire ou former un coeur.
const EAR = [0.75, 0.95];
const EAR_ASIDE = 0.45;

/** Milieu de la main, ecarte sur le cote a hauteur d'oreille ; pas si les doigts vont vers le visage (boire, former un coeur). */
function besideHead(point, tip, user) {
  const across = (p) => (p[0] * user.head[2]) / p[2] - user.head[0];
  const offset = across(point);
  const aside = Math.min(Math.abs(offset), Math.sign(offset) * across(tip)) / user.headRadius;
  const push = EAR_ASIDE * smooth(...EAR, aside) * (1 - smooth(1.4, 2.2, aside)) * (1 - smooth(1, 1.8, Math.abs(point[1] - user.head[1]) / user.headRadius));
  return push === 0 ? point : [point[0] + (Math.sign(offset) * push * user.headRadius * point[2]) / user.head[2], point[1], point[2]];
}

export function handTarget(wrist, tip, user, model, handLength) {
  const middle = wrist.map((c, i) => (c + tip[i]) / 2);
  const along = sub(tip, wrist);
  const size = length(along) || 1;
  const placed = wristTarget(besideHead(middle, tip, user), user, model).map((c, i) => c - (along[i] / size) * handLength * 0.5);
  const touching = contact(middle, user);
  if (touching === 1) return placed;
  const free = wristTarget(wrist, user, model);
  return free.map((c, i) => c + (placed[i] - c) * touching);
}

// Main plaquee sur l'oreille, en rayons de tete autour de son centre : [debut, plein] de chaque limite. Mesure sur video et
// en direct : bout des doigts a 0,9..1,3 sur le cote ; boire ou former un coeur 0,8 au plus ; paumes montrees ou coucou,
// main avancee de 1,3 ou plus. Au-dessus ou loin derriere, elle va vers la nuque (voir behindHead).
const ON_EAR = { aside: [0.7, 0.85], tip: [0.72, 0.9], out: [2.1, 1.8], tipOut: [1.6, 1.35], below: [-0.9, -0.6], above: [1, 0.7], ahead: [1.1, 0.75], eased: 0.3, wristOut: [1.05, 1.15], upright: [-0.18, -0.08] };
// Main devant les yeux : son milieu nettement en dedans du bord de la tete, a hauteur des yeux, et pas derriere.
const ON_EYES = { aside: [0.68, 0.58], height: [0.6, 0.45], behind: [-0.5, -0.2] };

/**
 * Part (0..1) de « main plaquee sur l'oreille ». Le modele des mains y lit presque toujours une paume ouverte vers la
 * camera, ce qui est impossible : elle est contre la tete.
 * @param {{ wrist: number[], tip: number[] }} arm main suivie (cm, repere camera)
 * @param {number[]} head centre de la tete
 * @param {number} radius rayon de la tete
 * @param {number} side 0 bras gauche, 1 bras droit
 * @param {{ on: number, recent: number }} [led] part (0..1) de « elle y est deja », et de « elle vient d'y etre » : des doigts qui se
 *   penchent vers la tete ne l'en decollent pas aussitot (les pattes passaient devant les yeux en allant vers la nuque).
 *   Au-dela d'un instant, il faut que les doigts restent droits ou le poignet en dehors : mains devant les yeux, les doigts
 *   penchent et le poignet est au bord de la tete
 */
export function onEar({ wrist, tip }, head, radius, side, { on, recent } = { on: 0, recent: 0 }) {
  const middle = wrist.map((c, i) => (c + tip[i]) / 2);
  const across = (p) => (((p[0] * head[2]) / p[2] - head[0]) / radius) * (side === 0 ? 1 : -1);
  const [aside, end, height, ahead] = [across(middle), across(tip), (middle[1] - head[1]) / radius, (middle[2] - head[2]) / radius];
  const down = ([none, full], v) => 1 - smooth(full, none, v);
  const ease = ON_EAR.eased * Math.max(recent, on * Math.max(smooth(...ON_EAR.wristOut, across(wrist)), smooth(...ON_EAR.upright, end - across(wrist))));
  return smooth(...ON_EAR.aside, aside + ease) * down(ON_EAR.out, aside) * smooth(...ON_EAR.tip, end + ease) * down(ON_EAR.tipOut, end)
    * smooth(...ON_EAR.below, height) * down(ON_EAR.above, height) * down(ON_EAR.ahead, ahead);
}

/** Part (0..1) de « main devant les yeux » : l'autre main fait alors le meme geste, elle n'est pas sur l'oreille. */
export function onEyes({ wrist, tip }, head, radius) {
  const middle = wrist.map((c, i) => (c + tip[i]) / 2);
  const aside = Math.abs((middle[0] * head[2]) / middle[2] - head[0]) / radius;
  return (1 - smooth(ON_EYES.aside[1], ON_EYES.aside[0], aside)) * (1 - smooth(ON_EYES.height[1], ON_EYES.height[0], Math.abs(middle[1] - head[1]) / radius)) * smooth(...ON_EYES.behind, (middle[2] - head[2]) / radius);
}

// Main sur la hanche, en largeurs d'epaules depuis l'epaule : coude nettement ecarte (0,34 au moins ; 0,2 au plus mains
// jointes devant soi), poignet bas, ramene vers le corps par rapport au coude, et pas
// devant le ventre.
const AKIMBO = { out: [0.2, 0.32], low: [0.5, 0.65], inward: [0.1, 0.22], ahead: [0.25, 0.1] };

/**
 * Part (0..1) de « main sur la hanche ». La profondeur du poignet y est tres bruitee : la main passait devant le ventre et
 * l'epaule du modele se refermait. Le bras reprend alors les directions de celui de la personne.
 * @param {number[]} elbow depuis l'epaule, repere du buste : vers l'exterieur, vers le haut, vers l'avant (largeurs d'epaules)
 * @param {number[]} wrist idem
 */
export function akimbo(elbow, wrist) {
  return smooth(...AKIMBO.out, elbow[0]) * smooth(...AKIMBO.low, -wrist[1]) * smooth(...AKIMBO.inward, elbow[0] - wrist[0]) * (1 - smooth(AKIMBO.ahead[1], AKIMBO.ahead[0], wrist[2]));
}

// Bras croises, en largeurs d'epaules : de combien les deux poignets se depassent (mesure : 0,38 au moins une
// fois en place ; aucun autre des 24 gestes filmes ne depasse 0,03), et hauteur des poignets sous les epaules.
const CROSSED = { overlap: [-0.05, 0.1], under: [0, 0.15], above: [1.1, 0.95] };

/**
 * Part (0..1) de « bras croises ». La patte, plus longue qu'une main, depassait du corps au lieu de se poser sur l'autre bras.
 * @param {number[][]} wrists les deux poignets depuis leur epaule : vers l'exterieur, vers le haut, vers l'avant (largeurs d'epaules)
 */
export function crossedArms(wrists) {
  const overlap = -wrists[0][0] - wrists[1][0] - 1;
  const [high, low] = [Math.min(-wrists[0][1], -wrists[1][1]), Math.max(-wrists[0][1], -wrists[1][1])];
  return smooth(...CROSSED.overlap, overlap) * smooth(...CROSSED.under, high) * (1 - smooth(CROSSED.above[1], CROSSED.above[0], low));
}

// Mains qui se touchent (applaudir, prier, former un coeur) : ecart a l'image entre leurs points les plus proches, en
// longueurs de main. Le contact entre les deux mains compte alors plus que leur place sur le corps.
const JOINED = [0.3, 0.8];
const JOINED_DEPTH = 0.3; // part gardee de leur ecart en profondeur, lu avec beaucoup de bruit

/** Longueur moyenne des deux mains, et ecart a l'image entre leurs points les plus proches (en longueurs de main). */
function handsGap(hands) {
  const size = (length(sub(hands[0].tip, hands[0].wrist)) + length(sub(hands[1].tip, hands[1].wrist))) / 2;
  const points = hands.map(({ wrist, tip }) => [0, 0.5, 1].map((k) => wrist.map((c, i) => c + (tip[i] - c) * k)));
  return { size, nearest: Math.min(...points[0].flatMap((a) => points[1].map((b) => Math.hypot(a[0] - b[0], a[1] - b[1])))) / Math.max(size, 1e-6) };
}

/**
 * Mains jointes : les poignets du modele reprennent l'ecart de ceux de la personne, a la taille de ses propres mains.
 * Sans cela un modele aux epaules larges garde les mains ecartees quand la personne applaudit. Elles ne font que se rapprocher.
 * @param {{ wrist: number[], tip: number[] }[]} hands les deux mains de la personne
 * @param {number[][]} wrists poignets prevus du modele
 * @param {number} handLength longueur de la main du modele (cm)
 * @returns {number[][]} poignets corriges, autour du meme milieu
 */
export function joinHands(hands, wrists, handLength) {
  const { size, nearest } = handsGap(hands);
  if (size < 1e-6) return wrists;
  const weight = 1 - smooth(...JOINED, nearest);
  if (weight === 0) return wrists;
  const wanted = sub(hands[0].wrist, hands[1].wrist).map((c, i) => ((c * handLength) / size) * (i === 2 ? JOINED_DEPTH : 1));
  const gap = sub(wrists[0], wrists[1]);
  if (length(wanted) >= length(gap)) return wrists;
  return wrists.map((w, side) => w.map((c, i) => c + ((wanted[i] - gap[i]) * weight * (side === 0 ? 1 : -1)) / 2));
}

// Paumes face a face (applaudir, prier) : deux mains paralleles, doigts vers le haut, proches et vues par la tranche.
const FACING = { parallel: [0.7, 0.85], up: [0.5, 0.75], apart: [1.1, 1.5], open: [0.8, 0.95] };
// Contact des paumes : ecart des mains (en longueurs de main) ou il est complet, et ou elles sont separees. Mesure en
// direct : a chaque claquement les doigts se touchent mais les poignets sont encore vus a 0,9 longueur de main.
const CLAP = [0.35, 0.95];

/**
 * Part (0..1) de « paumes face a face ». Vue par la tranche, une main est souvent lue paume vers la camera : le modele
 * semblait dire stop au lieu d'applaudir. Dans ce geste les pouces sont du cote de la personne.
 * @param {{ wrist: number[], tip: number[], thumb: number[] }[]} hands
 * @returns {{ facing: number, contact: number }} `contact` : part de « les paumes se touchent »
 */
export function facingPalms(hands) {
  const along = hands.map(({ wrist, tip }) => sub(tip, wrist));
  const sizes = along.map(length);
  if (Math.min(...sizes) < 1e-6) return { facing: 0, contact: 0 };
  const [a, b] = along.map((v, i) => v.map((c) => c / sizes[i]));
  const apart = Math.hypot(hands[0].wrist[0] - hands[1].wrist[0], hands[0].wrist[1] - hands[1].wrist[1]) / ((sizes[0] + sizes[1]) / 2);
  // Paume ouverte vers la camera (part de sa normale dans l'axe de vue) : les deux mains saluent, elles n'applaudissent pas.
  const open = Math.min(...[a, b].map((v, i) => Math.abs(v[0] * hands[i].thumb[1] - v[1] * hands[i].thumb[0])));
  const pose = smooth(...FACING.parallel, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) * smooth(...FACING.up, Math.min(a[1], b[1])) * (1 - smooth(...FACING.apart, apart));
  const touching = 1 - smooth(...CLAP, handsGap(hands).nearest);
  return { facing: pose * Math.max(touching, 1 - smooth(...FACING.open, open)), contact: pose * touching };
}

/**
 * Paumes l'une contre l'autre : poignets et direction commune des deux mains du modele, autour du milieu actuel.
 * @param {{ wrist: number[], dir: number[], palm: number[], length: number, depth: number }[]} hands mains du modele : direction
 *   des doigts, direction ou regarde la paume, longueur et epaisseur entre l'os et la paume (cm)
 * @returns {{ wrist: number[], dir: number[] }[]}
 */
export function pressPalms(hands) {
  const together = hands[0].dir.map((c, i) => c + hands[1].dir[i]);
  const dir = together.map((c) => c / Math.max(1e-6, length(together)));
  const middle = [0, 1, 2].map((i) => hands.reduce((sum, h) => sum + h.wrist[i] + h.dir[i] * h.length * 0.5, 0) / 2);
  return hands.map((h) => ({ dir, wrist: middle.map((c, i) => c - dir[i] * h.length * 0.5 - h.palm[i] * h.depth) }));
}

// Main derriere la tete : recul par rapport a son centre, et ecart a l'image, en rayons de tete. Les deux sont exiges :
// une main vue en plein visage est forcement devant, quelle que soit la profondeur lue.
const BEHIND_DEPTH = [0.6, 1.3];
const BEHIND_ASIDE = [0.7, 1];

/**
 * Part (0..1) de « main derriere la tete » (mains croisees sur la nuque) d'apres le milieu de la main de la personne.
 * @param {number[]} point milieu de la main (cm, repere camera : la camera regarde vers -Z)
 * @param {number[]} head centre de la tete
 * @param {number} radius rayon de la tete
 */
export function behindHead(point, head, radius) {
  const zoom = head[2] / point[2];
  const aside = Math.hypot(point[0] * zoom - head[0], point[1] * zoom - head[1]) / radius;
  return smooth(...BEHIND_DEPTH, (head[2] - point[2]) / radius) * smooth(...BEHIND_ASIDE, aside);
}

// Rotation de la main autour de l'avant-bras (degres, depuis sa position neutre) au-dela de laquelle elle est jugee lue
// a l'envers : [sortie, entree]. Paume tournee vers l'avant, bras croises : une main a moitie cachee est souvent mal lue.
// Dans l'autre sens, les mains sur les yeux ou les doigts croises devant le visage atteignent vraiment 140 degres.
const MISREAD_OUT = [95, 120];
const MISREAD_IN = [155, 170];

/**
 * Main lue a l'envers (paume et dos confondus).
 * @param {number} twistDeg rotation signee autour de l'avant-bras (-180..180)
 * @param {number} side 0 bras gauche, 1 bras droit
 * @param {boolean} already deja jugee a l'envers a l'image precedente
 */
export function isMisread(twistDeg, side, already) {
  const turn = side === 0 ? twistDeg : -twistDeg;
  const [leave, enter] = turn > 0 ? MISREAD_OUT : MISREAD_IN;
  return Math.abs(turn) > (already ? leave : enter);
}

/** Ramene une cible dans l'allonge du bras (bras jamais tout a fait tendu : le coude garderait un sens arbitraire). */
export function withinReach(shoulder, target, arm) {
  const offset = sub(target, shoulder);
  const distance = length(offset);
  const limit = arm * 0.995;
  return distance <= limit ? target : offset.map((c, i) => shoulder[i] + (c * limit) / distance);
}

// Ecart du coude a l'axe epaule-poignet (cm) : en dessous, le sens lu n'est que du bruit ; au-dessus, il est suivi.
const POLE_NOISE = [3, 9];

/**
 * Cote ou se place le coude : celui de la personne, ramene vers le bas et l'exterieur quand son bras est presque tendu.
 * Jamais vers l'interieur : un coude ne passe pas devant le buste, meme bras croises.
 * @param {{ shoulder: number[], elbow: number[], wrist: number[], outward: number[] }} arm bras de la personne
 * @returns {number[]} direction unitaire
 */
export function elbowPole(arm) {
  const seen = arm.elbow.map((c, i) => c - (arm.shoulder[i] + arm.wrist[i]) / 2);
  const size = length(seen);
  const trust = smooth(...POLE_NOISE, size);
  const resting = [arm.outward[0] * 0.6, -1, 0];
  const pole = resting.map((c, i) => (c / length(resting)) * (1 - trust) + (seen[i] / Math.max(size, 1e-6)) * trust);
  const across = pole.reduce((sum, c, i) => sum + c * arm.outward[i], 0);
  const kept = pole.map((c, i) => c - Math.min(0, across) * arm.outward[i]);
  const norm = length(kept);
  return norm > 1e-3 ? kept.map((c) => c / norm) : [0, -1, 0];
}

// Rythme scapulo-humeral (mesures biomecaniques publiees) : passe 30 degres de levee, l'epaule fournit un tiers du
// mouvement et le bras le reste. Bornee : au-dela, la peau du modele se plisse contre le cou.
const CLAVICLE_FROM = 30;
const CLAVICLE_SHARE = 1 / 3;
const CLAVICLE_MAX = 28;

/**
 * Levee de l'epaule (degres) pour un bras de direction donnee.
 * @param {number[]} upper epaule -> coude, dans le repere du buste (y vers le haut)
 * @returns {number}
 */
export function clavicleLift(upper) {
  const size = length(upper);
  if (size < 1e-6) return 0;
  const raised = (Math.acos(clamp(-upper[1] / size, -1, 1)) * 180) / Math.PI;
  return clamp((raised - CLAVICLE_FROM) * CLAVICLE_SHARE, 0, CLAVICLE_MAX);
}

// Rotation du buste : la profondeur des epaules est bruitee, donc attenuee de face ; franchement tourne, le signal domine.
const TURN_GAIN = [0.6, 1];
const TURN_FULL = [0.45, 1.05]; // rad
const TURN_MAX = 0.95; // au-dela, une aile ou un bras du modele viendrait contre la camera
const ROLL_MAX = 0.7;
const ROLL_FACING = [0.15, 0.5];

/**
 * Orientation du buste (radians) d'apres le vecteur epaule droite -> epaule gauche.
 * De profil les epaules sont l'une derriere l'autre a l'image : leur pente n'y est plus lisible, elle est ignoree. De
 * dos, leur ordre s'inverse : le buste reste tourne du cote ou il l'etait (`last`).
 * @param {number[]} across cm, repere camera
 * @param {number} last rotation precedente
 * @returns {{ yaw: number, roll: number }}
 */
export function torsoTurn([x, y, z], last = 0) {
  const flat = Math.hypot(x, z);
  if (flat < 1e-6) return { yaw: last, roll: 0 };
  let yaw = -Math.atan2(z, x);
  if (x < 0 && Math.abs(last) > TURN_FULL[0] && yaw * last < 0) yaw = Math.sign(last) * Math.PI;
  const gain = TURN_GAIN[0] + (TURN_GAIN[1] - TURN_GAIN[0]) * smooth(...TURN_FULL, Math.abs(yaw));
  const roll = Math.atan2(y, flat) * smooth(...ROLL_FACING, x / flat);
  return { yaw: clamp(yaw * gain, -TURN_MAX, TURN_MAX), roll: clamp(roll, -ROLL_MAX, ROLL_MAX) };
}

/** Levee de la clavicule (degres) pour des epaules haussees de `raised` largeurs d'epaules ; `share` : clavicule / largeur du modele. */
export function shrugLift(raised, share) {
  return Math.min(CLAVICLE_MAX, (Math.atan(raised / Math.max(0.1, share)) * 180) / Math.PI);
}

/** Longueur du bras de la personne (epaule -> poignet, cm) : la sienne quand il est vu en entier, sinon `usual`. */
export function armLength({ shoulder, elbow, wrist, hasElbow, hasWrist }, usual) {
  return hasElbow && hasWrist ? length(sub(elbow, shoulder)) + length(sub(wrist, elbow)) : usual;
}

/**
 * Un point par case de cote `size` : pour mesurer une forme sans que ses parties au maillage serre (dents, langue, yeux)
 * comptent plus que le reste. `points` : { x, y, z }.
 */
export function onePerCell(points, size) {
  const cells = new Map();
  for (const point of points) {
    const cell = [point.x, point.y, point.z].map((c) => Math.round(c / size)).join();
    if (!cells.has(cell)) cells.set(cell, point);
  }
  return [...cells.values()];
}

// Extension du bras (distance epaule-poignet / longueur) a partir de laquelle il est tenu pour tendu.
const STRAIGHT = [0.85, 0.97];

/** 1 si la personne a le bras tendu, 0 s'il est plie. */
export function armStraightness({ shoulder, elbow, wrist }) {
  return smooth(...STRAIGHT, length(sub(wrist, shoulder)) / Math.max(1e-6, armLength({ shoulder, elbow, wrist, hasElbow: true, hasWrist: true })));
}

// Allongement maximal demande a un bras tendu : au-dela, la main viserait trop loin de sa place a l'image.
const STRAIGHTEN_MAX = 1.3;

/** Poignet d'un bras tendu : le modele tend aussi le sien, meme si ses bras n'ont pas les memes proportions. */
export function straighten(shoulder, wrist, arm, weight) {
  const offset = sub(wrist, shoulder);
  const distance = length(offset);
  if (distance < 1e-6 || distance >= arm) return wrist;
  const gain = 1 + (Math.min(STRAIGHTEN_MAX, arm / distance) - 1) * weight;
  return offset.map((c, i) => shoulder[i] + c * gain);
}

// Noms des os reconnus, une fois la casse, les separateurs et le prefixe Mixamo retires : squelettes Mixamo,
// Unreal (Epic), VRM et VRoid. `l` / `r` : cote de la personne representee.
const SINGLE = {
  hips: ['hips', 'pelvis'], neck: ['neck', 'neck01'], head: ['head']
};
const SPINE = [['spine', 'spine1', 'spine2'], ['spine01', 'spine02', 'spine03', 'spine04', 'spine05'], ['spine', 'chest', 'upperchest']];
const PAIRED = {
  clavicle: ['shoulder', 'clavicle'], upper: ['upperarm', 'arm'], lower: ['lowerarm', 'forearm'], hand: ['hand']
};
const DIGITS = ['thumb', 'index', 'middle', 'ring', 'pinky'];
// VRoid : `J_Bip_L_Little1` devient `Pinky01L`, `J_Bip_C_Hips` devient `Hips`.
const fromVroid = (name) => name.replace(/^J_Bip_([CLR])_(.+)$/, (_, side, part) => part.replace('Little', 'Pinky').replace(/(\d)$/, '0$1') + (side === 'C' ? '' : side));
const simplify = (name) => fromVroid(String(name)).toLowerCase().replace(/^mixamorig\d*:?/, '').replace(/[^a-z0-9]/g, '');

/**
 * Reconnait les os d'un squelette humanoide. `names` : noms des os ; `overrides` : { cle: nom } du manifeste
 * (cles : hips, neck, head, spine1..5, clavicleL, upperL, lowerL, handL... et R).
 * @returns {{ bones: Record<string, string>, spine: string[], fingers: Record<'L'|'R', string[][]>, missing: string[] }}
 */
export function mapBones(names, overrides = {}) {
  const table = new Map(names.map((name) => [simplify(name), name]));
  const pick = (candidates) => candidates.map((c) => table.get(c)).find(Boolean) ?? null;
  const bones = {};
  for (const [key, candidates] of Object.entries(SINGLE)) bones[key] = pick(candidates);
  const spine = SPINE.map((chain) => chain.map((c) => table.get(c)).filter(Boolean)).sort((a, b) => b.length - a.length)[0];
  const fingers = { L: [], R: [] };
  for (const [tag, word] of [['L', 'left'], ['R', 'right']]) {
    const sided = (part) => [`${word}${part}`, `${part}${tag.toLowerCase()}`];
    for (const [key, parts] of Object.entries(PAIRED)) bones[key + tag] = pick(parts.flatMap(sided));
    fingers[tag] = DIGITS.map((digit) => [1, 2, 3]
      .map((n) => pick([`${word}hand${digit}${n}`, `${digit}0${n}${tag.toLowerCase()}`])).filter(Boolean));
  }
  for (const [key, name] of Object.entries(overrides)) {
    const index = /^spine(\d)$/.exec(key);
    if (!names.includes(name)) continue;
    if (index) spine[Number(index[1]) - 1] = name;
    else bones[key] = name;
  }
  const required = ['head', 'upperL', 'lowerL', 'handL', 'upperR', 'lowerR', 'handR'];
  return { bones, spine: spine.filter(Boolean), fingers, missing: required.filter((key) => !bones[key]) };
}
