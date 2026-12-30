// Téléchargement des modèles des sous-titres : chaque fichier est écrit à côté, contrôlé (taille et
// empreinte), puis seulement mis à sa place. Un fichier coupé ou modifié n'est jamais chargé.
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

async function isInstalled(dir, file) {
  try {
    return (await stat(path.join(dir, file.path))).size === file.bytes;
  } catch {
    return false;
  }
}

/**
 * Fichiers absents du dossier, ou dont la taille n'est pas la bonne.
 * @param {string} dir dossier des modèles
 * @param {ReadonlyArray<import('./model-catalog.js').ModelFile>} files
 */
export async function missingModelFiles(dir, files) {
  const missing = [];
  for (const file of files) {
    if (!(await isInstalled(dir, file))) missing.push(file);
  }
  return missing;
}

async function downloadFile(dir, file, { fetchImpl, signal, onBytes }) {
  const target = path.join(dir, file.path);
  const partial = `${target}.part`;
  await mkdir(path.dirname(target), { recursive: true });
  const response = await fetchImpl(file.url, { redirect: 'follow', signal });
  if (!response.ok || !response.body) throw new Error(`Téléchargement refusé (${response.status}) : ${file.path}`);
  const hash = createHash('sha256');
  let received = 0;
  // Empreinte et avancement calculés dans la chaîne elle-même : un écouteur `data` posé à côté
  // ferait couler le flux avant que l'écriture soit branchée, et les premiers octets seraient perdus.
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      received += chunk.length;
      onBytes(chunk.length);
      callback(null, chunk);
    }
  });
  try {
    await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(partial), { signal });
    if (received !== file.bytes) throw new Error(`Téléchargement incomplet (${received} octets sur ${file.bytes}) : ${file.path}`);
    if (hash.digest('hex') !== file.sha256) throw new Error(`Empreinte inattendue : ${file.path}`);
    await rename(partial, target);
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
}

/**
 * Télécharge ce qui manque. Ne fait rien si tout est là.
 * @param {object} options
 * @param {string} options.dir dossier des modèles
 * @param {ReadonlyArray<import('./model-catalog.js').ModelFile>} options.files
 * @param {(progress: { received: number, total: number }) => void} [options.onProgress]
 * @param {AbortSignal} [options.signal]
 * @param {typeof fetch} [options.fetchImpl]
 * @returns {Promise<{ downloaded: number }>} nombre de fichiers téléchargés
 */
export async function ensureModels({ dir, files, onProgress, signal, fetchImpl = fetch }) {
  const missing = await missingModelFiles(dir, files);
  const total = missing.reduce((sum, file) => sum + file.bytes, 0);
  let received = 0;
  for (const file of missing) {
    await downloadFile(dir, file, {
      fetchImpl,
      signal,
      onBytes(count) {
        received += count;
        onProgress?.({ received, total });
      }
    });
  }
  return { downloaded: missing.length };
}
