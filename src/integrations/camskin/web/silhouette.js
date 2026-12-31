// Masque de la silhouette de la personne (modele « selfie » de MediaPipe, 256 x 256) : il sert a
// l'effacer de l'image avant de dessiner le skin (voir compositor.js). Calcule sur la meme image
// que le suivi du visage, sinon le masque est en retard et laisse un lisere a chaque mouvement.
import { ImageSegmenter, FilesetResolver } from '/vendor/vision_bundle.mjs';

const MODEL = '/models/selfie_segmenter.tflite';
// Part du masque gardee d'une image a la suivante (voir segment).
const MASK_HOLD = 0.75;

async function createSegmenter() {
  const fileset = await FilesetResolver.forVisionTasks('/vendor/wasm');
  const options = { runningMode: 'VIDEO', outputConfidenceMasks: true, outputCategoryMask: false };
  const make = (delegate) => ImageSegmenter.createFromOptions(fileset, { ...options, baseOptions: { modelAssetPath: MODEL, delegate } });
  try {
    return { segmenter: await make('GPU'), delegate: 'GPU' };
  } catch (error) {
    console.warn('Silhouette : GPU indisponible, repli CPU', error?.message);
    return { segmenter: await make('CPU'), delegate: 'CPU' };
  }
}

/**
 * @returns {Promise<{ delegate: string, segment: (source: TexImageSource, timestamp: number) => { data: Uint8Array, width: number, height: number } | null }>}
 */
export async function createSilhouette() {
  const { segmenter, delegate } = await createSegmenter();
  let bytes = new Uint8Array(0);
  return {
    delegate,
    /**
     * Masque de la personne dans `source` : un octet par pixel (0 = decor, 255 = personne), lignes de
     * haut en bas. Le tableau est reutilise d'un appel a l'autre : a consommer avant le suivant.
     */
    segment(source, timestamp) {
      const result = segmenter.segmentForVideo(source, timestamp);
      // Le modele n'a qu'une classe : le dernier masque est celui de la personne.
      const mask = result.confidenceMasks?.at(-1);
      if (!mask) {
        result.close();
        return null;
      }
      const { width, height } = mask;
      const values = mask.getAsFloat32Array();
      if (bytes.length !== values.length) bytes = new Uint8Array(values.length);
      // Remanence : un point vu « personne » le reste quelques images, en s'attenuant. Le modele
      // hesite sur un corps coupe par le bord de l'image ou en mouvement rapide ; sans cela ses
      // trous laissent voir des morceaux de la personne, par blocs. La trainee laissee derriere un
      // geste est invisible : elle montre le decor, qui est deja la.
      for (let i = 0; i < values.length; i++) bytes[i] = Math.max(values[i] * 255, bytes[i] * MASK_HOLD);
      result.close();
      return { data: bytes, width, height };
    }
  };
}
