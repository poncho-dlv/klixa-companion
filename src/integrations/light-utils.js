// Utilitaires purs partagés entre intégrations de lumières (Hue, et toute
// marque future) : validation de couleur hex, bornage de valeurs, normalisation de
// listes d'identifiants cibles, et exécution à concurrence bornée. Aucune dépendance
// à une marque précise — c'est le socle commun qui permet à Klixa de piloter
// plusieurs marques avec le même contrat de payload (`lightIds`, `color`, `brightness`, ...).

export function isHexColor(value) {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

export function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function normalizeLightIds(raw) {
  let values;
  if (Array.isArray(raw)) values = raw;
  if (typeof raw === 'string') {
    const text = raw.trim();
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) values = parsed;
    } catch {
      // pas du JSON, donc liste séparée par virgules/retours ligne
    }
    if (!values) values = text.split(/[,\n\r]/);
  }
  if (!values) return [];
  return [...new Set(values
    .filter((id) => ['string', 'number'].includes(typeof id))
    .map((id) => String(id).trim())
    .filter((id) => id && id.length <= 128))];
}

// À la première erreur, plus aucun élément n'est distribué, et le rejet n'intervient
// qu'une fois TOUTES les opérations en vol terminées : sinon l'appelant (une restauration
// dans un `finally`, typiquement) repartait pendant que des requêtes tardives arrivaient
// encore à l'appareil et défaisaient son travail.
export async function mapWithConcurrency(items, limit, mapper) {
  const concurrency = Math.max(1, Math.min(items.length || 1, Math.trunc(limit) || 1));
  const results = new Array(items.length);
  let next = 0;
  let failure = null;
  async function worker() {
    while (!failure && next < items.length) {
      const index = next++;
      try {
        results[index] = await mapper(items[index], index);
      } catch (error) {
        failure ??= { error };
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  if (failure) throw failure.error;
  return results;
}

/**
 * Exécute `operation` sur chaque lampe, à concurrence bornée, en tolérant l'échec de
 * certaines : une lampe supprimée du bridge ou un refus ponctuel ne doit pas faire échouer
 * (ni interrompre à moitié) l'effet sur toutes les autres.
 * @returns {Promise<{ ok: string[], failed: { id: string, error: Error }[] }>}
 */
export async function forEachLightTolerant(ids, limit, operation) {
  const outcomes = await mapWithConcurrency(ids, limit, async (id) => {
    try {
      await operation(id);
      return { id };
    } catch (error) {
      return { id, error };
    }
  });
  return {
    ok: outcomes.filter((outcome) => !outcome.error).map((outcome) => outcome.id),
    failed: outcomes.filter((outcome) => outcome.error)
  };
}

// Plafond d'un maintien d'état (`holdMs`) : 24 h. Klixa borne déjà à 1 h côté règle, ce
// plafond ne sert qu'à ne jamais armer un timer aberrant si un payload arrive d'ailleurs.
export const MAX_HOLD_MS = 24 * 60 * 60 * 1000;

/**
 * Limiteur de débit (seau à jetons) : `acquire()` rend la main quand une requête peut partir.
 * Les demandes sont servies dans l'ordre d'arrivée (une file à promesse unique), pour qu'une
 * restauration ne soit pas doublée indéfiniment par les phases d'un autre clignotement.
 * @param {object} options
 * @param {number} options.ratePerSecond jetons rendus par seconde
 * @param {number} [options.burst] réserve maximale (rafale autorisée après un temps calme)
 */
export function createRateLimiter({ ratePerSecond, burst = ratePerSecond, now = Date.now, sleepFn }) {
  const rate = Math.max(0.1, Number(ratePerSecond) || 1);
  const capacity = Math.max(1, Number(burst) || 1);
  const wait = sleepFn || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let tokens = capacity;
  let last = now();
  let queue = Promise.resolve();

  function refill() {
    const current = now();
    tokens = Math.min(capacity, tokens + ((current - last) * rate) / 1000);
    last = current;
  }

  async function take() {
    refill();
    while (tokens < 1) {
      await wait(Math.max(1, Math.ceil(((1 - tokens) * 1000) / rate)));
      refill();
    }
    tokens -= 1;
  }

  return {
    acquire() {
      const turn = queue.then(take);
      queue = turn.catch(() => {});
      return turn;
    }
  };
}
