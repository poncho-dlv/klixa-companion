import { createLogger } from '../logger.js';

const log = createLogger('obs-camera');
const DEVICE_NAME = 'Klixa Camera';
// Temps laissé à OBS pour rouvrir le périphérique avant de montrer la source (sinon elle montre un
// instant la dernière image du skin précédent).
const REOPEN_MS = 400;

/** Vrai si les réglages d'une source « Périphérique de capture vidéo » visent la caméra virtuelle de Klixa. */
export function isKlixaCameraInput(inputSettings) {
  // OBS enregistre « nom:chemin » ; un filtre logiciel n'a pas de chemin.
  return String(inputSettings?.video_device_id ?? '').split(':')[0] === DEVICE_NAME;
}

/**
 * Affiche ou masque dans OBS, partout où elles sont placées, les sources qui lisent « Klixa Camera ».
 * Sans skin, le périphérique garde sa dernière image : une source laissée visible cacherait la caméra
 * du streamer derrière une image figée.
 * @param {{ call: (type: string, data?: object) => Promise<any>, reopenMs?: number }} options  appel obs-websocket (borné)
 */
export function createKlixaCameraSwitch({ call, reopenMs = REOPEN_MS }) {
  let wanted = false;
  let running = null;
  // Éléments affichés par le dernier passage : masqués directement à l'arrêt du compagnon, sans
  // avoir le temps de relire les scènes.
  let shown = [];

  async function findInputs() {
    const { inputs } = await call('GetInputList', { inputKind: 'dshow_input' });
    const names = [];
    for (const { inputName } of inputs ?? []) {
      const { inputSettings } = await call('GetInputSettings', { inputName });
      if (isKlixaCameraInput(inputSettings)) names.push(inputName);
    }
    return names;
  }

  async function findItems(inputNames) {
    const [{ scenes }, { groups }] = await Promise.all([call('GetSceneList'), call('GetGroupList')]);
    const containers = [
      ...(scenes ?? []).map(({ sceneName }) => ['GetSceneItemList', sceneName]),
      ...(groups ?? []).map((sceneName) => ['GetGroupSceneItemList', sceneName])
    ];
    const lists = await Promise.all(containers.map(async ([request, sceneName]) => {
      const { sceneItems } = await call(request, { sceneName });
      return (sceneItems ?? [])
        .filter((item) => inputNames.includes(item.sourceName))
        .map((item) => ({ sceneName, sceneItemId: item.sceneItemId, enabled: item.sceneItemEnabled !== false }));
    }));
    return lists.flat();
  }

  const setEnabled = ({ sceneName, sceneItemId }, sceneItemEnabled) =>
    call('SetSceneItemEnabled', { sceneName, sceneItemId, sceneItemEnabled });

  async function apply(visible) {
    const inputNames = await findInputs();
    if (inputNames.length === 0) return;
    if (visible) {
      // OBS n'ouvre un périphérique qu'une fois, au format du moment : réappliquer les réglages le
      // fait rouvrir au format des images du skin.
      for (const inputName of inputNames) await call('SetInputSettings', { inputName, inputSettings: {} });
      await new Promise((resolve) => setTimeout(resolve, reopenMs));
      if (!wanted) return;
    }
    const items = await findItems(inputNames);
    shown = visible ? items : [];
    await Promise.all(items.filter((item) => item.enabled !== visible).map((item) => setEnabled(item, visible)));
  }

  // Une demande arrivée pendant un passage est traitée à la suite : le dernier état demandé gagne.
  async function settle() {
    let done;
    do {
      done = wanted;
      await apply(done);
    } while (done !== wanted);
  }

  return {
    /** @param {boolean} visible */
    async setVisible(visible) {
      wanted = visible;
      running ??= settle().finally(() => { running = null; });
      await running;
    },
    /** Arrêt du compagnon ou de l'intégration OBS : plus personne n'enverra d'images. */
    async stop() {
      wanted = false;
      const items = shown;
      shown = [];
      await Promise.all(items.map((item) => setEnabled(item, false)))
        .catch((err) => log.warn('Source Klixa Camera non masquée', err.message));
    }
  };
}
