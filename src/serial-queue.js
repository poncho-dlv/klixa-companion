/**
 * File d'exécution à promesse unique : chaque tâche démarre après la fin (succès ou
 * échec) de la précédente. Sert à sérialiser les mutations du runtime (redémarrage,
 * reconfiguration d'une intégration) : deux mutations entrelacées laisseraient une
 * instance d'intégration orpheline, jamais arrêtée.
 * @returns {{ run: <T>(task: () => T | Promise<T>) => Promise<T> }}
 */
export function createSerialQueue() {
  let tail = Promise.resolve();
  function run(task) {
    const result = tail.then(() => task());
    // La file continue même si une tâche échoue : l'échec reste visible de son appelant.
    tail = result.catch(() => {});
    return result;
  }
  return { run };
}
