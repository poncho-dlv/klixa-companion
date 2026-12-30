// Attentes nommées (pur) : « attends le message "ready" du moteur, dix secondes au plus ». Sert au
// contrôleur des sous-titres, qui dialogue par messages avec un processus et une fenêtre.

/** @returns {{ wait: Function, resolve: Function, rejectAll: Function }} */
export function createWaiters() {
  /** @type {Map<string, Set<{ resolve: Function, reject: Function, timer: any }>>} */
  const waiting = new Map();

  function settle(name, entry) {
    clearTimeout(entry.timer);
    waiting.get(name)?.delete(entry);
  }

  return {
    /**
     * @param {string} name
     * @param {number} timeoutMs
     * @param {string} timeoutMessage message de l'erreur si rien n'arrive à temps
     * @returns {Promise<any>}
     */
    wait(name, timeoutMs, timeoutMessage) {
      return new Promise((resolve, reject) => {
        const entry = { resolve, reject, timer: null };
        entry.timer = setTimeout(() => {
          settle(name, entry);
          reject(new Error(timeoutMessage));
        }, timeoutMs);
        if (!waiting.has(name)) waiting.set(name, new Set());
        waiting.get(name).add(entry);
      });
    },
    /** Règle toutes les attentes de ce nom. */
    resolve(name, value) {
      for (const entry of [...(waiting.get(name) || [])]) {
        settle(name, entry);
        entry.resolve(value);
      }
    },
    /** Fait échouer toutes les attentes en cours. */
    rejectAll(error) {
      for (const [name, entries] of waiting) {
        for (const entry of [...entries]) {
          settle(name, entry);
          entry.reject(error);
        }
      }
    }
  };
}
