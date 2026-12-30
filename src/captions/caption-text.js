// Mise au propre du texte reconnu avant affichage (pur) : un texte qui n'est qu'une hésitation
// (« Uh », « Euh... ») n'est pas affiché, et une phrase coupée en deux par le plafond de durée ne
// prend ni point au milieu ni majuscule à la reprise.
// Les hésitations au milieu d'une phrase sont gardées (décision de Poncho, 2026-12-30) : c'est la
// façon de parler du streamer, et les retirer risquerait d'emporter un vrai mot (« um » en allemand).

// Hésitations que les modèles écrivent telles quelles, dans les langues de Klixa. Pas « eh » ni
// « ben », qui sont des mots (« eh bien », « ben oui »).
const FILLER = /^(?:e+u+h+|h+e+u+|u+h+|u+m+|h+u+m+|h+m+|m{2,}h?|m+hm+|ä+h+m*|e+h+m+)$/iu;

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
  let cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  const words = cleaned.split(' ').filter(Boolean);
  // Rien que des hésitations, ou une seule lettre (« U » pour un « Uh » avalé) : pas une phrase.
  if (words.every(isFiller) || cleaned.replace(/[^\p{L}\p{N}]/gu, '').length <= 1) return '';
  // Coupe forcée au milieu d'une phrase : le point ajouté par le modèle n'en est pas un.
  if (continues) cleaned = cleaned.replace(/(?<!\.)\.$/u, '');
  if (!continuation) cleaned = cleaned.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
  return cleaned;
}
