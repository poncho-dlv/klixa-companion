// Chargement paresseux avec nouvelle tentative : le moteur 3D (import de three.js, puis
// creation du contexte WebGL) n'est charge qu'au premier skin 3D. Un echec (contexte GPU
// indisponible, processus GPU d'OBS relance, import rate) est retente apres `retryMs`
// au lieu de laisser la page sans skin 3D jusqu'a son rechargement manuel.

/**
 * @param {() => Promise<any> | any} load fabrique de la valeur (asynchrone ou non)
 * @param {{ retryMs?: number, now?: () => number, onError?: (error: unknown) => void }} [options]
 * @returns {{ get: () => any, readonly current: any }} `get()` lance le chargement si besoin
 *   et renvoie la valeur prete, sinon null.
 */
export function createLazyLoader(load, { retryMs = 10000, now = () => performance.now(), onError = () => {} } = {}) {
  let value = null;
  let loading = false;
  let failedAt = -Infinity;
  return {
    get() {
      if (value || loading) return value;
      if (now() - failedAt < retryMs) return null;
      loading = true;
      Promise.resolve()
        .then(load)
        .then((result) => { value = result ?? null; })
        .catch((error) => {
          failedAt = now();
          onError(error);
        })
        .finally(() => { loading = false; });
      return null;
    },
    get current() {
      return value;
    }
  };
}
