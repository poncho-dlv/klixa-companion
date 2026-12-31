// Objectif bouche par une main. L'image entiere differe alors du decor, exactement comme un buste debout
// colle a la camera : le torse etait replace au-dessus de l'image et tout le modele montait. Ce qui
// distingue les deux cas, c'est la tete : quelqu'un qui se leve la sort par le haut de l'image, une main
// sur l'objectif la fait disparaitre sur place. Dans ce cas le modele garde sa derniere position.
// Module pur. Distances en ecarts des yeux (`u`) ou en largeurs d'epaules : valables pour toute personne.
import { BODY_JOINT, DEFAULT_BODY_PARAMS } from './body-rig.js';

const DEFAULTS = {
  // Tete sortie par le haut : yeux a moins de `topEyes` du bord au dernier visage vu, ou montee d'au moins
  // `rise` pendant les `riseWindow` dernieres secondes (visage perdu en plein mouvement).
  topEyes: 0.9,
  rise: 0.6,
  riseWindow: 0.4,
  // Montee crue seulement si les epaules suivent d'au moins cette part : une personne qui se tourne fait sauter le visage
  // suivi (mesure : 0,7 ecart des yeux en 0,3 s, epaules immobiles), et le modele partait au-dessus de l'image.
  riseBody: 0.35,
  // Corps encore credible sans visage : ses epaules n'ont pas bouge de plus de cette part de leur ecart.
  shoulderMove: 0.35,
  // Part du decor visible sous laquelle l'objectif est tenu pour bouche quand aucune tete n'a ete vue.
  minDecor: 0.08,
  // Fin du maintien sans visage : le decor reapparait nettement (part gagnee, pendant `clearFor` s), donc
  // la main est partie et la personne s'est levee entre-temps. Mesure : une main qui s'ecarte lentement laisse voir
  // le decor 1,1 s avant que le visage soit retrouve.
  decorBack: 0.15,
  clearFor: 1.5,
  // Maintien prolonge apres le dernier signe d'objectif bouche : le temps que le visage soit retrouve.
  grace: 0.6,
  // Epaules parties d'un coup au moment ou le visage disparait : elles sont inventees si l'image se remplit
  // juste apres. Maintien le temps de le savoir ; mesure sur une vraie webcam : 0,2 a 0,4 s.
  doubt: 0.4,
  // Passe `doubtFirst` s, ce doute exige que le decor disparaisse : quelqu'un qui sort du champ le laisse reapparaitre.
  doubtFirst: 0.12,
  doubtDecor: 0.02,
  // Main deja tout pres (voir reachRatio) quand le visage disparait : l'objectif va etre bouche, le doute dure plus.
  doubtReaching: 1.2,
  // Suivi bloque plus longtemps que cela entre deux images : ce temps ne compte pas dans les delais.
  stall: 0.5,
  // Au retour du visage, le modele du corps met un instant a retrouver les epaules (mesure : 0,07 a 0,23 s).
  bodyBack: 0.5,
  // Main qui va boucher l'objectif : paume d'au moins `reachRatio` ecarts des yeux, vue depuis moins de `reachFor` s.
  // Mesure sur une vraie webcam : 1,3 au plus pour une main sur le visage ou devant le buste, 2 a 3 juste avant.
  reachRatio: 1.5,
  reachFor: 1,
  // Au retrait, le modele des mains garde des mains fantomes geantes (mesure : 5 a 7, pendant 1,5 s) : ignorees.
  ghostRatio: 3.5,
  ghostFor: 3,
  // Dans la seconde qui suit, le suivi confond aussi les deux mains : aucun nouveau geste.
  regrip: 1,
  // Epaules inventees quand leur ecart (3D, voir shoulderSpan) tombe sous cette part du dernier vu avec un visage ; le
  // modele devenait minuscule. Mesures : 0 a 0,55 pour les inventees, 0,85 au moins pour une personne de profil.
  // Le dernier buste credible comble les trous de moins de `bridge` s, `bridgeCover` s apres une main sur l'objectif.
  crushed: 0.7,
  // Visage retrouve mais epaules encore inventees (mesure : 0,5 s, jusqu'a 40 degres de pente) : corps garde au plus ce temps.
  // Elles se remettent en place peu a peu : pour y croire de nouveau, l'ecart doit etre presque complet (`settled`).
  bodySettle: 1.5,
  settled: 0.88,
  bridge: 0.5,
  bridgeCover: 1,
  // Ecart des yeux de reference : le plus grand des dernieres secondes. De profil il fond, et une main ordinaire
  // paraissait assez grande pour boucher l'objectif.
  eyesFor: 3
};

const ARM_JOINTS = ['L', 'R'].map((side) => ['elbow', 'wrist', 'pinky', 'index'].map((name) => BODY_JOINT[name + side]));
const PALM = [0, 9]; // poignet et base du majeur (points de la main)

/** Longueur de la paume a l'image, en ecarts des yeux (`eyes`) : ~1 a la distance du visage, bien plus pres de la camera. */
function handRatio(hand, face, eyes) {
  const [wrist, knuckle] = PALM.map((i) => hand[i]);
  return Math.hypot((wrist[0] - knuckle[0]) * face.w, (wrist[1] - knuckle[1]) * face.h) / eyes;
}

/**
 * Trame a garder pendant que l'objectif est bouche : tete et buste en place. `cover` (0 bras gauche, 1 bras droit) dit
 * au rendu quelle patte pose le meme geste ; l'autre bras garde sa pose s'il etait bien vu, sinon il est au repos.
 */
function heldFrame(face, reaching) {
  const { pose: _pose, hands: _hands, body, ...rest } = face;
  const frame = { ...rest, blend: {}, lip: 0, lost: true };
  if (reaching) frame.cover = reaching.side;
  if (!body) return frame;
  const kept = [0, 1].map((side) => reaching?.side === side || body[ARM_JOINTS[side][1]][3] >= 0.5);
  frame.body = body.map((p, i) => (ARM_JOINTS.some((joints, side) => !kept[side] && joints.includes(i)) ? [p[0], p[1], p[2], 0] : p));
  const hands = [0, 1].map((side) => (reaching?.side === side ? reaching.hand : (kept[side] && face.hands?.[side]) || null));
  if (hands.some(Boolean)) frame.hands = hands;
  return frame;
}

const SHOULDER_METERS = 0.33; // ecart des epaules dans le repere du modele de pose
/** Ecart des epaules a l'image, en hauteurs d'image. */
function shoulderGap({ body, w, h }) {
  const [l, r] = [body[BODY_JOINT.shoulderL], body[BODY_JOINT.shoulderR]];
  return Math.hypot(((l[0] - r[0]) * w) / h, l[1] - r[1]);
}
/** Part de la carrure de reference (`gap` a l'image) : ecart a l'image et en profondeur, donc ~1 de face comme de profil. */
const shoulderSpan = (face, gap) => Math.hypot(shoulderGap(face) / Math.max(1e-3, gap), (face.body[BODY_JOINT.shoulderL][2] - face.body[BODY_JOINT.shoulderR][2]) / SHOULDER_METERS);

/** Epaules assez dans l'image pour que solveBody en tire un squelette. */
const shouldersInside = (body) => [BODY_JOINT.shoulderL, BODY_JOINT.shoulderR]
  .every((i) => Math.max(-body[i][0], body[i][0] - 1, -body[i][1], body[i][1] - 1) <= DEFAULT_BODY_PARAMS.shoulderOutside);

/** Buste debout tres pres de la camera : un bras dont le poignet n'est pas vu est invente (il tombait sur le ventre), il pend. */
function withoutGuessedArms(face) {
  const hidden = [0, 1].map((side) => !face.hands?.[side] && face.body[ARM_JOINTS[side][1]][3] < 0.5);
  if (!hidden.some(Boolean)) return face;
  return { ...face, body: face.body.map((p, i) => (ARM_JOINTS.some((joints, side) => hidden[side] && joints.includes(i)) ? [p[0], p[1], p[2], 0] : p)) };
}

function shouldersMoved(body, reference) {
  const [l, r] = [BODY_JOINT.shoulderL, BODY_JOINT.shoulderR];
  const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  return Math.max(gap(body[l], reference[l]), gap(body[r], reference[r])) / Math.max(0.05, gap(reference[l], reference[r]));
}

export function createLensCover(options = {}) {
  const p = { ...DEFAULTS, ...options };
  let seen = null; // dernier visage reellement suivi
  let track = []; // [t, hauteur des yeux, hauteur des epaules ou null] recents, en pixels
  let eyes = []; // [t, ecart des yeux] recents
  let hold = null; // { until, decor, clearSince }
  let held = null; // { body, at } : corps du dernier maintien
  let lostAt = null; // debut de l'absence du visage
  let lostDecor = 0; // part du decor visible a ce moment
  let stood = null; // { face, until, covered } : dernier buste credible sans visage
  let shoulders = 0; // dernier ecart des epaules vu avec un visage
  let perEye = 0; // le meme, en ecarts des yeux : il suit la distance de la personne
  let sound = null; // { face, at } : dernier visage au corps credible
  let unsoundSince = null; // debut des epaules inventees avec un visage suivi
  let calledAt = null; // derniere image vue
  let leftover = [false, false]; // main encore geante depuis la fin du maintien : le suivi la garde figee, ce n'est pas un nouveau geste
  let reaching = null; // { side, hand, at } : derniere main vue tout pres de la camera

  function leftByTop() {
    const u = Math.max(seen.u, eyeSpan()); // de profil l'ecart des yeux fond : la moindre montee paraissait grande
    if (seen.cy < p.topEyes * seen.u) return true;
    const last = track.at(-1);
    const from = track.reduce((low, entry) => (entry[1] > low[1] ? entry : low)); // y vers le bas : le point le plus bas de la fenetre
    const risen = from[1] - last[1];
    return risen > p.rise * u && (from[2] === null || last[2] === null || from[2] - last[2] > p.riseBody * risen);
  }

  /** La main est-elle partie sans que le visage revienne ? Compare au moins de decor vu pendant le maintien. */
  function cleared(decor, t) {
    hold.decor = Math.min(hold.decor, decor);
    if (decor < hold.decor + p.decorBack) hold.clearSince = null;
    else hold.clearSince ??= t;
    return hold.clearSince !== null && t - hold.clearSince >= p.clearFor;
  }

  /** Visage suivi, epaules inventees : le dernier corps credible, deplace avec la tete. */
  function withSoundBody(face, t) {
    if (!face.body || !(face.u > 0)) return face;
    if (!perEye || shoulderSpan(face, (perEye * face.u) / face.h) >= (unsoundSince === null ? p.crushed : p.settled)) {
      sound = { face, at: t };
      unsoundSince = null;
      return face;
    }
    unsoundSince ??= t;
    if (!sound || t - unsoundSince > p.bodySettle) return face;
    const [dx, dy] = [(face.cx - sound.face.cx) / face.w, (face.cy - sound.face.cy) / face.h];
    return { ...face, body: sound.face.body.map(([x, y, ...rest]) => [x + dx, y + dy, ...rest]) };
  }

  const eyeSpan = () => Math.max(...eyes.map(([, u]) => u));

  // Juste apres un maintien, une main geante est un fantome (voir ghostRatio) : elle ne rebouche pas l'objectif.
  const isGhost = (ratio, t) => Boolean(held) && t - held.at <= p.ghostFor && ratio > p.ghostRatio;

  function watchHands(hands, face, t) {
    hands?.forEach((hand, side) => {
      const ratio = hand && eyes.length ? handRatio(hand, face, eyeSpan()) : 0;
      if (hand) leftover[side] = ratio >= p.reachRatio && (leftover[side] || Boolean(held && t - held.at <= p.regrip));
      if (ratio >= p.reachRatio && !isGhost(ratio, t) && !leftover[side]) reaching = { side, hand, at: t };
    });
  }

  function withoutGhosts(face, t) {
    if (!face.hands || !held || t - held.at > p.ghostFor || !(face.u > 0)) return face;
    const hands = face.hands.map((hand) => (hand && isGhost(handRatio(hand, face, eyeSpan()), t) ? null : hand));
    const { hands: _hands, ...rest } = face;
    return hands.some(Boolean) ? { ...rest, hands } : rest;
  }

  function keep(t) {
    // Le geste choisi au debut du maintien ne change plus : la main n'est plus visible ensuite.
    if (!hold?.kept) reaching = reaching && t - reaching.at <= p.reachFor ? reaching : null;
    if (hold) hold.kept = true;
    const frame = heldFrame(seen, reaching);
    held = { body: frame.body, at: t };
    const { cover: _cover, ...still } = frame;
    if (still.body) stood = { face: still, until: t + p.bridgeCover, covered: true };
    return { hold: frame, torso: false };
  }

  return {
    reset() {
      stood = null;
      shoulders = 0;
      perEye = 0;
      sound = null;
      unsoundSince = null;
      eyes = [];
      held = null;
      lostAt = null;
      reaching = null;
      leftover = [false, false];
      seen = null;
      track = [];
      hold = null;
    },
    /**
     * Visage suivi sur cette image (`t` en secondes).
     * @returns {object} la trame a dessiner : juste apres un maintien, un corps pas encore retrouve est
     *   remplace par celui qui etait garde
     */
    see(tracked, t) {
      if (tracked.u > 0) eyes = [...eyes.filter(([at]) => t - at <= p.eyesFor), [t, tracked.u]];
      // Visage sans corps au milieu d'un buste debout : invente sur les vetements (mesure : 1 a 3 images d'affilee). Il
      // n'est cru que s'il dure.
      if (stood && !stood.covered && !tracked.body && t <= stood.until) return stood.face;
      const face = withSoundBody(withoutGhosts(tracked, t), t);
      // De profil l'ecart a l'image ne dit plus la carrure : la reference n'est prise que de face, sur un corps credible.
      if (sound?.at === t && Math.abs(face.body[BODY_JOINT.shoulderL][2] - face.body[BODY_JOINT.shoulderR][2]) < SHOULDER_METERS / 3) {
        shoulders = shoulderGap(face);
        const ratio = (shoulders * face.h) / face.u;
        // Moyenne lente : une mesure fausse ne deplace pas la reference.
        perEye = perEye ? perEye + (ratio - perEye) * 0.05 : ratio;
      }
      if (hold) reaching = null;
      watchHands(face.hands, face, t);
      seen = !face.body && held?.body && t - held.at <= p.bodyBack ? { ...face, body: held.body } : face;
      hold = null;
      stood = null;
      lostAt = null;
      calledAt = t;
      track.push([t, face.cy, face.body ? ((face.body[BODY_JOINT.shoulderL][1] + face.body[BODY_JOINT.shoulderR][1]) / 2) * face.h : null]);
      track = track.filter(([at]) => t - at <= p.riseWindow);
      return seen;
    },
    /**
     * Visage non suivi : que faire de cette image ?
     * @param {{ body?: number[][]|null, hands?: (number[][]|null)[]|null, filled: boolean, decor: number }} image `body` : corps du modele de
     *   pose ; `filled` : la difference avec le decor remplit l'image (buste debout ou objectif bouche) ;
     *   `decor` : part du decor encore reconnaissable
     * @param {number} t secondes
     * @returns {{ hold: object|null, torso: boolean }} trame a garder, ou droit de deduire un buste debout
     */
    decide({ body = null, hands = null, filled, decor }, t) {
      if (!seen) return { hold: null, torso: decor >= p.minDecor };
      if (lostAt === null) lostDecor = decor;
      lostAt ??= t;
      const stalled = calledAt === null ? 0 : t - calledAt;
      calledAt = t;
      if (stalled > p.stall) {
        lostAt = Math.min(t, lostAt + stalled);
        if (hold) hold.until += stalled;
      }
      if (!hold) watchHands(hands, seen, t);
      if (leftByTop()) return { hold: null, torso: true };
      if (body && seen.body && shouldersMoved(body, seen.body) <= p.shoulderMove) return { hold: null, torso: false };
      if (hold && filled && cleared(decor, t)) {
        this.reset();
        return { hold: null, torso: true };
      }
      if (filled) hold = { decor, clearSince: null, ...hold, until: t + p.grace };
      if (hold && t <= hold.until) return keep(t);
      const near = reaching && t - reaching.at <= p.reachFor;
      const doubtful = near || t - lostAt <= p.doubtFirst || decor < lostDecor - p.doubtDecor;
      if (!hold && body && seen.body && doubtful && t - lostAt <= (near ? p.doubtReaching : p.doubt)) return keep(t);
      hold = null;
      return { hold: null, torso: false };
    },
    /**
     * Visage non suivi et rien a garder : la trame dont le corps est credible.
     * @param {object|null} face trame du suivi, dont les epaules peuvent etre inventees
     * @param {object|null} fallback meme trame avec le buste deduit de la silhouette, si elle en donne un
     * @returns {object|null}
     */
    standing(face, fallback, t) {
      const credible = Boolean(face?.body) && shouldersInside(face.body) && (!shoulders || shoulderSpan(face, shoulders) >= p.crushed);
      const chosen = credible ? withoutGuessedArms(face) : fallback;
      if (chosen) {
        // Skin lance debout, aucun visage encore vu : la silhouette donne la premiere reference.
        if (!shoulders && !credible) shoulders = shoulderGap(chosen);
        stood = { face: chosen, until: t + p.bridge };
        return chosen;
      }
      if (stood && t <= stood.until) return stood.face;
      if (!face?.body) return face;
      const { body: _body, ...rest } = face;
      return rest;
    }
  };
}
