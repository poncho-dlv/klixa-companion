// Assemble une brique de reconnaissance et une brique de traduction, et sort les events du
// contrat (`Captions.Partial`, `Captions.Final`). Ne connaît aucune brique en particulier.
import { finalEvent, partialEvent } from '../../../src/captions/contracts.js';

/**
 * @param {object} options
 * @param {(handlers: { onPartial: Function, onFinal: Function }) => Promise<import('../../../src/captions/contracts.js').Recognizer>} options.createRecognizer
 * @param {import('../../../src/captions/contracts.js').Translator|null} options.translator
 * @param {string} options.spokenLanguage
 * @param {string[]} options.targetLanguages langues affichées
 * @param {(event: import('../../../src/captions/contracts.js').CaptionEvent) => void} options.onEvent
 * @param {(measure: object) => void} [options.onMeasure] mesures d'un segment terminé
 * @param {() => number} [options.now]
 */
export async function createCaptionPipeline({ createRecognizer, translator, spokenLanguage, targetLanguages, onEvent, onMeasure, now = () => performance.now() }) {
  // Les traductions sortent dans l'ordre des segments, même si l'une traîne.
  let chain = Promise.resolve();

  async function translateAll(text) {
    const translations = {};
    const timings = {};
    const errors = {};
    for (const language of targetLanguages) {
      // Un segment déjà dans la langue affichée passe tel quel.
      if (language === spokenLanguage || !translator) {
        if (language === spokenLanguage) translations[language] = text;
        continue;
      }
      const startedAt = now();
      try {
        translations[language] = await translator.translate(text, spokenLanguage, language);
        timings[language] = Math.round(now() - startedAt);
      } catch (error) {
        // Une langue en panne ne retient pas les autres ni le texte d'origine.
        errors[language] = error.message;
      }
    }
    return { translations, timings, errors };
  }

  const recognizer = await createRecognizer({
    onPartial: (partial) => onEvent(partialEvent(partial.segmentId, spokenLanguage, partial.text)),
    onFinal: (final) => {
      chain = chain.then(async () => {
        const { translations, timings, errors } = await translateAll(final.text);
        onEvent(finalEvent(final.segmentId, spokenLanguage, final.text, translations));
        onMeasure?.({ ...final, translateMs: timings, translateErrors: errors });
      });
    }
  });

  return {
    recognizerId: recognizer.id,
    translatorId: translator?.id || null,
    pushAudio: (samples) => recognizer.pushAudio(samples),
    async flush() {
      await recognizer.flush();
      await chain;
    },
    async close() {
      await recognizer.close();
      await chain;
      await translator?.close();
    }
  };
}
