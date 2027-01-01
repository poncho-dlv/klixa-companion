// Essai d'un skin depuis un fichier du PC, avant de le publier : il ne se voit que dans l'aperçu du
// compagnon, jamais dans OBS, et Klixa n'en sait rien. Le fichier est relu dès qu'il change (nouvel
// export), et rien n'en est copié sur le disque.
import fs from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { createLogger } from '../../logger.js';
import { MODEL_FILE, MODEL_MAX_BYTES, readSkinSettings } from './skin-store.js';

const log = createLogger('camskin-trial');

/** Adresse locale du skin à l'essai. */
export const TRIAL_PREFIX = '/models/trial/';
/** Identifiant du skin à l'essai dans les pages ; Klixa ne peut pas le poser (`normalizeSkin`). */
const TRIAL_ID = 'trial';
// Modèle en base64 dans un paquet du store, plus son texte.
const PACKAGE_MAX_BYTES = Math.ceil(MODEL_MAX_BYTES / 3) * 4 + 64 * 1024;
const DATA_RE = /^data:(?:model\/gltf-binary|application\/octet-stream);base64,/;
const WATCH_MS = 1000;

function checkGlb(glb) {
  if (glb.length > MODEL_MAX_BYTES) throw new Error('modèle trop lourd');
  if (glb.length < 20 || glb.toString('latin1', 0, 4) !== 'glTF') throw new Error('ce n’est pas un modèle .glb');
  // Longueur écrite dans l'en-tête : un export en cours d'écriture est refusé, puis relu.
  if (glb.readUInt32LE(8) !== glb.length) throw new Error('modèle incomplet');
  return glb;
}

/**
 * Lit un modèle `.glb` seul (noms d'os et d'expressions standards) ou un paquet du store (`klixaSkin`).
 * @param {string} file
 * @returns {Promise<{ name: string, settings: object, glb: Buffer }>}
 */
export async function readSkinFile(file) {
  if ((await stat(file)).size > PACKAGE_MAX_BYTES) throw new Error('fichier trop lourd');
  const content = await readFile(file);
  const fileName = path.basename(file).replace(/(?:\.klixa-skin)?\.[^.]+$/, '');
  if (!/\.json$/i.test(file)) return { name: fileName, settings: readSkinSettings(), glb: checkGlb(content) };
  const raw = JSON.parse(content.toString('utf8'));
  if (raw?.klixaSkin !== 1 || typeof raw.model !== 'string' || !DATA_RE.test(raw.model)) throw new Error('ce n’est pas un paquet de skin');
  return {
    name: (typeof raw.name === 'string' && raw.name.trim().slice(0, 80)) || fileName,
    settings: readSkinSettings(raw.settings),
    glb: checkGlb(Buffer.from(raw.model.slice(raw.model.indexOf(',') + 1), 'base64'))
  };
}

/** @param {{ watchMs?: number }} [options] */
export function createSkinTrial({ watchMs = WATCH_MS } = {}) {
  let skin = null;
  let watched = null;
  // Change à chaque lecture : la page recharge alors le modèle.
  let revision = 0;
  let invalid = false;
  const listeners = new Set();
  const notify = () => { for (const listener of listeners) listener(); };

  const unwatch = () => {
    if (watched) fs.unwatchFile(watched, reload);
    watched = null;
  };

  async function reload(current) {
    // Fichier retiré le temps d'un nouvel export : le modèle déjà lu reste à l'essai.
    if (!current.nlink || !current.size) return;
    const file = watched;
    try {
      const next = await readSkinFile(file);
      if (watched !== file) return;
      skin = next;
      revision++;
      invalid = false;
      notify();
    } catch (error) {
      if (watched !== file) return;
      invalid = true;
      log.warn('Skin à l’essai illisible', error.message);
    }
  }

  return {
    /** Met un fichier à l'essai. Illisible : lève, et l'essai en cours continue. */
    async open(file) {
      const next = await readSkinFile(file);
      unwatch();
      skin = next;
      revision++;
      invalid = false;
      watched = file;
      fs.watchFile(file, { interval: watchMs, persistent: false }, reload);
      notify();
    },
    close() {
      unwatch();
      skin = null;
      invalid = false;
      notify();
    },
    /** @returns {{ name: string, invalid: boolean }} nom vide sans essai ; `invalid` : dernier export illisible */
    state: () => ({ name: skin?.name ?? '', invalid }),
    /** Le skin à l'essai pour la fenêtre de suivi, ou null. */
    page: () => (skin ? { id: TRIAL_ID, label: skin.name, model: `${TRIAL_PREFIX}${revision}/manifest.json`, body: true } : null),
    /** @returns {{ manifest: object } | { content: Buffer } | null} */
    resolve(pathname) {
      const [asked, name, ...rest] = pathname.slice(TRIAL_PREFIX.length).split('/');
      if (!skin || asked !== String(revision) || rest.length) return null;
      if (name === 'manifest.json') return { manifest: { ...skin.settings, model: MODEL_FILE } };
      return name === MODEL_FILE ? { content: skin.glb } : null;
    },
    /** @returns {() => void} désabonnement */
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
}
