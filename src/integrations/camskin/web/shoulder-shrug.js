// Haussement d'epaules : les deux epaules montent vers les oreilles sans que les bras se levent. Mesure en largeurs
// d'epaules de la personne et comparee a SA position habituelle, apprise en continu (un cou long ou court ne compte pas).
// Module pur (teste sous Node) ; les clavicules sont posees dans avatar3d.js.

// Tete baissee : les oreilles descendent aussi. Part retiree par degre de tangage (mesure sur une vraie webcam, assis et
// debout : 0,005 a 0,008), puis mesure abandonnee quand la tete penche ou que le buste se tourne trop.
const PER_PITCH = 0.0065;
const PITCH_TRUST = [22, 38];
const TURN_TRUST = [0.35, 0.7]; // rad
// Hochement de tete : l'ecart au tangage habituel (degres) rend la mesure douteuse, meme corrigee.
const NOD_TRUST = [6, 12];
const NOD_TAU = 1;
// Sous cet ecart, c'est le bruit du suivi ou une respiration. Un haussement franc fait ~0,1, un petit 0,035 : le modele de
// pose les sous-estime (il lisse les epaules), d'ou le gain, borne a `MOST`.
const DEAD_ZONE = 0.008;
const GAIN = 5;
// Mains en mouvement devant soi : elles font bouger les epaules lues, un petit haussement n'y est plus lisible.
const BUSY_GAIN = 2.5;
const MOST = 0.24;
// Haussements enchaines (deux ou trois par seconde) : le modele de pose ne rend plus que ~0,02. Leur variation breve est
// amplifiee a part, seulement quand le cou raccourcit et que les epaules montent en meme temps.
const QUICK_TAU = 0.35;
const QUICK_DEAD = 0.003;
const QUICK_GAIN = 10;
// Position habituelle : celle ou les epaules sont BASSES, donc le haut des mesures recentes. Une moyenne y melait les gestes
// d'avant (mains levees, tete penchee) et un haussement passait inapercu. Suivie vite vers le haut, lentement vers le bas.
const LEARN_UP = 0.25;
const LEARN_DOWN = 2.5;
// La personne approche, recule ou se tourne : sa carrure a l'image change (part) et les reperes sont a reprendre. Montee trop
// grande pour des epaules : meme chose.
const RESIZED = 0.05;
const SIZE_TAU = 0.6;
const TOO_MUCH = 0.2;

const ramp = (lo, hi, v) => Math.min(1, Math.max(0, (v - lo) / (hi - lo)));

/**
 * @returns {{ reset(): void, step(measure: { neck: number|null, height: number|null, width: number, pitchDeg: number, turn: number, busy?: boolean }, dt: number): number }}
 *   `neck` : hauteur des oreilles au-dessus des epaules (largeurs d'epaules), null si inconnue ; `height` : hauteur des epaules
 *   a l'image (meme unite) ; `width` : carrure a l'image ; `pitchDeg` : tete
 *   levee > 0 ; `turn` : rotation du buste (rad) ; `busy` : une main est suivie. Rend la montee des epaules a donner au modele, en largeurs d'epaules (0 au repos).
 */
export function createShoulderShrug() {
  let usual = null;
  let rest = null; // hauteur des epaules au repos : la plus basse des dernieres secondes
  let pitch = null;
  let size = null;
  let mean = null; // moyennes breves du cou et de la hauteur des epaules
  return {
    reset() { usual = null; rest = null; pitch = null; size = null; mean = null; },
    step({ neck, height, width, pitchDeg, turn, busy = false }, dt) {
      if (!Number.isFinite(neck) || !Number.isFinite(height)) return 0;
      pitch = pitch === null ? pitchDeg : pitch + (pitchDeg - pitch) * (1 - Math.exp(-dt / NOD_TAU));
      const trust = (1 - ramp(...PITCH_TRUST, Math.abs(pitchDeg))) * (1 - ramp(...TURN_TRUST, Math.abs(turn))) * (1 - ramp(...NOD_TRUST, Math.abs(pitchDeg - pitch)));
      const level = neck - PER_PITCH * pitchDeg;
      usual ??= level;
      rest ??= height;
      size = size === null ? width : size + (width - size) * (1 - Math.exp(-dt / SIZE_TAU));
      // Le cou raccourcit ET les epaules montent : une tete qui descend, ou tout le corps qui se redresse, n'en est pas un.
      const raised = Math.min(usual - level, height - rest);
      const moved = Math.abs(width / size - 1) > RESIZED || raised > TOO_MUCH;
      const down = moved ? LEARN_UP : LEARN_DOWN;
      if (trust > 0.5) usual += (level - usual) * (1 - Math.exp(-dt / (level > usual ? LEARN_UP : down)));
      rest += (height - rest) * (1 - Math.exp(-dt / (height < rest ? LEARN_UP : down)));
      mean = mean && !moved ? [mean[0] + (level - mean[0]) * (1 - Math.exp(-dt / QUICK_TAU)), mean[1] + (height - mean[1]) * (1 - Math.exp(-dt / QUICK_TAU))] : [level, height];
      if (moved) return 0;
      const quick = busy ? 0 : Math.max(0, Math.min(mean[0] - level, height - mean[1]) - QUICK_DEAD) * QUICK_GAIN;
      return Math.min(MOST, Math.max(0, raised - DEAD_ZONE) * (busy ? BUSY_GAIN : GAIN) + quick) * trust;
    }
  };
}
