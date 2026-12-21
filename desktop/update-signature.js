// Signature des mises à jour par notre propre clé ed25519, indépendante de la signature
// Authenticode : un certificat partagé par de nombreux projets ne prouve pas
// qu'un installeur vient de NOUS ; seule la clé privée (secret GitHub Actions) le peut.
//
// La CI signe (scripts/sign-update.mjs) le message ci-dessous et écrit la signature dans
// latest.yml (champ `klixaSignature`). Avant d'accepter un installeur téléchargé, l'app
// recalcule elle-même son SHA-512 et vérifie la signature avec la clé publique embarquée.
// Le message lie la version : un installeur signé ne peut pas être présenté comme une
// autre version.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';

export const SIGNATURE_FIELD = 'klixaSignature';
const MESSAGE_PREFIX = 'klixa-companion-update/v1';

export function buildSignedMessage(version, sha512) {
  return Buffer.from(`${MESSAGE_PREFIX}\n${version}\n${sha512}\n`, 'utf8');
}

export function sha512OfFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha512');
    createReadStream(filePath)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('base64')));
  });
}

// Clé publique : les 32 octets bruts ed25519, en base64.
function publicKeyFromBase64(rawBase64) {
  const raw = Buffer.from(rawBase64, 'base64');
  if (raw.length !== 32) throw new Error('Clé publique ed25519 invalide (32 octets attendus)');
  return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') }, format: 'jwk' });
}

// Retourne null si l'installeur est authentique, sinon la raison du refus (contrat de
// electron-updater pour verifyUpdateCodeSignature). Échoue fermé dans tous les cas douteux.
export async function verifyUpdateFile({ filePath, version, signature, publicKeyBase64 }) {
  if (!publicKeyBase64) return 'aucune clé publique de mise à jour embarquée';
  if (!version) return 'version de la mise à jour inconnue';
  if (typeof signature !== 'string' || !signature) return `champ ${SIGNATURE_FIELD} absent de latest.yml`;
  try {
    const key = publicKeyFromBase64(publicKeyBase64);
    const sha512 = await sha512OfFile(filePath);
    const ok = verify(null, buildSignedMessage(version, sha512), key, Buffer.from(signature, 'base64'));
    return ok ? null : 'signature ed25519 invalide';
  } catch (error) {
    return `vérification impossible : ${error.message}`;
  }
}
