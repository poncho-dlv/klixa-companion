// Attribution des mains detectees aux bras du squelette. Module pur (teste sous Node).
// Les distances sont en fraction de l'image pour une personne de taille de reference (voir bodyScale).
import { BODY_JOINT, bodyScale } from './body-rig.js';

// Une main detectee est rattachee au poignet du corps le plus proche, a moins de cette distance (fraction de l'image).
const HAND_MATCH = 0.15;
// Une main deja attribuee a un bras y reste tant qu'elle se retrouve a moins de cette distance de sa
// position precedente (fraction de l'image).
const HAND_KEEP = 0.12;
// Visibilite minimale d'un point du corps pour servir de repere a l'attribution d'une main.
const HAND_ANCHOR_VISIBILITY = 0.5;
// Deux detections dont le poignet ET la paume tombent a moins de cette distance sont la meme main.
const SAME_HAND = 0.04;
// Veto anatomique (voir crossedArm). Regle sur de vraies videos : aucune erreur sur les 961 mains dont le
// poignet du corps, bien vu, donnait la reponse.
const CROSS = { elbowVisibility: 0.3, ownBend: 0, otherBend: 0.5, reach: [0.45, 1.1], minPalm: 0.08 };

/** Vrai si deux mains (points) n'en sont qu'une, detectee deux fois. */
function sameHand(a, b, scale) {
  const near = (i) => !a[i] || !b[i] || Math.hypot(a[i][0] - b[i][0], a[i][1] - b[i][1]) < SAME_HAND * scale;
  return near(0) && near(9);
}

// Fausse main (voir isGhost), en largeurs d'epaules ; reglee sur 14 videos, dont aucune vraie main n'est dans ce cas.
const GHOST = { face: 0.65, wrist: 0.8, visibility: 0.2 };

/**
 * Main inventee sur un visage (menton, barbe) : elle est contre le visage alors que le modele du corps ne voit
 * aucun poignet et les situe tous les deux loin de la. Une vraie main au visage est vue par les deux modeles.
 */
function isGhost(lm, points, aspect) {
  if (!points || points[BODY_JOINT.nose][3] < HAND_ANCHOR_VISIBILITY) return false;
  const [left, right] = [points[BODY_JOINT.shoulderL], points[BODY_JOINT.shoulderR]];
  if (left[3] < HAND_ANCHOR_VISIBILITY || right[3] < HAND_ANCHOR_VISIBILITY) return false;
  const far = (a, b) => Math.hypot((a[0] - b[0]) * aspect, a[1] - b[1]);
  const span = far(left, right);
  if (far(lm[9] ?? lm[0], points[BODY_JOINT.nose]) > GHOST.face * span) return false;
  return [BODY_JOINT.wristL, BODY_JOINT.wristR].every((joint) => points[joint][3] < GHOST.visibility && far(lm[0], points[joint]) > GHOST.wrist * span);
}

/**
 * Bras croises : la main est du cote de l'epaule opposee, donc la regle « epaule la plus proche » la donne au
 * mauvais bras. Une main ne se replie pas a l'envers sur son avant-bras : si c'est ce que donnerait le bras
 * proche, et que l'autre bras l'atteint dans l'axe, elle est a l'autre.
 * @returns {number} le bras oppose (0 ou 1), ou -1 si rien ne contredit le bras proche
 */
function crossedArm(lm, points, aspect) {
  if (!points || !lm[9]) return -1;
  const elbows = [points[BODY_JOINT.elbowL], points[BODY_JOINT.elbowR]];
  const shoulders = [points[BODY_JOINT.shoulderL], points[BODY_JOINT.shoulderR]];
  if (elbows.some((e) => e[3] < CROSS.elbowVisibility) || shoulders.some((s) => s[3] < HAND_ANCHOR_VISIBILITY)) return -1;
  const span = Math.hypot((shoulders[0][0] - shoulders[1][0]) * aspect, shoulders[0][1] - shoulders[1][1]);
  const palm = [(lm[9][0] - lm[0][0]) * aspect, lm[9][1] - lm[0][1]];
  const palmLength = Math.hypot(...palm);
  if (palmLength < CROSS.minPalm * span || !(span > 0)) return -1;
  const near = Math.abs(lm[0][0] - shoulders[0][0]) < Math.abs(lm[0][0] - shoulders[1][0]) ? 0 : 1;
  const [own, other] = [elbows[near], elbows[1 - near]].map((elbow) => {
    const fore = [(lm[0][0] - elbow[0]) * aspect, lm[0][1] - elbow[1]];
    const reach = Math.hypot(...fore);
    return { bend: (fore[0] * palm[0] + fore[1] * palm[1]) / Math.max(1e-6, reach * palmLength), reach: reach / span };
  });
  const crossed = own.bend < CROSS.ownBend && other.bend > CROSS.otherBend && other.reach > CROSS.reach[0] && other.reach < CROSS.reach[1];
  return crossed ? 1 - near : -1;
}

/**
 * Attribue chaque main detectee a un bras : [main gauche, main droite] de la personne (points de la
 * main, ou null). Dans l'ordre :
 *  1. le poignet du corps le plus proche, s'il est bien vu : c'est la seule preuve directe ;
 *  2. l'autre bras, si celui du cote de la main est anatomiquement impossible (bras croises) ;
 *  3. le bras qui portait la main a la mesure precedente (continuite) ;
 *  4. l'epaule la plus proche, si elles sont vues ;
 *  5. le cote annonce par le modele des mains.
 * Mesures sur une vraie webcam. Sans la continuite, une main immobile au bord de l'image changeait de
 * bras 145 fois en 10 s : le poignet du corps, cache donc invente, sautait d'un cote a l'autre (d'ou
 * l'exigence « bien vu »). Avec la continuite en premier, une erreur d'attribution restait collee :
 * les deux mains sont restees echangees 3,5 s alors que les deux poignets etaient bien vus.
 * @param {{ lm: number[][], side: number }[]} hands mains detectees (`side` : 0 gauche, 1 droite)
 * @param {number[][]|null} points points du corps (voir body-rig.js), ou null
 * @param {(number[]|null)[]} previous poignet [x, y] de chaque bras a la mesure precedente
 * @param {number} [wristMatch] distance maximale au poignet du corps (fraction de l'image)
 * @param {number} [aspect] largeur / hauteur de l'image
 * @returns {(number[][]|null)[]}
 */
export function assignHands(hands, points, previous, wristMatch = HAND_MATCH, aspect = 16 / 9) {
  const slots = [null, null];
  const scale = bodyScale(points);
  const distinct = hands.filter((hand, i) => !isGhost(hand.lm, points, aspect) && !hands.slice(0, i).some((other) => sameHand(hand.lm, other.lm, scale)));
  const far = (hand, target) => Math.hypot(target[0] - hand.lm[0][0], target[1] - hand.lm[0][1]);
  const seen = (joint) => Boolean(points) && points[joint][3] >= HAND_ANCHOR_VISIBILITY;
  // Bras libre le plus proche d'une des `targets` ([gauche, droite], null = pas de repere), sous `limit`.
  const nearest = (hand, targets, limit) => {
    let best = -1;
    let bestDistance = limit;
    targets.forEach((target, slot) => {
      if (!target || slots[slot]) return;
      const distance = far(hand, target);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = slot;
      }
    });
    return best;
  };
  const wrists = [BODY_JOINT.wristL, BODY_JOINT.wristR].map((joint) => (seen(joint) ? points[joint] : null));
  const shoulders = seen(BODY_JOINT.shoulderL) && seen(BODY_JOINT.shoulderR)
    ? [points[BODY_JOINT.shoulderL], points[BODY_JOINT.shoulderR]]
    : [null, null];
  // Chaque passe sert les mains qu'elle sait placer et laisse les autres a la suivante.
  const pass = (pending, choose) => pending.filter((hand) => {
    const slot = choose(hand);
    if (slot < 0 || slots[slot]) return true;
    slots[slot] = hand.lm;
    return false;
  });
  let pending = pass(distinct, (hand) => nearest(hand, wrists, wristMatch * scale));
  pending = pass(pending, (hand) => crossedArm(hand.lm, points, aspect));
  pending = pass(pending, (hand) => nearest(hand, previous, HAND_KEEP * scale));
  // Epaule la plus proche a l'horizontale : une main reste en general du cote de son bras.
  pending = pass(pending, (hand) => nearest({ lm: [[hand.lm[0][0], 0]] }, shoulders.map((s) => (s ? [s[0], 0] : null)), Infinity));
  pass(pending, (hand) => (slots[hand.side] ? 1 - hand.side : hand.side));
  return slots;
}
