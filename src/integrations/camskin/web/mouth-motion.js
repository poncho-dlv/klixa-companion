// Bouche qui parle : en parole rapide les levres ne se referment presque pas entre deux syllabes, et le suivi lisse encore
// ces variations. Reprise telle quelle, la machoire du modele restait ouverte aux trois quarts sans bouger ; il fallait
// articuler largement. Les variations rapides sont donc amplifiees autour de l'ouverture moyenne, selon leur ampleur chez
// CETTE personne ; une bouche tenue ouverte ou fermee n'est pas modifiee. Module pur (teste sous Node).

const MEAN_TAU = 0.2; // s : ouverture moyenne, a peu pres la duree d'une syllabe
const SWING_UP = 0.03; // s : ampleur des variations, suivie vite quand elle monte, lentement ensuite
const SWING_DOWN = 0.7;
const SWING_WANTED = 0.3; // ampleur visee (part de l'ouverture maximale)
const GAIN_MAX = 4;
// Ampleur sous laquelle c'est le bruit du suivi, et a partir de laquelle la personne parle.
const TALKING = [0.012, 0.04];
const MEAN_KEPT = 0.65; // en parole, part gardee de l'ouverture moyenne : la bouche se referme entre deux syllabes
const KNEE = 0.6; // au-dela, l'ouverture approche de son maximum sans s'y bloquer

const follow = (from, to, dt, tau) => from + (to - from) * (1 - Math.exp(-dt / tau));

/** @returns {{ step(open: number, dt: number): number }} `open` : ouverture mesuree (0 fermee, ~1 grande ouverte) ; rend 0..1 */
export function createMouthMotion() {
  let mean = 0;
  let swing = 0;
  return {
    step(open, dt) {
      mean = follow(mean, open, dt, MEAN_TAU);
      const offset = open - mean;
      swing = follow(swing, Math.abs(offset), dt, Math.abs(offset) > swing ? SWING_UP : SWING_DOWN);
      const talking = Math.min(1, Math.max(0, (swing - TALKING[0]) / (TALKING[1] - TALKING[0])));
      const gain = 1 + (Math.min(GAIN_MAX, Math.max(1, SWING_WANTED / Math.max(swing, 1e-6))) - 1) * talking;
      // Levres fermees : la bouche du modele l'est aussi, quelle que soit la moyenne.
      const out = Math.max(0, mean * (1 - (1 - MEAN_KEPT) * talking) + offset * gain) * Math.min(1, open / 0.05);
      return out <= KNEE ? out : KNEE + (1 - KNEE) * (1 - Math.exp(-(out - KNEE) / (1 - KNEE)));
    }
  };
}
