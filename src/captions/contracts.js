// Les contrats du pipeline de sous-titres (docs/sous-titres-plan.md du dépôt Klixa, « Les trois
// contrats »). Une brique se remplace sans toucher au reste tant qu'elle respecte le sien.

/** Fréquence d'échantillonnage attendue par toutes les briques de reconnaissance. */
export const SAMPLE_RATE = 16000;

/**
 * Texte en cours d'un segment. Facultatif : une brique peut n'émettre que des finaux.
 * Un partiel remplace le précédent du même segment.
 * @typedef {object} RecognizedPartial
 * @property {number} segmentId
 * @property {string} text
 */

/**
 * Texte définitif d'un segment.
 * @typedef {object} RecognizedFinal
 * @property {number} segmentId
 * @property {string} text
 * @property {number} startMs début du segment dans le flux audio
 * @property {number} endMs fin du segment dans le flux audio
 * @property {number} decodeMs temps de calcul du texte définitif
 * @property {number} latencyMs temps écoulé entre la dernière syllabe reçue et ce texte
 * @property {{ text: string, startMs: number, endMs: number }[]} [words] heure de chaque mot, depuis le début du segment
 * @property {number|null} [startedAt] heure d'arrivée du début du segment (horloge `now`)
 */

/**
 * Brique de reconnaissance : de l'audio 16 kHz mono entre, des textes sortent.
 * @typedef {object} Recognizer
 * @property {string} id identifiant de la brique, remonté au support
 * @property {(samples: Float32Array) => void} pushAudio
 * @property {() => Promise<void>} flush termine le segment en cours et attend les calculs
 * @property {() => Promise<void>} close
 */

/**
 * Brique de traduction.
 * @typedef {object} Translator
 * @property {string} id
 * @property {(text: string, from: string, to: string) => Promise<string>} translate
 * @property {() => Promise<void>} close
 */

/**
 * Ce qui quitte le compagnon. Le serveur, l'overlay et les styles ne connaissent que ça.
 * La langue est portée par chaque segment, pas par la session (streams bilingues plus tard).
 * @typedef {object} CaptionEvent
 * @property {'Captions.Partial'|'Captions.Final'} type
 * @property {number} segmentId
 * @property {string} language langue du texte reconnu
 * @property {string} text
 * @property {Record<string, string>} [translations] par langue cible, sur les finaux seulement
 */

/**
 * @param {number} segmentId
 * @param {string} language
 * @param {string} text
 * @returns {CaptionEvent}
 */
export function partialEvent(segmentId, language, text) {
  return { type: 'Captions.Partial', segmentId, language, text };
}

/**
 * @param {number} segmentId
 * @param {string} language
 * @param {string} text
 * @param {Record<string, string>} translations
 * @returns {CaptionEvent}
 */
export function finalEvent(segmentId, language, text, translations) {
  return { type: 'Captions.Final', segmentId, language, text, translations };
}
