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
  const fromHead = offset.map((c, i) => model.head[i] + (c * model.headRadius) / user.headRadius);
  return onBody.map((c, i) => c + (fromHead[i] - c) * near);
}

/**
 * Meme chose pour une main vue par la camera : c'est le milieu de la main qui vise l'endroit equivalent, pas le
 * poignet. Une main de modele plus longue que celle de la personne depasserait sinon sa cible (doigts croises devant
 * le visage, main a cote de la tete).
 * @param {number[]} wrist poignet de la personne
 * @param {number[]} tip bout de la main de la personne
 * @param {number} handLength longueur de la main du modele (cm)
 */
export function handTarget(wrist, tip, user, model, handLength) {
  const middle = wrist.map((c, i) => (c + tip[i]) / 2);
  const along = sub(tip, wrist);
  const size = length(along) || 1;
  return wristTarget(middle, user, model).map((c, i) => c - (along[i] / size) * handLength * 0.5);
}

/** Ramene une cible dans l'allonge du bras (bras jamais tout a fait tendu : le coude garderait un sens arbitraire). */
export function withinReach(shoulder, target, arm) {
  const offset = sub(target, shoulder);
  const distance = length(offset);
  const limit = arm * 0.985;
  return distance <= limit ? target : offset.map((c, i) => shoulder[i] + (c * limit) / distance);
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
