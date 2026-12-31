// Visage au repos : MediaPipe ne rend pas zero pour un visage neutre (sourcils « fronces » a 30-55 % chez certaines
// personnes, yeux « plisses »...). Sans correction, le skin garde l'air fache en permanence. Le repos de CHAQUE
// personne est donc appris pendant qu'elle est a l'image, puis retire. Module pur (teste sous Node).

// Expressions corrigees et repos maximal retenu : au-dela, c'est une vraie expression, meme tenue longtemps.
// Ni la machoire (ecart des levres mesure a part), ni le regard (son zero est le regard droit).
const REST_MAX = {
  browDown: 0.55, eyeSquint: 0.55, eyeBlink: 0.25, browInnerUp: 0.3, browOuterUp: 0.3, eyeWide: 0.2, cheekSquint: 0.3,
  mouthPress: 0.45, mouthShrugLower: 0.45, mouthShrugUpper: 0.2, mouthRollLower: 0.2, mouthRollUpper: 0.2,
  mouthFrown: 0.3, mouthDimple: 0.2, mouthSmile: 0.2, mouthPucker: 0.3, noseSneer: 0.2
};
// Le repos suit la valeur sous laquelle l'expression se trouve cette part du temps : une expression passagere pese peu.
const SHARE = 0.35;
// Vitesse de suivi (par seconde) : rapide au debut, puis lente pour qu'un sourire tenu ne devienne pas le repos.
const SETTLE_SECONDS = 2;
const SETTLE_SPEED = 0.8;
const SPEED = 0.04;

const maxOf = (name) => REST_MAX[name.replace(/(Left|Right)$/, '')] ?? 0;

/** Apprend le repos d'un visage. `update(blend, dt)` rend les expressions corrigees (0..1), `reset()` l'oublie. */
export function createExpressionRest() {
  let rest = {};
  let seconds = 0;
  return {
    /** @param {Record<string, number>} blend expressions lues @param {number} dt secondes @returns {Record<string, number>} */
    update(blend, dt) {
      const speed = seconds < SETTLE_SECONDS ? SETTLE_SPEED : SPEED;
      seconds += dt;
      const out = {};
      for (const [name, value] of Object.entries(blend)) {
        const max = maxOf(name);
        if (!max) {
          out[name] = value;
          continue;
        }
        const old = rest[name] ?? 0;
        const step = value > old ? Math.min(value - old, speed * SHARE * dt) : Math.max(value - old, -speed * (1 - SHARE) * dt);
        rest[name] = Math.min(max, old + step);
        out[name] = Math.max(0, value - rest[name]) / (1 - rest[name]);
      }
      return out;
    },
    reset() {
      rest = {};
      seconds = 0;
    }
  };
}
