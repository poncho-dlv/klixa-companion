// Maintien d'une main quand son suivi decroche. Le modele des mains perd souvent une main immobile
// (bras croises, main a moitie cachee) : mesure sur une vraie webcam, 26 apparitions / disparitions
// en 10 s pour une pose tenue. Sans maintien, le bras du skin retombe au repos puis revient, a chaque
// fois. La main garde donc sa derniere position, rapportee aux epaules (elle suit le buste), jusqu'a
// ce que le suivi la retrouve, que le corps montre que le bras a bouge, ou qu'un delai soit ecoule.
// Module pur (teste sous Node).
import { BODY_JOINT, bodyScale } from './body-rig.js';

const DEFAULTS = {
  // Duree maximale du maintien (s).
  seconds: 2,
  // Une main a peine apparue peut etre inventee : elle n'est tenue que selon le temps ou elle a ete suivie
  // (`first` s, plus `perTracked` s par seconde de suivi). Tenue 2 s, une fausse main d'une image levait un bras.
  first: 0.12,
  perTracked: 2,
  // Retrouvee apres plus de `gap` s sans suivi et a plus de `jump` de sa place : c'est une autre main, a croire de nouveau.
  gap: 0.15,
  jump: 0.12,
  // Visibilite minimale d'un point du corps pour qu'il serve de preuve.
  visibility: 0.5,
  // Le poignet du corps, bien vu, a cette distance de la main maintenue : le bras est ailleurs.
  wristFar: 0.15,
  // Le coude, bien vu avant et maintenant, s'est deplace d'autant (par rapport aux epaules).
  elbowMove: 0.08
};

const SIDE = [
  { wrist: BODY_JOINT.wristL, elbow: BODY_JOINT.elbowL },
  { wrist: BODY_JOINT.wristR, elbow: BODY_JOINT.elbowR }
];

/**
 * @param {Partial<typeof DEFAULTS>} [options]
 */
export function createHandHold(options = {}) {
  const p = { ...DEFAULTS, ...options };
  // Par bras : dernier poignet suivi, repere des epaules et coude a ce moment, echeance du maintien.
  const held = [null, null];

  const seen = (points, joint) => Boolean(points) && points[joint][3] >= p.visibility;
  const shoulderMid = (points) => (seen(points, BODY_JOINT.shoulderL) && seen(points, BODY_JOINT.shoulderR)
    ? [(points[BODY_JOINT.shoulderL][0] + points[BODY_JOINT.shoulderR][0]) / 2, (points[BODY_JOINT.shoulderL][1] + points[BODY_JOINT.shoulderR][1]) / 2]
    : null);
  const shiftOf = (entry, points) => {
    const mid = shoulderMid(points);
    return entry.mid && mid ? [mid[0] - entry.mid[0], mid[1] - entry.mid[1]] : [0, 0];
  };

  return {
    /** La main du bras `slot` vient d'etre suivie : `wrist` = [x, y] de son poignet. */
    track(slot, wrist, points, time) {
      const mid = shoulderMid(points);
      const elbow = seen(points, SIDE[slot].elbow) && mid ? [points[SIDE[slot].elbow][0] - mid[0], points[SIDE[slot].elbow][1] - mid[1]] : null;
      const last = held[slot];
      const back = last && time - last.at > p.gap ? this.wrist(slot, points) : null;
      const other = back && Math.hypot(wrist[0] - back[0], wrist[1] - back[1]) > p.jump * bodyScale(points);
      const since = last && !other ? last.since : time;
      held[slot] = { wrist: [wrist[0], wrist[1]], mid, elbow, since, at: time, until: time + Math.min(p.seconds, p.first + p.perTracked * (time - since)) };
    },
    /**
     * La main du bras `slot` n'est plus suivie : faut-il la maintenir ? Non si rien n'a ete suivi, si le
     * delai est ecoule, ou si le corps montre que le bras a bouge. Un refus oublie la main.
     */
    keeps(slot, points, time) {
      const entry = held[slot];
      if (!entry) return false;
      const shift = shiftOf(entry, points);
      const at = [entry.wrist[0] + shift[0], entry.wrist[1] + shift[1]];
      let moved = time > entry.until;
      const wrist = SIDE[slot].wrist;
      if (!moved && seen(points, wrist)) moved = Math.hypot(points[wrist][0] - at[0], points[wrist][1] - at[1]) > p.wristFar * bodyScale(points);
      const mid = shoulderMid(points);
      if (!moved && entry.elbow && mid && seen(points, SIDE[slot].elbow)) {
        const elbow = points[SIDE[slot].elbow];
        moved = Math.hypot(elbow[0] - mid[0] - entry.elbow[0], elbow[1] - mid[1] - entry.elbow[1]) > p.elbowMove * bodyScale(points);
      }
      if (moved) held[slot] = null;
      return !moved;
    },
    /** Oublie la main du bras `slot` (elle vient d'etre reconnue comme celle de l'autre bras). */
    release(slot) {
      held[slot] = null;
    },
    /** Vrai si la main du bras `slot` est tenue en memoire (suivie ou maintenue). */
    has(slot) {
      return Boolean(held[slot]);
    },
    /** Deplacement [dx, dy] a appliquer a la main maintenue : celui des epaules depuis le dernier suivi. */
    shift(slot, points) {
      return held[slot] ? shiftOf(held[slot], points) : [0, 0];
    },
    /** Poignet [x, y] de la main maintenue, a sa position actuelle, ou null. */
    wrist(slot, points) {
      const entry = held[slot];
      if (!entry) return null;
      const shift = shiftOf(entry, points);
      return [entry.wrist[0] + shift[0], entry.wrist[1] + shift[1]];
    },
    reset() {
      held[0] = null;
      held[1] = null;
    }
  };
}
