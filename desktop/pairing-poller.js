// Poll de l'appairage device-code (cf. server/companion-pairing-service.js côté Klixa).
// Une seule requête à la fois (la suivante est planifiée à la fin de la précédente),
// chacune bornée par un timeout, et aucun résultat n'est appliqué après `stop()`
// (« Annuler », nouveau code) : sans ça, un poll lent pouvait afficher « lien expiré »
// après un succès (le serveur supprime l'appairage dès sa première restitution), ou
// lier le compagnon après une annulation.

export const PAIRING_REQUEST_TIMEOUT_MS = 10_000;

/**
 * @param {object} options
 * @param {string} options.baseUrl instance Klixa (déjà validée)
 * @param {string} options.deviceCode
 * @param {number} options.intervalMs délai entre la fin d'un poll et le suivant
 * @param {(data: object) => (void | Promise<void>)} options.onResult statut final (`claimed`, `expired`…)
 * @param {(error: Error) => void} [options.onError] échec ponctuel (le poll continue)
 * @returns {{ stop: () => void, isActive: () => boolean }}
 */
export function createPairingPoller({
  baseUrl,
  deviceCode,
  intervalMs,
  onResult,
  onError = () => {},
  timeoutMs = PAIRING_REQUEST_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout
}) {
  let active = true;
  let timer = null;
  let controller = null;

  async function pollOnce() {
    timer = null;
    if (!active) return;
    controller = new AbortController();
    let data;
    try {
      const response = await fetchImpl(`${baseUrl}/api/companion-pair/poll`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ deviceCode }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)])
      });
      data = await response.json();
      if (!response.ok || !data?.ok) throw new Error(data?.error || `HTTP ${response.status}`);
    } catch (error) {
      if (!active) return;
      // Erreur réseau ponctuelle : le poll continue jusqu'à expiration côté serveur.
      onError(error);
      schedule();
      return;
    } finally {
      controller = null;
    }
    if (!active) return;
    if (data.status === 'pending') {
      schedule();
      return;
    }
    active = false;
    await onResult(data);
  }

  function schedule() {
    if (!active) return;
    timer = setTimeoutFn(pollOnce, intervalMs);
  }

  function stop() {
    active = false;
    if (timer) clearTimeoutFn(timer);
    timer = null;
    controller?.abort();
  }

  schedule();
  return { stop, isActive: () => active };
}
