// Résumé des mesures d'une séance (pur) : ce qu'il faut trancher, c'est la charge du PC,
// le retard des sous-titres et la tenue en temps réel.

/** Valeur au rang donné (0 à 1) d'une liste de nombres ; 0 si la liste est vide. */
export function quantile(values, rank) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(rank * sorted.length))];
}

/**
 * @param {object[]} measures une entrée par segment terminé (texte définitif d'une brique de reconnaissance)
 * @param {object} run
 * @param {number} run.wallMs durée réelle de la session
 * @param {number} run.cpuMs temps processeur consommé par le processus
 * @param {number} run.cores cœurs logiques de la machine
 * @returns {object}
 */
export function summarize(measures, { wallMs, cpuMs, cores }) {
  const speechMs = measures.reduce((sum, entry) => sum + (entry.endMs - entry.startMs), 0);
  const decodeMs = measures.reduce((sum, entry) => sum + entry.decodeMs, 0);
  const latencies = measures.map((entry) => entry.latencyMs);
  const translations = measures.flatMap((entry) => Object.values(entry.translateMs || {}).filter((value) => typeof value === 'number'));
  return {
    segments: measures.length,
    speechSeconds: Math.round(speechMs / 100) / 10,
    // Temps de calcul du texte définitif rapporté à la durée de parole : sous 1, la machine suit.
    realTimeFactor: speechMs ? Math.round((decodeMs / speechMs) * 100) / 100 : 0,
    latencyMedianMs: quantile(latencies, 0.5),
    latencyP90Ms: quantile(latencies, 0.9),
    latencyMaxMs: quantile(latencies, 1),
    translateMedianMs: quantile(translations, 0.5),
    translateP90Ms: quantile(translations, 0.9),
    // Part de la machine entière, tous cœurs confondus, partiels et traductions compris.
    cpuPercentOfMachine: wallMs ? Math.round((cpuMs / wallMs / cores) * 1000) / 10 : 0,
    cpuPercentOfOneCore: wallMs ? Math.round((cpuMs / wallMs) * 100) : 0
  };
}
