import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigStore } from '../desktop/config-store.js';

function encryptedStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(`secure:${value}`, 'utf8'),
    decryptString: (value) => value.toString('utf8').replace(/^secure:/, '')
  };
}

test('ConfigStore remplace atomiquement la configuration et relit les secrets', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'klixa-config-store-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const store = new ConfigStore(directory, { storage: encryptedStorage() });

  store.save({ CLOUD_WS_URL: 'wss://one', HUE_APP_KEY: 'cle-1' });
  store.save({ CLOUD_WS_URL: 'wss://two', HUE_APP_KEY: 'cle-2' });

  assert.equal(store.load().HUE_APP_KEY, 'cle-2');
  assert.equal(store.load().CLOUD_WS_URL, 'wss://two');
  assert.equal(fs.readdirSync(directory).filter((name) => name.endsWith('.tmp')).length, 0);
  const onDisk = fs.readFileSync(store.file, 'utf8');
  assert.match(onDisk, /encrypted:/);
  assert.doesNotMatch(onDisk, /cle-2/);
});

test('ConfigStore purge l’ancien état mesh SmallRig (support retiré) dès le chargement', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'klixa-config-store-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const store = new ConfigStore(directory, { storage: encryptedStorage() });
  fs.writeFileSync(store.file, JSON.stringify({ CLOUD_WS_URL: 'wss://one', SMALLRIG_MESH_STATE: 'encrypted:abcd' }), 'utf8');

  const loaded = store.load();
  assert.equal('SMALLRIG_MESH_STATE' in loaded, false);
  assert.equal(loaded.CLOUD_WS_URL, 'wss://one');
  assert.doesNotMatch(fs.readFileSync(store.file, 'utf8'), /SMALLRIG_MESH_STATE/);
});

test('ConfigStore ne masque plus un fichier corrompu', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'klixa-config-store-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const store = new ConfigStore(directory, { storage: encryptedStorage() });
  fs.writeFileSync(store.file, '{invalide', 'utf8');

  assert.throws(() => store.load(), /Configuration locale illisible/);
});

test('ConfigStore resserre les permissions d’un fichier existant', {
  skip: process.platform === 'win32'
}, (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'klixa-config-store-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const store = new ConfigStore(directory, { storage: encryptedStorage() });
  fs.writeFileSync(store.file, '{}\n', { encoding: 'utf8', mode: 0o644 });
  fs.chmodSync(store.file, 0o644);

  store.load();
  assert.equal(fs.statSync(store.file).mode & 0o777, 0o600);
});

test('ConfigStore.recover met de côté un fichier corrompu sans le supprimer, puis repart d’une config vide', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'klixa-config-store-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const store = new ConfigStore(directory, { storage: encryptedStorage() });
  fs.writeFileSync(store.file, '{invalide', 'utf8');

  const { value, lostSecrets, backupFile } = store.recover({ now: () => 1234 });
  assert.deepEqual(value, {});
  assert.deepEqual(lostSecrets, []);
  assert.equal(backupFile, `${store.file}.corrupt-1234`);
  assert.equal(fs.readFileSync(backupFile, 'utf8'), '{invalide');
  assert.deepEqual(store.load(), {});
});

test('ConfigStore.recover ne vide que les secrets indéchiffrables (profil copié sur un autre PC)', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'klixa-config-store-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const origin = new ConfigStore(directory, { storage: encryptedStorage() });
  origin.save({ CLOUD_WS_URL: 'wss://one', LANGUAGE: 'fr', COMPANION_TOKEN: 'token', HUE_APP_KEY: 'cle' });
  // Autre machine : la clé de chiffrement n'est plus la même.
  const storage = {
    ...encryptedStorage(),
    decryptString: () => { throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.'); }
  };
  const store = new ConfigStore(directory, { storage });
  assert.throws(() => store.load(), /Impossible de déchiffrer/);

  const { value, lostSecrets, backupFile } = store.recover();
  assert.equal(backupFile, null);
  assert.deepEqual(lostSecrets.sort(), ['COMPANION_TOKEN', 'HUE_APP_KEY']);
  assert.equal(value.CLOUD_WS_URL, 'wss://one');
  assert.equal(value.LANGUAGE, 'fr');
  assert.equal(value.COMPANION_TOKEN, '');
  assert.equal(store.load().CLOUD_WS_URL, 'wss://one');
});
