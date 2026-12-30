// Brique de traduction du POC : Bergamot (moteur de Firefox, WASM, MPL-2.0) avec les modèles de
// Mozilla (MPL-2.0) déjà téléchargés. Aucune requête réseau ici : tout est lu sur le disque.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker as NodeWorker } from 'node:worker_threads';
import { BatchTranslator, TranslatorBacking } from '@browsermt/bergamot-translator/translator.js';
import { translationDir } from './model-store.js';
import { PIVOT, translationRoute } from './translation-route.js';

// Le premier appel charge le moteur et un ou deux modèles : large.
const TRANSLATE_TIMEOUT_MS = 30_000;
const WORKER_FILE = fileURLToPath(new URL('./bergamot-worker.cjs', import.meta.url));

function toArrayBuffer(buffer) {
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

// Même forme que le `Worker` du navigateur attendu par le paquet, mais sur notre fichier de
// démarrage (bergamot-worker.cjs explique pourquoi celui du paquet ne convient pas).
class BergamotWorker {
  #worker = new NodeWorker(WORKER_FILE);

  addEventListener(name, callback) {
    this.#worker.on(name, (data) => callback({ data }));
  }

  postMessage(message) {
    this.#worker.postMessage(message);
  }

  terminate() {
    return this.#worker.terminate();
  }
}

class LocalBacking extends TranslatorBacking {
  async loadWorker() {
    // Le paquet crée son fil par le `Worker` global : le nôtre le temps de la création.
    const previous = globalThis.Worker;
    globalThis.Worker = BergamotWorker;
    try {
      return await super.loadWorker();
    } finally {
      globalThis.Worker = previous;
    }
  }

  // Appelée par le constructeur parent : le registre se résume aux paires installées.
  async loadModelRegistery() {
    return this.options.pairs.map(([from, to]) => ({ from, to }));
  }

  async loadTranslationModel({ from, to }) {
    const dir = translationDir(from, to);
    const [model, shortlist, vocab] = await Promise.all(
      ['model', 'shortlist', 'vocab'].map(async (part) => toArrayBuffer(await readFile(path.join(dir, part))))
    );
    return { model, shortlist, vocabs: [vocab], config: {} };
  }
}

/**
 * @param {object} options
 * @param {string[][]} options.pairs paires installées (`[['fr', 'en'], …]`)
 * @returns {import('../../../src/captions/contracts.js').Translator}
 */
export function createBergamotTranslator({ pairs }) {
  let failure = null;
  const onerror = (error) => { failure = error; };
  // Les options du moteur sont envoyées telles quelles au fil d'exécution WASM : que des données.
  const backing = new LocalBacking({ pairs, pivotLanguage: PIVOT, downloadTimeout: 0 });
  backing.onerror = onerror;
  const translator = new BatchTranslator({ workers: 1, batchSize: 1, onerror }, backing);

  return {
    id: 'bergamot-wasm/mozilla-base-memory',
    async translate(text, from, to) {
      if (from === to || !text.trim()) return text;
      if (!translationRoute(from, to, pairs)) throw new Error(`Pas de route de traduction ${from} vers ${to}`);
      if (failure) throw failure;
      // Bergamot enchaîne lui-même les deux modèles quand il faut passer par le pivot.
      // Une panne du fil WASM ne rejette pas la demande en cours : délai de garde.
      let timer;
      const guard = new Promise((_, reject) => {
        timer = setTimeout(() => reject(failure || new Error(`Traduction ${from} vers ${to} sans réponse`)), TRANSLATE_TIMEOUT_MS);
      });
      try {
        const response = await Promise.race([translator.translate({ from, to, text, html: false }), guard]);
        return String(response?.target?.text ?? '').trim();
      } finally {
        clearTimeout(timer);
      }
    },
    close: () => translator.delete()
  };
}
