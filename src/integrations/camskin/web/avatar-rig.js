// Avatar complet (un seul modele avec son squelette) : passage des gestes de la personne aux proportions du
// modele. Module pur (teste sous Node) ; la pose des os est dans avatar3d.js.
// Copier les angles ne suffit pas : avec d'autres longueurs de bras, une main posee sur le visage arriverait a
// cote. Copier les positions non plus : la tete et les epaules du modele ne sont pas aux memes endroits. La
// main vise donc un endroit DU MODELE : pres de la tete, l'endroit equivalent de sa tete ; devant le buste,
// l'endroit equivalent de son buste (bras croises) ; ailleurs, l'endroit equivalent par rapport a son epaule.

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const smooth = (lo, hi, v) => {
  const t = clamp((v - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
};
const sub = (a, b) => a.map((c, i) => c - b[i]);
const length = (a) => Math.hypot(...a);

// Distance au centre de la tete (en rayons de tete) ou la main vise la tete du modele, et ou elle ne la vise plus.
const HEAD_NEAR = 1.4;
const HEAD_FAR = 3.2;
// Meme chose pour le buste : distance a son centre, en largeurs d'epaules. Centre a ce niveau sous les epaules.
const TORSO_NEAR = 0.7;
const TORSO_FAR = 1.3;
const TORSO_CENTER = 0.45;

/**
 * Poignet du modele pour un poignet de la personne (tout en cm, repere camera).
 * @param {number[]} wrist poignet de la personne
 * @param {{ shoulder: number[], arm: number, head: number[], headRadius: number, middle: number[], width: number }} user epaule du meme bras, longueur
 *   du bras (epaule -> poignet), centre et rayon de la tete, milieu et largeur des epaules
 * @param {{ shoulder: number[], arm: number, head: number[], headRadius: number, middle: number[], width: number }} model les memes mesures sur le modele
 * @returns {number[]}
 */
export function wristTarget(wrist, user, model) {
  const fromShoulder = sub(wrist, user.shoulder).map((c, i) => model.shoulder[i] + (c * model.arm) / user.arm);
  const chest = sub(wrist, user.middle);
  const inside = 1 - smooth(TORSO_NEAR, TORSO_FAR, Math.hypot(chest[0], chest[1] + TORSO_CENTER * user.width) / user.width);
  const onBody = fromShoulder.map((c, i) => c + (model.middle[i] + (chest[i] * model.width) / user.width - c) * inside);
  const offset = sub(wrist, user.head);
  const near = 1 - smooth(HEAD_NEAR, HEAD_FAR, length(offset) / user.headRadius);
  if (near === 0) return onBody;
  // Une tete plus large que haute (grenouille) : la hauteur a sa propre echelle, sinon la main vise au-dessus des yeux.
  const fromHead = offset.map((c, i) => model.head[i] + (c * (i === 1 ? (model.headHeight ?? model.headRadius) : model.headRadius)) / user.headRadius);
  return onBody.map((c, i) => c + (fromHead[i] - c) * near);
}

/** 1 si la main touche la tete ou le buste (ou en est tout pres), 0 si le bras est ecarte. */
function contact(point, user) {
  const chest = sub(point, user.middle);
  const inside = 1 - smooth(TORSO_NEAR, TORSO_FAR, Math.hypot(chest[0], chest[1] + TORSO_CENTER * user.width) / user.width);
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
export function handTarget(wrist, tip, user, model, handLength) {
  const middle = wrist.map((c, i) => (c + tip[i]) / 2);
  const along = sub(tip, wrist);
  const size = length(along) || 1;
  const placed = wristTarget(middle, user, model).map((c, i) => c - (along[i] / size) * handLength * 0.5);
  const touching = contact(middle, user);
  if (touching === 1) return placed;
  const free = wristTarget(wrist, user, model);
  return free.map((c, i) => c + (placed[i] - c) * touching);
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
  const limit = arm * 0.985;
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

// Noms des os reconnus, une fois la casse, les separateurs et le prefixe Mixamo retires : squelettes Mixamo,
// Unreal (Epic) et VRM. `l` / `r` : cote de la personne representee.
const SINGLE = {
  hips: ['hips', 'pelvis'], neck: ['neck', 'neck01'], head: ['head']
};
const SPINE = [['spine', 'spine1', 'spine2'], ['spine01', 'spine02', 'spine03', 'spine04', 'spine05'], ['spine', 'chest', 'upperchest']];
const PAIRED = {
  clavicle: ['shoulder', 'clavicle'], upper: ['upperarm', 'arm'], lower: ['lowerarm', 'forearm'], hand: ['hand']
};
const DIGITS = ['thumb', 'index', 'middle', 'ring', 'pinky'];
const simplify = (name) => String(name).toLowerCase().replace(/^mixamorig\d*:?/, '').replace(/[^a-z0-9]/g, '');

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
