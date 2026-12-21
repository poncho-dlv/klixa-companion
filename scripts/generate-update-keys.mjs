// Génère la paire de clés ed25519 qui signe les mises à jour (une seule fois).
//   node scripts/generate-update-keys.mjs [fichier-de-la-clé-privée]
// - écrit la clé PUBLIQUE dans desktop/update-public-key.js (à commiter) ;
// - écrit la clé PRIVÉE dans un fichier HORS du dépôt (par défaut dans le dossier
//   utilisateur), à copier dans le secret GitHub Actions UPDATE_SIGNING_KEY, à sauvegarder
//   dans un gestionnaire de mots de passe, puis à supprimer du disque.
// Refuse d'écraser une clé publique existante : en changer couperait les mises à jour
// automatiques de tous les compagnons déjà installés.
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicKeyFile = path.join(root, 'desktop', 'update-public-key.js');
const privateKeyFile = path.resolve(process.argv[2] || path.join(os.homedir(), 'klixa-update-signing-key.txt'));

const source = readFileSync(publicKeyFile, 'utf8');
if (!/export const UPDATE_PUBLIC_KEY = null;/.test(source)) {
  console.error(`Une clé publique est déjà présente dans ${publicKeyFile} : rien n'est généré.`);
  process.exit(1);
}
if (privateKeyFile.startsWith(root + path.sep)) {
  console.error('La clé privée ne doit pas être écrite dans le dépôt.');
  process.exit(1);
}
if (existsSync(privateKeyFile)) {
  console.error(`${privateKeyFile} existe déjà : rien n'est écrasé.`);
  process.exit(1);
}

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const publicRaw = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');
const privateDer = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');

writeFileSync(privateKeyFile, privateDer + '\n', { mode: 0o600, flag: 'wx' });
writeFileSync(publicKeyFile, source.replace(
  'export const UPDATE_PUBLIC_KEY = null;',
  `export const UPDATE_PUBLIC_KEY = '${publicRaw}';`
));

console.log(`Clé publique écrite dans ${path.relative(root, publicKeyFile)} : ${publicRaw}`);
console.log(`Clé privée écrite dans ${privateKeyFile}`);
console.log('Étapes suivantes : secret GitHub UPDATE_SIGNING_KEY, sauvegarde, puis suppression du fichier.');
