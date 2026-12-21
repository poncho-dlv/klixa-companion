import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSignedMessage, sha512OfFile, verifyUpdateFile } from '../desktop/update-signature.js';

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyBase64 = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');
  return { publicKeyBase64, privateKey };
}

async function signedInstaller(content = 'installeur factice') {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'klixa-update-'));
  const filePath = path.join(dir, 'Klixa-Companion-Setup-1.0.0.exe');
  writeFileSync(filePath, content);
  const keys = keyPair();
  const sha512 = await sha512OfFile(filePath);
  const signature = sign(null, buildSignedMessage('1.0.0', sha512), keys.privateKey).toString('base64');
  return { filePath, signature, ...keys };
}

test('accepte un installeur signé par la clé attendue', async () => {
  const { filePath, signature, publicKeyBase64 } = await signedInstaller();
  assert.equal(await verifyUpdateFile({ filePath, version: '1.0.0', signature, publicKeyBase64 }), null);
});

test('refuse un installeur modifié après signature', async () => {
  const { filePath, signature, publicKeyBase64 } = await signedInstaller();
  writeFileSync(filePath, 'installeur piégé');
  assert.match(await verifyUpdateFile({ filePath, version: '1.0.0', signature, publicKeyBase64 }), /invalide/);
});

test('refuse une signature présentée pour une autre version', async () => {
  const { filePath, signature, publicKeyBase64 } = await signedInstaller();
  assert.match(await verifyUpdateFile({ filePath, version: '9.9.9', signature, publicKeyBase64 }), /invalide/);
});

test('refuse une signature faite avec une autre clé', async () => {
  const { filePath, signature } = await signedInstaller();
  const other = keyPair();
  assert.match(await verifyUpdateFile({ filePath, version: '1.0.0', signature, publicKeyBase64: other.publicKeyBase64 }), /invalide/);
});

test('échoue fermé sans clé, sans signature ou avec des données illisibles', async () => {
  const { filePath, signature, publicKeyBase64 } = await signedInstaller();
  assert.match(await verifyUpdateFile({ filePath, version: '1.0.0', signature, publicKeyBase64: null }), /clé publique/);
  assert.match(await verifyUpdateFile({ filePath, version: '1.0.0', signature: undefined, publicKeyBase64 }), /klixaSignature/);
  assert.match(await verifyUpdateFile({ filePath, version: undefined, signature, publicKeyBase64 }), /version/);
  assert.match(await verifyUpdateFile({ filePath, version: '1.0.0', signature, publicKeyBase64: 'AAAA' }), /impossible/);
  assert.match(await verifyUpdateFile({ filePath: `${filePath}.absent`, version: '1.0.0', signature, publicKeyBase64 }), /impossible/);
});
