// Skins du store installés dans l'espace : Klixa en donne la liste (`camskin.sync-skins`), ce module
// télécharge les modèles, les contrôle et les garde sur le PC. Un skin reste utilisable hors ligne.
//
// Le nom d'un fichier est l'empreinte de son contenu : deux versions au même modèle se partagent un
// fichier, et rien de ce que Klixa envoie ne sert de chemin.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFile } from '../../atomic-file.js';
import { createLogger } from '../../logger.js';
import { invalidPayload } from '../../payload.js';
import { t } from '../../i18n/core.js';
import { normalizeSkinManifest } from './web/skin-manifest.js';

const log = createLogger('camskin-store');

/** Adresse locale des skins du store, sous `/models/` comme ceux livrés avec l'application. */
export const STORE_PREFIX = '/models/store/';
export const MODEL_FILE = 'model.glb';
export const MODEL_MAX_BYTES = 24 * 1024 * 1024;
const SKINS_MAX = 100;
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const RETRY_MS = 60 * 1000;
const ID_RE = /^ci_[A-Za-z0-9_-]{10,20}$/;
const VERSION_RE = /^[0-9]+(?:\.[0-9]+){0,3}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
// Seuls réglages d'un skin du store (docs/skin-package-norme.md, dépôt Klixa).
const SETTINGS_KEYS = ['avatar', 'jaw', 'eyes', 'breath', 'texture', 'stabilize', 'morphGains', 'morphGain', 'light'];

/**
 * @typedef {{ id: string, name: string, version: string, sha256: string, bytes: number, settings: object }} StoreSkin
 */

/**
 * Réglages de la norme, les autres clés écartées ; toujours un personnage entier.
 * @throws {Error} réglages refusés par le moteur
 */
export function readSkinSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const settings = Object.fromEntries(SETTINGS_KEYS.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]));
  settings.avatar ??= {};
  normalizeSkinManifest({ ...settings, model: MODEL_FILE });
  return settings;
}

/**
 * Skin annoncé par Klixa, ou null s'il est mal formé ou inutilisable par ce compagnon.
 * @returns {StoreSkin|null}
 */
export function normalizeStoreSkin(raw) {
  const { id, name, version, sha256, bytes } = raw || {};
  if (!ID_RE.test(id) || !VERSION_RE.test(version) || !SHA256_RE.test(sha256)) return null;
  if (!Number.isInteger(bytes) || bytes <= 0 || bytes > MODEL_MAX_BYTES) return null;
  let settings;
  try {
    settings = readSkinSettings(raw.settings);
  } catch (err) {
    log.warn(`Skin ${id} ignoré`, err.message);
    return null;
  }
  return { id, name: String(name || '').trim().slice(0, 80) || id, version, sha256, bytes, settings };
}

/** Origine HTTP de Klixa, déduite de l'adresse de la liaison ; '' si elle est absente ou invalide. */
export function cloudOrigin(cloudUrl) {
  try {
    const url = new URL(cloudUrl);
    const protocol = { 'wss:': 'https:', 'ws:': 'http:' }[url.protocol];
    return protocol ? `${protocol}//${url.host}` : '';
  } catch {
    return '';
  }
}

/**
 * @param {object} options
 * @param {string} options.dir dossier des modèles et de leur liste
 * @param {string} options.origin origine de Klixa (`cloudOrigin`) : seule adresse jointe
 * @param {() => void} [options.onChange] la liste des skins prêts a changé
 * @param {typeof fetch} [options.fetchImpl]
 * @param {number} [options.retryMs]
 */
export function createSkinStore({ dir, origin, onChange = () => {}, fetchImpl = fetch, retryMs = RETRY_MS }) {
  const indexFile = path.join(dir, 'skins.json');
  const modelPath = (skin) => path.join(dir, `${skin.sha256}.glb`);
  /** @type {Map<string, StoreSkin>} skins prêts, modèle présent */
  let ready = new Map();
  /** @type {StoreSkin[]} derniers skins demandés par Klixa */
  let wanted = [];
  const failed = new Set();
  let running = null;
  let again = false;
  let retryTimer = null;
  const stopping = new AbortController();

  function hasModel(skin) {
    try {
      return fs.statSync(modelPath(skin)).size === skin.bytes;
    } catch {
      return false;
    }
  }

  function load() {
    let saved;
    try {
      saved = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
    } catch {
      return;
    }
    const skins = (Array.isArray(saved) ? saved : []).map(normalizeStoreSkin).filter((skin) => skin && hasModel(skin));
    ready = new Map(skins.map((skin) => [skin.id, skin]));
    wanted = skins;
  }

  const sameSkin = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  function publish(next) {
    const before = [...ready.values()];
    const after = [...next.values()];
    if (sameSkin(before, after)) return;
    ready = next;
    try {
      atomicWriteFile(indexFile, JSON.stringify(after));
    } catch (err) {
      log.error('Liste des skins non enregistrée', err.message);
    }
    onChange();
  }

  async function download(skin) {
    const url = `${origin}/api/public/skins/${encodeURIComponent(skin.id)}/${encodeURIComponent(skin.version)}/${MODEL_FILE}`;
    const signal = AbortSignal.any([stopping.signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]);
    const response = await fetchImpl(url, { redirect: 'error', signal });
    if (!response.ok || !response.body) throw new Error(`réponse ${response.status}`);
    const chunks = [];
    let received = 0;
    for await (const chunk of response.body) {
      received += chunk.length;
      if (received > skin.bytes) throw new Error('fichier plus gros qu’annoncé');
      chunks.push(chunk);
    }
    const content = Buffer.concat(chunks);
    if (createHash('sha256').update(content).digest('hex') !== skin.sha256) throw new Error('empreinte inattendue');
    if (content.toString('latin1', 0, 4) !== 'glTF') throw new Error('ce n’est pas un modèle .glb');
    await mkdir(dir, { recursive: true });
    const partial = `${modelPath(skin)}.part`;
    await writeFile(partial, content);
    await rename(partial, modelPath(skin));
  }

  // Modèles d'anciennes versions ou de skins retirés, téléchargements interrompus.
  async function removeUnused() {
    const kept = new Set([...ready.values(), ...wanted].map((skin) => `${skin.sha256}.glb`));
    for (const name of await readdir(dir).catch(() => [])) {
      if (!/^[0-9a-f]{64}\.glb(?:\.part)?$/.test(name) || kept.has(name)) continue;
      // Un fichier encore lu (antivirus, page qui charge) sera retiré la fois suivante.
      await rm(path.join(dir, name), { force: true }).catch(() => {});
    }
  }

  // Skins demandés et présents. L'ancienne version reste affichable tant que la nouvelle n'est pas là.
  function publishPresent() {
    publish(new Map(wanted.flatMap((skin) => {
      const current = hasModel(skin) ? skin : ready.get(skin.id);
      return current ? [[skin.id, current]] : [];
    })));
  }

  async function pass() {
    const list = wanted;
    for (const skin of list) {
      if (stopping.signal.aborted || wanted !== list) return;
      if (hasModel(skin)) {
        failed.delete(skin.id);
        continue;
      }
      try {
        await download(skin);
        failed.delete(skin.id);
        if (wanted !== list) return;
        publishPresent();
        log.info(`Skin « ${skin.name} » ${skin.version} téléchargé`);
      } catch (err) {
        if (stopping.signal.aborted) return;
        failed.add(skin.id);
        log.warn(`Skin « ${skin.name} » non téléchargé`, err.message);
      }
    }
    await removeUnused();
  }

  async function run() {
    do {
      again = false;
      await pass();
    } while (again && !stopping.signal.aborted);
  }

  function start() {
    clearTimeout(retryTimer);
    if (running) {
      again = true;
      return running;
    }
    running = run()
      .catch((err) => log.error('Skins du store non synchronisés', err.message))
      .finally(() => {
        running = null;
        if (stopping.signal.aborted || !failed.size) return;
        retryTimer = setTimeout(start, retryMs);
        retryTimer.unref?.();
      });
    return running;
  }

  function status() {
    return wanted.map((skin) => {
      const isReady = sameSkin(ready.get(skin.id), skin);
      const state = isReady ? 'ready' : failed.has(skin.id) ? 'failed' : 'downloading';
      return { id: skin.id, version: skin.version, state, usable: ready.has(skin.id) };
    });
  }

  load();

  return {
    /** @returns {StoreSkin[]} skins prêts */
    list: () => [...ready.values()],
    has: (id) => ready.has(id),
    /**
     * Adopte la liste envoyée par Klixa. Les téléchargements continuent après le retour : `done` les attend.
     * @returns {{ skins: ReturnType<typeof status>, done: Promise<void> }}
     */
    sync(list) {
      if (!Array.isArray(list) || list.length > SKINS_MAX) throw invalidPayload(t('errors.camskinInvalidList'));
      const byId = new Map(list.map(normalizeStoreSkin).filter(Boolean).map((skin) => [skin.id, skin]));
      wanted = [...byId.values()];
      for (const id of failed) if (!byId.has(id)) failed.delete(id);
      // Un skin retiré disparaît tout de suite, même si un autre est en cours de téléchargement.
      publishPresent();
      const done = start();
      return { skins: status(), done };
    },
    status,
    /** Adresse locale du manifeste : elle change avec la version, la page recharge alors le modèle. */
    manifestUrl: (skin) => `${STORE_PREFIX}${skin.id}/${skin.version}/manifest.json`,
    /**
     * Contenu demandé par une page sous `STORE_PREFIX`.
     * @returns {{ manifest: object } | { file: string } | null}
     */
    resolve(pathname) {
      const [id, version, name, ...rest] = pathname.slice(STORE_PREFIX.length).split('/');
      const skin = ready.get(id);
      if (!skin || skin.version !== version || rest.length) return null;
      if (name === 'manifest.json') return { manifest: { ...skin.settings, model: MODEL_FILE } };
      return name === MODEL_FILE ? { file: modelPath(skin) } : null;
    },
    async stop() {
      clearTimeout(retryTimer);
      stopping.abort();
      await running;
    }
  };
}
