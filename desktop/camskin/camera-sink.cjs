// Envoi des images composees vers le peripherique « Klixa Camera » (filtre DirectShow de
// native/klixa-camera). La DLL expose le peripherique aux logiciels de capture ET la fonction
// d'envoi : les images passent par une memoire partagee qu'elle gere seule.
// CommonJS : charge par le prechargement de la fenetre de suivi (et par les tests, avec une
// fausse bibliotheque).

/**
 * Le peripherique refuse les tailles qui ne sont pas des multiples de 4 (conversions de couleur
 * des logiciels de capture) ; au-dela de 4096 px l'image ne tient plus dans une cadence utile.
 */
function isSupportedSize(width, height) {
  return Number.isInteger(width) && Number.isInteger(height)
    && width >= 16 && height >= 16 && width <= 4096 && height <= 4096
    && width % 4 === 0 && height % 4 === 0;
}

function loadNative(dllPath) {
  const koffi = require('koffi');
  const dll = koffi.load(dllPath);
  return {
    // Cadence 0 : chaque image est transmise aussitot (la cadence est celle de la camera source).
    create: dll.func('void *scCreateCamera(int width, int height, float framerate)'),
    remove: dll.func('void scDeleteCamera(void *camera)'),
    send: dll.func('void scSendFrameBGRX(void *camera, const uint8_t *pixels)'),
    connected: dll.func('bool scIsConnected(void *camera)')
  };
}

/**
 * @param {object} options
 * @param {string} options.dllPath chemin de klixa-camera.dll
 * @param {(dllPath: string) => object} [options.load] chargement de la bibliotheque (tests)
 * @param {(message: string) => void} [options.onError]
 */
function createCameraSink({ dllPath, load = loadNative, onError = () => {} }) {
  let native = null;
  let broken = false;
  let camera = null;
  let width = 0;
  let height = 0;

  function ensureNative() {
    if (native || broken) return native;
    try {
      native = load(dllPath);
    } catch (error) {
      // DLL absente ou illisible : inutile de reessayer a chaque image.
      broken = true;
      onError(`Klixa Camera indisponible : ${error?.message ?? error}`);
    }
    return native;
  }

  function close() {
    if (camera && native) native.remove(camera);
    camera = null;
    width = 0;
    height = 0;
  }

  return {
    /**
     * Envoie une image : 4 octets par pixel (B, G, R, inutilise), lignes de haut en bas. Le
     * peripherique est (re)cree a la taille de l'image. Retourne false si l'image n'est pas partie.
     */
    send(pixels, w, h) {
      if (!isSupportedSize(w, h) || !(pixels instanceof Uint8Array) || pixels.length !== w * h * 4) return false;
      if (!ensureNative()) return false;
      if (camera && (w !== width || h !== height)) close();
      if (!camera) {
        // null : une autre instance (un second compagnon) alimente deja le peripherique.
        camera = native.create(w, h, 0);
        if (!camera) return false;
        width = w;
        height = h;
      }
      native.send(camera, pixels);
      return true;
    },
    /** Vrai si un logiciel (OBS...) lit actuellement le peripherique. */
    isWatched() {
      return Boolean(camera) && Boolean(native.connected(camera));
    },
    /** Arrete l'envoi : le peripherique repasse sur son image d'attente. */
    stop() {
      close();
    }
  };
}

module.exports = { createCameraSink, isSupportedSize };
