import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFile } from './atomic-file.js';

/**
 * Branche une persistance durable pour le mode headless (écriture atomique) : sans fichier explicite,
 * générer un token échoue plutôt que de laisser le registre disparaître silencieusement
 * au prochain redémarrage (perte de tokens déjà distribués à des scripts en prod).
 */
export function configureHeadlessDeviceTokensState(devicesConfig, { cwd = process.cwd() } = {}) {
  if (!devicesConfig?.enabled) return devicesConfig;

  const configuredPath = String(devicesConfig.tokensFile || '').trim();
  if (!configuredPath) {
    devicesConfig.onTokensChange = async () => {
      const error = new Error('DEVICES_TOKENS_FILE est obligatoire en mode headless pour persister les tokens des appareils');
      error.code = 'DEVICES_TOKENS_FILE_REQUIRED';
      throw error;
    };
    return devicesConfig;
  }

  const file = path.resolve(cwd, configuredPath);
  try {
    fs.chmodSync(file, 0o600);
    devicesConfig.tokensJson = fs.readFileSync(file, 'utf8').trim();
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw new Error(`État des tokens device illisible (${file}) : ${error.message}`, { cause: error });
    }
  }

  devicesConfig.onTokensChange = async (tokensJson) => {
    atomicWriteFile(file, `${tokensJson}\n`);
  };
  devicesConfig.tokensFile = file;
  return devicesConfig;
}
