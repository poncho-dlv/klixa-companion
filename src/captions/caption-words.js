// Ce que les sous-titres savent en plus du texte, pour l'outil Clips (pur) : l'heure de chaque mot
// d'une phrase, et le niveau de la voix seconde par seconde. Rien de tout cela ne quitte le PC tant
// que le streamer n'a pas autorisé l'usage de ses sous-titres pour ses clips.

/**
 * Mots d'une phrase avec leur heure, à partir des morceaux de mots du modèle. Un morceau qui
 * commence par une espace ouvre un mot, les autres (suite du mot, ponctuation) s'y collent.
 * @param {string[]} tokens morceaux de mots
 * @param {number[]} timestamps début de chaque morceau, en secondes depuis le début du son décodé
 * @param {number[]} [durations] durée de chaque morceau, en secondes
 * @returns {{ text: string, startMs: number, endMs: number }[]}
 */
export function tokensToWords(tokens, timestamps, durations = []) {
  const words = [];
  const count = Math.min(Array.isArray(tokens) ? tokens.length : 0, Array.isArray(timestamps) ? timestamps.length : 0);
  for (let index = 0; index < count; index++) {
    const token = String(tokens[index] ?? '');
    const startMs = Math.round(Number(timestamps[index]) * 1000);
    const endMs = Math.round((Number(timestamps[index]) + (Number(durations[index]) || 0)) * 1000);
    if (!token.trim() || !Number.isFinite(startMs)) continue;
    if (words.length === 0 || /^\s/.test(token)) words.push({ text: token.trim(), startMs, endMs: Math.max(startMs, endMs) });
    else {
      const word = words.at(-1);
      word.text += token.trim();
      word.endMs = Math.max(word.endMs, endMs);
    }
  }
  return words;
}

// Même échelle que le niveau lu dans OBS (src/integrations/obs-audio.js) : 0 = silence (−60 dB ou
// moins), 60 = 0 dB.
const FLOOR_DB = -60;
const MAX_LEVEL = 60;

/**
 * Niveau d'un paquet de son, de 0 à 60 : sa valeur efficace, en dB au-dessus de −60.
 * @param {Float32Array} samples
 * @returns {number}
 */
export function voiceLevel(samples) {
  if (!samples?.length) return 0;
  let sum = 0;
  for (let index = 0; index < samples.length; index++) sum += samples[index] * samples[index];
  const rms = Math.sqrt(sum / samples.length);
  if (!(rms > 0)) return 0;
  return Math.max(0, Math.min(MAX_LEVEL, Math.round(20 * Math.log10(rms) - FLOOR_DB)));
}

/**
 * Niveau de la voix par seconde, envoyé par lots : le paquet le plus fort de chaque seconde.
 * @param {(levels: number[]) => void} onBatch
 * @param {number} [batchSeconds]
 */
export function createLevelMeter(onBatch, batchSeconds = 10) {
  let current = 0;
  let levels = [];
  function flush() {
    if (levels.length) onBatch(levels);
    levels = [];
  }
  return {
    /** @param {Float32Array} samples */
    push(samples) {
      const level = voiceLevel(samples);
      if (level > current) current = level;
    },
    /** À appeler une fois par seconde. */
    tick() {
      levels.push(current);
      current = 0;
      if (levels.length >= batchSeconds) flush();
    },
    flush
  };
}
