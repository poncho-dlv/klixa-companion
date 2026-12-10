import { readFileSync } from 'node:fs';

// Version du protocole compagnon ↔ cloud (cf. protocol/messages.md, section « Versions »).
// Un changement ADDITIF (nouvelle commande, champ optionnel) ne la change pas : les
// `capabilities` du `hello` suffisent. Seul un changement CASSANT l'incrémente, côté
// serveur d'abord (il parle N et N-1), puis ici.

/** Version la plus récente que ce compagnon sait parler (envoyée à l'upgrade). */
export const COMPANION_PROTOCOL_VERSION = 1;
/** Version la plus ancienne qu'il accepte encore côté serveur (serveur trop vieux sinon). */
export const MIN_SERVER_PROTOCOL_VERSION = 1;
/** Fermeture du cloud : compagnon trop ancien pour ce serveur (calqué sur HTTP 426). */
export const OUTDATED_CLOSE_CODE = 4426;

export const PROTOCOL_HEADER = 'x-klixa-companion-protocol';
export const APP_VERSION_HEADER = 'x-klixa-companion-version';

function readPackageVersion() {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : '';
  } catch {
    return '';
  }
}

/** Version de l'application (package.json, aussi dans l'asar de l'app desktop). */
export const APP_VERSION = readPackageVersion();

/**
 * En-têtes de version du handshake WebSocket.
 * @param {string} [appVersion]
 * @returns {Record<string, string>}
 */
export function protocolHeaders(appVersion = APP_VERSION) {
  return {
    [PROTOCOL_HEADER]: String(COMPANION_PROTOCOL_VERSION),
    ...(appVersion ? { [APP_VERSION_HEADER]: appVersion } : {}),
  };
}

/**
 * Vrai si le serveur annonce une fenêtre que ce compagnon ne sait plus parler (serveur
 * resté en arrière après une montée cassante côté compagnon). Absente = serveur d'avant
 * le versionnement, qui parle le protocole 1.
 * @param {unknown} serverProtocol champ `serverProtocol` du message `connected`
 */
export function isServerTooOld(serverProtocol) {
  const max = serverProtocol && typeof serverProtocol === 'object' ? Number(serverProtocol.max) : 1;
  return Number.isInteger(max) && max < MIN_SERVER_PROTOCOL_VERSION;
}
