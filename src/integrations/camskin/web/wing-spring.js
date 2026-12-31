// Inertie des ailes : elles suivent le buste avec un temps de retard et se balancent un peu avant de se poser, comme les
// os a ressort des avatars VRM. Module pur (teste sous Node) ; les os sont poses dans avatar3d.js.
// Chaque ressort suit la POSITION du buste, jamais son acceleration : deriver deux fois un suivi de webcam ne donnerait
// que du tremblement.

const STEP = 1 / 120; // s : pas fixe, le balancement ne depend pas du nombre d'images par seconde
const STIFFNESS = 9; // rad/s : environ 0,7 s par balancement
const DAMPING = 0.45; // 1 = revient sans depasser
const MAX_SWING = 0.4; // rad
const LONG_GAP = 0.5; // s sans image : le buste a pu changer de place, les ailes repartent posees
// Direction moyenne d'une aile deployee : vers l'exterieur et vers le haut.
const TILT = Math.SQRT1_2;

/**
 * @returns {{ reset(): void, step(anchor: { x: number, y: number, roll: number }, dt: number): number[] }}
 *   `anchor` : place du buste en longueurs d'aile et inclinaison (radians). Rend l'angle a ajouter a l'aile gauche puis
 *   droite, positif quand l'aile monte.
 */
export function createWingSpring() {
  let state = null;
  return {
    reset() { state = null; },
    step(anchor, dt) {
      const target = [anchor.x, anchor.y, anchor.roll];
      if (!state || dt > LONG_GAP) state = { at: [...target], speed: [0, 0, 0], rest: 0 };
      state.rest += dt;
      for (; state.rest >= STEP; state.rest -= STEP) {
        target.forEach((goal, i) => {
          state.speed[i] += ((goal - state.at[i]) * STIFFNESS * STIFFNESS - 2 * DAMPING * STIFFNESS * state.speed[i]) * STEP;
          state.at[i] += state.speed[i] * STEP;
        });
      }
      const [x, y, roll] = state.at.map((c, i) => c - target[i]);
      // Borne douce : un grand geste ne fait pas buter l'aile net.
      return [1, -1].map((side) => MAX_SWING * Math.tanh(((y - side * x) * TILT + side * roll) / MAX_SWING));
    }
  };
}
