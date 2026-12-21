import { t } from './i18n/core.js';
import { userError } from './public-error.js';

// Validation des payloads de commande, partagée par le registre et les intégrations.
// Toute erreur de forme porte le code INVALID_PAYLOAD (erreur utilisateur, renvoyée telle
// quelle au cloud ou au client local) ; les intégrations gardent leurs règles métier
// (couleur, lampes, durées bornées...) mais lisent leurs champs avec ces helpers.

export const INVALID_PAYLOAD = 'INVALID_PAYLOAD';
const DEFAULT_MAX_LENGTH = 512;

/** Erreur de payload invalide, avec le message destiné à l'utilisateur. */
export function invalidPayload(message) {
  return userError(message, INVALID_PAYLOAD);
}

/** Payload d'une commande : absent → `{}` ; tout autre chose qu'un objet est refusé. */
export function normalizePayload(payload) {
  if (payload === undefined || payload === null) return {};
  if (typeof payload !== 'object' || Array.isArray(payload)) throw invalidPayload(t('errors.payloadNotObject'));
  return payload;
}

function readString(payload, keys, maxLength) {
  for (const key of keys) {
    const value = payload[key];
    if (value === undefined || value === null || value === '') continue;
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    if (typeof value !== 'string') throw invalidPayload(t('errors.payloadFieldNotString', { field: key }));
    const trimmed = value.trim();
    if (trimmed.length > maxLength) throw invalidPayload(t('errors.payloadFieldTooLong', { field: key, max: maxLength }));
    if (trimmed) return trimmed;
  }
  return '';
}

/**
 * Champ texte obligatoire (chaîne, ou nombre converti), lu dans le premier des `keys`
 * présent, sans espaces autour. Absent ou vide → `missingMessage`.
 */
export function requiredString(payload, keys, missingMessage, { maxLength = DEFAULT_MAX_LENGTH } = {}) {
  const value = readString(payload, Array.isArray(keys) ? keys : [keys], maxLength);
  if (!value) throw invalidPayload(missingMessage);
  return value;
}

/** Champ texte facultatif : `''` s'il est absent, refusé s'il n'est pas une chaîne. */
export function optionalString(payload, keys, { maxLength = DEFAULT_MAX_LENGTH } = {}) {
  return readString(payload, Array.isArray(keys) ? keys : [keys], maxLength);
}
