// Signe l'installeur d'une release avec la clé privée ed25519 (CI uniquement).
//   UPDATE_SIGNING_KEY=<pkcs8 DER base64> node scripts/sign-update.mjs [dossier-release]
// Recalcule le SHA-512 de l'installeur, vérifie qu'il correspond à latest.yml, signe,
// puis VÉRIFIE la signature avec la clé publique embarquée dans l'app avant d'écrire le
// champ dans latest.yml : une clé privée qui ne correspond pas à la clé publique ferait
// refuser la mise à jour par tous les compagnons, donc la release échoue ici à la place.
// N'utilise que des modules Node intégrés (aucune dépendance npm dans le job qui a le secret).
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildSignedMessage, sha512OfFile, SIGNATURE_FIELD, verifyUpdateFile } from '../desktop/update-signature.js';
import { UPDATE_PUBLIC_KEY } from '../desktop/update-public-key.js';

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

// latest.yml est écrit par electron-builder : on ne lit que les clés de premier niveau
// (sans indentation), pas besoin d'un parseur YAML.
function topLevel(yml, key) {
  const match = yml.match(new RegExp(`^${key}: *'?([^'\\n]+)'?$`, 'm'));
  return match ? match[1].trim() : null;
}

const releaseDir = path.resolve(process.argv[2] || 'release');
const ymlPath = path.join(releaseDir, 'latest.yml');
const yml = readFileSync(ymlPath, 'utf8');

if (topLevel(yml, SIGNATURE_FIELD)) fail(`${SIGNATURE_FIELD} déjà présent dans latest.yml`);
if (!UPDATE_PUBLIC_KEY) fail('Aucune clé publique dans desktop/update-public-key.js (voir scripts/generate-update-keys.mjs)');
if (!process.env.UPDATE_SIGNING_KEY) fail('Secret UPDATE_SIGNING_KEY absent');

const version = topLevel(yml, 'version');
const installerName = topLevel(yml, 'path');
const expectedSha512 = topLevel(yml, 'sha512');
if (!version || !installerName || !expectedSha512) fail('latest.yml incomplet (version, path ou sha512)');
if (path.basename(installerName) !== installerName) fail(`Nom d'installeur suspect : ${installerName}`);

const installerPath = path.join(releaseDir, installerName);
const sha512 = await sha512OfFile(installerPath);
if (sha512 !== expectedSha512) fail(`Le SHA-512 de ${installerName} ne correspond pas à latest.yml`);

let privateKey;
try {
  privateKey = createPrivateKey({ key: Buffer.from(process.env.UPDATE_SIGNING_KEY.trim(), 'base64'), format: 'der', type: 'pkcs8' });
} catch (error) {
  fail(`UPDATE_SIGNING_KEY illisible : ${error.message}`);
}
const signature = sign(null, buildSignedMessage(version, sha512), privateKey).toString('base64');

const problem = await verifyUpdateFile({ filePath: installerPath, version, signature, publicKeyBase64: UPDATE_PUBLIC_KEY });
if (problem) fail(`La signature ne passe pas la vérification de l'app : ${problem}`);

writeFileSync(ymlPath, `${yml.replace(/\n*$/, '\n')}${SIGNATURE_FIELD}: '${signature}'\n`);
console.log(`${installerName} (v${version}) signé ; signature vérifiée avec la clé publique embarquée.`);
