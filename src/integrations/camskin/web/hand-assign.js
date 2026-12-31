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
const CROSS = { elbowVisibility: 0.3, ownBend: 0, otherBend: 0.5, reach: [0.45, 1.3], minPalm: 0.08 };

/** Vrai si deux mains (points) n'en sont qu'une, detectee deux fois. */
function sameHand(a, b, scale) {
  const near = (i) => !a[i] || !b[i] || Math.hypot(a[i][0] - b[i][0], a[i][1] - b[i][1]) < SAME_HAND * scale;
  return near(0) && near(9);
}

// Fausse main (voir isGhost), en largeurs d'epaules ; reglee sur 14 videos, dont aucune vraie main n'est dans ce cas.
const GHOST = { face: 0.65, wrist: 0.8, visibility: 0.2, owned: 0.4, chest: 1.1, below: 1.02, palm: 0.45, close: 0.6, small: 0.29, apart: 0.6 };

/**
 * Main inventee sur un visage (menton, barbe) : elle est contre le visage alors que le modele du corps ne voit
 * aucun poignet et les situe tous les deux loin de la. Une vraie main au visage est vue par les deux modeles.
 */
function isGhost(lm, points, aspect, others = []) {
  if (!points || points[BODY_JOINT.nose][3] < HAND_ANCHOR_VISIBILITY) return false;
  const [left, right] = [points[BODY_JOINT.shoulderL], points[BODY_JOINT.shoulderR]];
  if (left[3] < HAND_ANCHOR_VISIBILITY || right[3] < HAND_ANCHOR_VISIBILITY) return false;
  const far = (a, b) => Math.hypot((a[0] - b[0]) * aspect, a[1] - b[1]);
  const span = far(left, right);
  // Col, cordon, fermeture : une main inventee aussi sur le haut du buste, quand le corps range les deux poignets sous
  // l'image. Une main qui vient vers l'objectif est dans ce cas, mais grande : elle est gardee.
  const palm = far(lm[9] ?? lm[0], lm[0]) / Math.max(1e-3, span);
  if (palm > GHOST.close) return false;
  // Petite main loin des deux poignets, ou qu'elle soit : objet du decor, pli de vetement. Mesure en direct : tenue 6 s
  // a cote d'une epaule. Une vraie main vue de face fait au moins 0,3 ; plus petite, un des poignets est contre elle.
  if (palm < GHOST.small && [BODY_JOINT.wristL, BODY_JOINT.wristR].every((joint) => far(lm[0], points[joint]) > GHOST.apart * span)) return true;
  const bothBelow = palm < GHOST.palm && [BODY_JOINT.wristL, BODY_JOINT.wristR].every((joint) => points[joint][1] > GHOST.below);
  if (far(lm[9] ?? lm[0], points[BODY_JOINT.nose]) > (bothBelow ? GHOST.chest : GHOST.face) * span) return false;
  // Un poignet bien vu qui porte deja une autre main ne prouve rien pour celle-ci.
  const taken = (joint) => points[joint][3] >= HAND_ANCHOR_VISIBILITY && others.some((other) => far(other[0], points[joint]) < GHOST.owned * span && far(other[0], points[joint]) < far(lm[0], points[joint]));
  return [BODY_JOINT.wristL, BODY_JOINT.wristR].every((joint) => taken(joint) || (points[joint][3] < GHOST.visibility && far(lm[0], points[joint]) > GHOST.wrist * span));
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

// Main detectee deux fois (voir isDouble) et poignet a moitie cache (voir clearWrist), en largeurs d'epaules.
const DOUBLE = { overlap: 0.35, away: 0.5 };
const HALF_SEEN = { visibility: 0.25, near: 0.35, ratio: 2 };

/**
 * Bras croises : la seule main visible est souvent detectee deux fois, une par cote, et les deux bras la prenaient. Deux
 * vraies mains jointes ont chacune leur poignet pres d'elle ; ici le corps situe un des poignets loin des deux.
 */
function isDouble(lm, other, points, aspect) {
  if (!points || points[BODY_JOINT.shoulderL][3] < HAND_ANCHOR_VISIBILITY || points[BODY_JOINT.shoulderR][3] < HAND_ANCHOR_VISIBILITY) return false;
  const far = (a, b) => Math.hypot((a[0] - b[0]) * aspect, a[1] - b[1]) / Math.max(1e-3, Math.hypot((points[BODY_JOINT.shoulderL][0] - points[BODY_JOINT.shoulderR][0]) * aspect, points[BODY_JOINT.shoulderL][1] - points[BODY_JOINT.shoulderR][1]));
  const palm = (hand) => far(hand[0], hand[9] ?? hand[0]);
  if (far(lm[9] ?? lm[0], other[9] ?? other[0]) > DOUBLE.overlap || palm(lm) > palm(other)) return false;
  return [BODY_JOINT.wristL, BODY_JOINT.wristR].some((joint) => Math.min(far(lm[0], points[joint]), far(other[0], points[joint])) > DOUBLE.away);
}

/** Bras dont le poignet, meme a moitie cache, est nettement plus pres de la main que l'autre ; -1 sinon. */
function clearWrist(lm, points, aspect) {
  if (!points) return -1;
  const [left, right] = [points[BODY_JOINT.shoulderL], points[BODY_JOINT.shoulderR]];
  const wrists = [points[BODY_JOINT.wristL], points[BODY_JOINT.wristR]];
  if (left[3] < HAND_ANCHOR_VISIBILITY || right[3] < HAND_ANCHOR_VISIBILITY || wrists.some((w) => w[3] < HALF_SEEN.visibility)) return -1;
  const span = Math.max(1e-3, Math.hypot((left[0] - right[0]) * aspect, left[1] - right[1]));
  const gaps = wrists.map((w) => Math.hypot((w[0] - lm[0][0]) * aspect, w[1] - lm[0][1]) / span);
  const best = gaps[0] < gaps[1] ? 0 : 1;
  return gaps[best] < HALF_SEEN.near && gaps[1 - best] > HALF_SEEN.ratio * gaps[best] && gaps[1 - best] > DOUBLE.away ? best : -1;
}

/**
 * Attribue chaque main detectee a un bras : [main gauche, main droite] de la personne (points de la
 * main, ou null). Dans l'ordre :
 *  1. le poignet du corps le plus proche, s'il est bien vu : c'est la seule preuve directe ;
 *     (a moitie cache, il compte encore s'il est nettement plus proche que l'autre) ;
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
  const distinct = hands.filter((hand, i) => !isGhost(hand.lm, points, aspect, hands.filter((other) => other !== hand).map((other) => other.lm)) && !hands.slice(0, i).some((other) => sameHand(hand.lm, other.lm, scale)));
  const single = distinct.filter((hand, i) => !distinct.some((other, j) => j !== i && isDouble(hand.lm, other.lm, points, aspect) && (j < i || !isDouble(other.lm, hand.lm, points, aspect))));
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
  let pending = pass(single, (hand) => nearest(hand, wrists, wristMatch * scale));
  pending = pass(pending, (hand) => clearWrist(hand.lm, points, aspect));
  pending = pass(pending, (hand) => crossedArm(hand.lm, points, aspect));
  pending = pass(pending, (hand) => nearest(hand, previous, HAND_KEEP * scale));
  // Epaule la plus proche a l'horizontale : une main reste en general du cote de son bras.
  pending = pass(pending, (hand) => nearest({ lm: [[hand.lm[0][0], 0]] }, shoulders.map((s) => (s ? [s[0], 0] : null)), Infinity));
  pass(pending, (hand) => (slots[hand.side] ? 1 - hand.side : hand.side));
  return slots;
}
