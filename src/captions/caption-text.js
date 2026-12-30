// Mise au propre du texte reconnu avant affichage (pur) : les hésitations sont retirées, et une
// phrase coupée en deux par le plafond de durée ne prend ni point au milieu ni majuscule à la reprise.

// Hésitations que les modèles écrivent telles quelles, dans les langues de Klixa. Pas « eh » ni
// « ben », qui sont des mots (« eh bien », « ben oui »).
const FILLER = /^(?:e+u+h+|h+e+u+|u+h+|u+m+|h+u+m+|h+m+|m{2,}h?|m+hm+|ä+h+m*|e+h+m+)$/iu;
const EDGE_PUNCTUATION = /^[\s,;:.…-]+|[\s,;:-]+$/gu;

function isFiller(word) {
  return FILLER.test(word.replace(/[^\p{L}]/gu, ''));
}

/**
 * @param {string} text texte sorti du modèle
 * @param {object} [options]
 * @param {boolean} [options.continues] la prise de parole continue dans le segment suivant (coupe forcée)
 * @param {boolean} [options.continuation] ce texte est la suite d'une coupe forcée
 * @returns {string} texte à afficher, vide s'il ne reste rien à dire
 */
export function cleanCaptionText(text, { continues = false, continuation = false } = {}) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const kept = [];
  for (const word of words) {
    if (!isFiller(word)) {
      kept.push(word);
      continue;
    }
    // La ponctuation de fin portée par l'hésitation (« euh... », « euh. ») revient au mot d'avant.
    const mark = word.match(/(\.{3}|…|[.?!])\W*$/u)?.[1];
    if (mark && kept.length && !/[.?!…]$/u.test(kept.at(-1))) kept[kept.length - 1] = kept.at(-1).replace(/[,;:]+$/u, '') + mark;
  }
  let cleaned = kept.join(' ').replace(EDGE_PUNCTUATION, '');
  // Un texte réduit à une lettre est un mot avalé (« U » pour « Uh »), jamais une phrase.
  if (cleaned.replace(/[^\p{L}\p{N}]/gu, '').length <= 1) return '';
  // Coupe forcée au milieu d'une phrase : le point ajouté par le modèle n'en est pas un.
  if (continues) cleaned = cleaned.replace(/(?<!\.)\.$/u, '');
  if (!continuation) cleaned = cleaned.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
  return cleaned;
}
