// Bornes des réglages numériques : `config.js` borne ce que l'utilisateur saisit (.env,
// réglages du bureau) ; les modules gardent avec `positiveOr` une dernière garde contre
// 0, un négatif ou NaN (un délai à 0 ferait boucler une reconnexion sans pause).

/** Entier dans [min, max] ; absent ou illisible → `fallback`, hors bornes → ramené à la borne. */
export function boundedInt(value, fallback, min, max) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** Port TCP valide (1 à 65535), sinon `fallback`. */
export function portOr(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : fallback;
}

/** Nombre fini strictement positif, sinon `fallback`. */
export function positiveOr(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
