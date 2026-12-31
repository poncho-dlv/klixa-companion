// Sortie « camera virtuelle » des skins : l'image composee (camera + silhouette effacee + skin,
// voir compositor.js) est poussee vers le peripherique « Klixa Camera » par le pont `sink`, pose
// par le prechargement de la fenetre de suivi (absent dans un navigateur ordinaire : la sortie
// reste alors un simple apercu). Le decor vide est une photo prise une fois, gardee par la page.
import { createCompositor } from './compositor.js';
import { createLazyLoader } from './lazy-loader.js';
import { createPlateSilhouette, bodyFromTorso } from './plate-silhouette.js';

/**
 * Facons de retirer la personne de l'image : `off` (elle reste), `plate` (decor fige : la photo du
 * decor vide remplace toute l'image, rien a decouper, jamais de morceau de la personne) ou `mask`
 * (decor en direct : seule la silhouette est remplacee par la photo ; le modele de silhouette rate
 * un corps sans tete, et un eclairage different de la photo dessine un contour).
 */
export const ERASE_MODES = ['off', 'plate', 'mask'];

const PLATE_KEY = 'camskin.plate';
const PLATE_QUALITY = 0.92;
// Un decor pris a un autre format d'image (camera changee) serait etire : il est ignore.
const ASPECT_TOLERANCE = 0.01;

/** Vrai si le decor enregistre (`plate`) correspond au format de l'image `width` x `height`. */
export function plateMatches(plate, width, height) {
  if (!plate || !(plate.width > 0) || !(plate.height > 0) || !(width > 0) || !(height > 0)) return false;
  return Math.abs(plate.width / plate.height - width / height) <= ASPECT_TOLERANCE;
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Decor enregistre illisible'));
    image.src = url;
  });
}

/**
 * @param {object} options
 * @param {HTMLCanvasElement} options.canvas canvas de l'apercu compose
 * @param {{ send: (pixels: Uint8Array, width: number, height: number) => boolean, isWatched: () => boolean, stop: () => void } | null} [options.sink]
 * @param {Storage} [options.storage]
 */
export function createCameraOutput({ canvas, sink = null, storage = localStorage }) {
  const compositor = createCompositor({ canvas });
  // Modele de silhouette : charge au premier effacement demande (inutile sinon).
  const silhouetteLoader = createLazyLoader(
    () => import('./silhouette.js').then((module) => module.createSilhouette()),
    { onError: (error) => console.error('Effacement de la silhouette indisponible', error) }
  );
  let plate = null; // { width, height } du decor charge dans le compositeur
  // Torse retrouve par difference avec le decor (voir plate-silhouette.js) : petite copie de l'image,
  // relue par un canvas 2D.
  const probe = document.createElement('canvas');
  const probeContext = probe.getContext('2d', { willReadFrequently: true });
  const torsoFinder = createPlateSilhouette({
    sample(source, width, height) {
      if (probe.width !== width || probe.height !== height) {
        probe.width = width;
        probe.height = height;
      }
      probeContext.drawImage(source, 0, 0, width, height);
      return probeContext.getImageData(0, 0, width, height).data;
    }
  });
  let delivering = false;
  const stats = { sent: 0, rate: 0, lastCount: performance.now(), silhouetteMs: 0, failed: false };

  function forgetPlate() {
    plate = null;
    compositor.setPlate(null);
    torsoFinder.setPlate(null);
  }

  function usePlate(image, width, height) {
    compositor.setPlate(image);
    torsoFinder.setPlate(image, width / height);
    plate = { width, height };
  }

  async function restorePlate() {
    let saved = null;
    try {
      saved = JSON.parse(storage.getItem(PLATE_KEY) ?? 'null');
    } catch { /* decor enregistre invalide : ignore */ }
    if (!saved?.url) return;
    const image = await loadImage(saved.url);
    usePlate(image, image.naturalWidth, image.naturalHeight);
  }
  restorePlate().catch((error) => console.warn(error.message));

  return {
    canvas,
    /** Vrai si le peripherique « Klixa Camera » peut recevoir des images (fenetre du compagnon). */
    available: Boolean(sink),
    get hasPlate() {
      return Boolean(plate);
    },
    /** Photographie le decor vide : `source` est l'image courante de la camera, sans personne. */
    capturePlate(source, width, height) {
      const shot = document.createElement('canvas');
      shot.width = width;
      shot.height = height;
      shot.getContext('2d').drawImage(source, 0, 0, width, height);
      usePlate(shot, width, height);
      try {
        storage.setItem(PLATE_KEY, JSON.stringify({ url: shot.toDataURL('image/jpeg', PLATE_QUALITY) }));
      } catch (error) {
        // Stockage plein : le decor reste valable jusqu'a la fermeture de la fenetre.
        console.warn('Decor non enregistre', error?.message);
      }
    },
    clearPlate() {
      forgetPlate();
      storage.removeItem(PLATE_KEY);
    },
    /**
     * Vrai si la silhouette sera effacee pour une image de ce format : effacement demande, decor
     * pris au meme format, modele charge. Lance le chargement du modele au premier appel utile.
     */
    willErase(erase, width, height) {
      if (!ERASE_MODES.includes(erase) || erase === 'off' || !plateMatches(plate, width, height)) return false;
      return erase === 'plate' || Boolean(silhouetteLoader.get());
    },
    /**
     * Points de corps deduits de la silhouette (difference avec le decor) quand le modele du corps ne
     * voit plus personne : buste debout, tete et epaules sorties par le haut. null sans decor au format
     * de l'image, ou si aucun buste n'est trouve.
     */
    torsoBody(frame, width, height) {
      if (!plateMatches(plate, width, height)) return null;
      const torso = torsoFinder.measure(frame);
      return torso ? bodyFromTorso(torso) : null;
    },
    /** Diagnostic de la derniere mesure de silhouette : part de l'image changee, buste trouve. */
    torsoInfo() {
      return torsoFinder.info();
    },
    /** Masque de la derniere mesure de silhouette si elle est recente (diagnostic), sinon null. */
    torsoMask() {
      return torsoFinder.mask();
    },
    /**
     * Compose l'image courante. `frame` doit etre l'image qui a servi au suivi. `skin` : canvas du
     * skin (alpha premultiplie) ou null. `send` : pousser l'image vers la camera virtuelle.
     */
    compose({ frame, width, height, erase, skin, preview, send }) {
      let mask = null;
      const erasing = this.willErase(erase, width, height);
      if (erasing && erase === 'mask') {
        const started = performance.now();
        mask = silhouetteLoader.current.segment(frame, started);
        stats.silhouetteMs += (performance.now() - started - stats.silhouetteMs) * 0.1;
      }
      compositor.render({ frame, width, height, mask, fullPlate: erasing && erase === 'plate', skin, preview, output: Boolean(send) && Boolean(sink) });
    },
    /** Vrai si un logiciel (OBS...) lit en ce moment le peripherique. */
    isWatched() {
      return Boolean(sink?.isWatched());
    },
    /** A appeler a chaque tour de boucle : envoie l'image de sortie des qu'elle est relue. */
    flush() {
      if (!sink) return;
      // Plusieurs images pretes d'un coup (boucle en retard) : seule la plus recente est envoyee.
      let out = null;
      for (let next = compositor.read(); next; next = compositor.read()) out = next;
      if (!out) return;
      stats.failed = sink.send(out.pixels, out.width, out.height) === false;
      if (stats.failed) return;
      stats.sent++;
      delivering = true;
    },
    /** Vrai des qu'une image est partie depuis le dernier arret. */
    get delivering() {
      return delivering;
    },
    /** Arrete l'envoi : le peripherique repasse sur son image d'attente. */
    stop() {
      delivering = false;
      sink?.stop();
    },
    /** Diagnostic : images envoyees par seconde, duree du calcul de la silhouette (ms), echec d'envoi. */
    info() {
      const now = performance.now();
      if (now - stats.lastCount >= 1000) {
        stats.rate = stats.sent / ((now - stats.lastCount) / 1000);
        stats.sent = 0;
        stats.lastCount = now;
      }
      return { rate: stats.rate, silhouetteMs: stats.silhouetteMs, failed: stats.failed };
    }
  };
}
