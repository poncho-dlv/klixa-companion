import { t } from './i18n/core.js';

// Erreurs renvoyées aux clients (serveur HTTP local, ACK vers le cloud, /health).
// Seul un message écrit pour l'utilisateur sort tel quel : il est marqué `expose`.
// Le reste (erreur système, d'une bibliothèque, bug) peut contenir une IP du LAN, un
// chemin ou une pile : le client reçoit un message générique et le détail reste au log.

const MAX_PUBLIC_MESSAGE_LENGTH = 500;

/** Erreur destinée à l'utilisateur : son message peut être renvoyé au client. */
export function userError(message, code) {
  const error = new Error(message);
  error.expose = true;
  if (code) error.code = code;
  return error;
}

/** `{ error, code }` sûr à renvoyer à un client pour `err`. */
export function toPublicError(err) {
  if (err?.expose === true && typeof err.message === 'string') {
    const code = typeof err.code === 'string' && err.code ? err.code : undefined;
    return { error: err.message.slice(0, MAX_PUBLIC_MESSAGE_LENGTH), ...(code ? { code } : {}) };
  }
  return { error: t('errors.internalError'), code: 'INTERNAL_ERROR' };
}

/** Résultat de healthcheck sûr à renvoyer : les erreurs internes des intégrations masquées. */
export function toPublicHealth(integrations) {
  return Object.fromEntries(Object.entries(integrations || {}).map(([id, entry]) => {
    if (!entry || entry.ok !== false || entry.error === undefined) return [id, entry];
    const { error, errorExposed, ...rest } = entry;
    return [id, { ...rest, error: errorExposed ? error : t('errors.internalError') }];
  }));
}
