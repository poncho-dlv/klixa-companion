import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

function fsyncDirectory(directory) {
  if (process.platform === 'win32') return;
  const descriptor = fs.openSync(directory, 'r');
  try {
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

/**
 * Écrit `content` dans `file` sans jamais laisser un fichier à moitié écrit : fichier
 * temporaire privé (0600) synchronisé sur disque, renommé par-dessus la cible, puis
 * dossier synchronisé. En cas d'échec, la cible reste intacte et le temporaire est retiré.
 */
export function atomicWriteFile(file, content) {
  const directory = path.dirname(file);
  fs.mkdirSync(directory, { recursive: true });
  const temporary = path.join(directory, `.${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`);
  let descriptor;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(descriptor, content, 'utf8');
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.renameSync(temporary, file);
    fsyncDirectory(directory);
  } catch (error) {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch { /* déjà fermé */ }
    }
    try { fs.unlinkSync(temporary); } catch { /* rien à nettoyer */ }
    throw error;
  }
}
