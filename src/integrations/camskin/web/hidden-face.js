// Mains devant les yeux : le modele du visage en devine un quand meme, trop gros (mesure : 1,25 a 1,6 fois), penche ou
// bouche ouverte, et tout le modele grossissait avec lui. Tant que les mains le cachent, la tete garde sa derniere pose
// sure et suit les epaules. Module pur. Distances en ecarts des yeux (`u`) : valables pour toute personne.
import { BODY_JOINT } from './body-rig.js';

const DEFAULTS = {
  // Main « devant le visage » : un de ses points a moins de cette distance du centre des yeux.
  near: 1,
  // Ecart des yeux rapporte aux epaules, compare a l'habituel : au-dela, le visage est devine. Mesure sur 24 gestes filmes
  // assis et debout : 5 % sans main, 23 % au plus main devant un visage bien suivi (boire, pointer).
  grown: 1.25,
  // Meme visage de nouveau credible (part d'ecart) pendant ce temps (s) : il est rendu, mains toujours levees.
  trusted: 0.1,
  trustedFor: 0.3,
  // La pose gardee date d'au moins ce temps : juste avant d'etre juge devine, le visage est deja deforme.
  before: 0.3,
  // Rapport habituel : moyenne lente (s), buste de face seulement (de profil l'ecart des epaules fond).
  usualTau: 0.6,
  facing: 0.11,
  // Au-dela, la derniere pose sure est trop ancienne pour etre reprise.
  forget: 20
};

const EYES_CM = 6.3; // ecart des yeux : convertit un deplacement a l'image en deplacement de la tete

/** Milieu et ecart (pixels) des epaules, null sans corps vu de face. */
function shouldersOf({ body, w, h }, facing) {
  if (!body) return null;
  const [l, r] = [body[BODY_JOINT.shoulderL], body[BODY_JOINT.shoulderR]];
  return { x: ((l[0] + r[0]) / 2) * w, y: ((l[1] + r[1]) / 2) * h, gap: Math.hypot((l[0] - r[0]) * w, (l[1] - r[1]) * h), facing: Math.abs(l[2] - r[2]) < facing };
}

/** Derniere tete sure, deplacee comme les epaules, sur le corps et les mains de l'image courante. */
function rebuilt(face, shoulders, clear) {
  const [dx, dy] = [shoulders.x - clear.shoulders.x, shoulders.y - clear.shoulders.y];
  const moved = (p) => p && { ...p, x: p.x + dx, y: p.y + dy };
  const from = clear.face;
  const { lost: _lost, ...rest } = face;
  const cm = EYES_CM / from.u;
  return {
    ...rest,
    cx: from.cx + dx, cy: from.cy + dy, u: from.u, angle: from.angle, look: from.look,
    nose: moved(from.nose), mouth: moved(from.mouth), oval: from.oval?.map(moved),
    pose: from.pose.map((v, i) => (i === 12 ? v + dx * cm : i === 13 ? v - dy * cm : v)),
    jaw: 0, lip: 0, blend: {}
  };
}

export function createHiddenFace(options = {}) {
  const p = { ...DEFAULTS, ...options };
  let usual = null; // ecart des epaules / ecart des yeux
  let sure = []; // [t, visage, epaules] : visages surs recents, le premier a au moins `before` s
  let hidden = false;
  let trustedSince = null;
  let last = null;

  const covered = ({ hands, w, h }, { cx, cy, u }) => Boolean(hands?.some((hand) => hand?.some(([x, y]) => Math.hypot(x * w - cx, y * h - cy) < p.near * u)));

  function remember(face, shoulders, t) {
    sure.push([t, face, shoulders]);
    while (sure.length > 1 && t - sure[1][0] >= p.before) sure.shift();
  }

  return {
    reset() {
      usual = null;
      sure = [];
      hidden = false;
      trustedSince = null;
      last = null;
    },
    /**
     * @param {object|null} face trame du suivi (`lost` : visage non suivi, corps et mains a jour)
     * @param {number} t secondes
     * @returns {object|null} la meme trame, ou une copie dont la tete est la derniere sure
     */
    step(face, t) {
      const dt = last === null ? 0 : Math.max(0, t - last);
      last = t;
      const shoulders = face && shouldersOf(face, p.facing);
      if (!shoulders) return face;
      const clear = sure.length && t - sure.at(-1)[0] < p.forget ? { face: sure[0][1], shoulders: sure[0][2] } : null;
      const tracked = !face.lost && face.u > 0 && Boolean(face.pose);
      const over = covered(face, clear?.face ?? face);
      const size = tracked && usual ? (face.u * usual) / shoulders.gap : 1;
      if (!over) hidden = false;
      else if (!tracked || (shoulders.facing && size > p.grown)) hidden = true;
      if (hidden && tracked && Math.abs(size - 1) < p.trusted) {
        trustedSince ??= t;
        if (t - trustedSince >= p.trustedFor) hidden = false;
      } else trustedSince = null;
      if (hidden) return clear ? rebuilt(face, shoulders, clear) : face;
      if (!tracked) return face;
      if (!over && shoulders.facing) {
        const ratio = shoulders.gap / face.u;
        usual = usual === null ? ratio : usual + (ratio - usual) * (1 - Math.exp(-dt / p.usualTau));
      }
      if (!over || Math.abs(size - 1) < p.trusted) remember(face, shoulders, t);
      return face;
    }
  };
}
