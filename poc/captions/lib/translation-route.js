// Route d'une traduction (pur, sans dépendance) : directe si la paire est installée, sinon par
// la langue pivot. Deviendra la table de routes du catalogue au lot 1.

/** Langue par laquelle passent les paires sans modèle direct. */
export const PIVOT = 'en';

/**
 * @param {string} from
 * @param {string} to
 * @param {string[][]} pairs paires installées (`[['fr', 'en'], …]`)
 * @returns {string[][]|null} étapes à enchaîner, ou null si la route n'existe pas
 */
export function translationRoute(from, to, pairs) {
  const has = (a, b) => pairs.some(([x, y]) => x === a && y === b);
  if (from === to) return [];
  if (has(from, to)) return [[from, to]];
  if (has(from, PIVOT) && has(PIVOT, to)) return [[from, PIVOT], [PIVOT, to]];
  return null;
}
