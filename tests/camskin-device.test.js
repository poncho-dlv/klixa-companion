import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCameraDevice } from '../desktop/camskin/camera-device.js';

const source = (file) => fs.readFile(new URL(`../${file}`, import.meta.url), 'utf8');

async function sandbox(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'klixa-camera-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const dllPath = path.join(dir, 'livree.dll');
  await fs.writeFile(dllPath, 'version 1');
  const calls = [];
  const reg = async (args) => { calls.push(args); };
  const baseDir = path.join(dir, 'copies');
  return { dllPath, baseDir, calls, reg, device: createCameraDevice({ dllPath, baseDir, reg }) };
}

test('caméra virtuelle : enregistre une copie de la DLL, pour l’utilisateur courant seulement', async (t) => {
  const { device, calls, baseDir } = await sandbox(t);
  const target = await device.install();
  assert.ok(target.startsWith(baseDir + path.sep));
  assert.equal(await fs.readFile(target, 'utf8'), 'version 1');
  assert.ok(calls.every(([verb, key]) => verb === 'add' && key.startsWith('HKCU\\Software\\Classes\\CLSID\\')));
  const inproc = calls.find(([, key, flag]) => key.endsWith('\\InprocServer32') && flag === '/ve');
  assert.equal(inproc[inproc.indexOf('/d') + 1], target);
  assert.equal(await device.install(), target);
});

test('caméra virtuelle : une mise à jour enregistre la nouvelle DLL et supprime l’ancienne copie', async (t) => {
  const { device, dllPath, baseDir } = await sandbox(t);
  const before = await device.install();
  await fs.writeFile(dllPath, 'version 2');
  const after = await device.install();
  assert.notEqual(after, before);
  assert.deepEqual(await fs.readdir(baseDir), [path.basename(path.dirname(after))]);
});

test('caméra virtuelle : le retrait passe même si une clé manque', async (t) => {
  const { dllPath, baseDir, device } = await sandbox(t);
  await device.install();
  const deleted = [];
  const reg = async ([verb, key]) => {
    deleted.push([verb, key]);
    throw new Error('clé introuvable');
  };
  await createCameraDevice({ dllPath, baseDir, reg }).remove();
  assert.equal(deleted.length, 2);
  assert.ok(deleted.every(([verb]) => verb === 'delete'));
  assert.deepEqual(await fs.readdir(baseDir), []);
});

test('caméra virtuelle : DLL absente (développement) = échec sans toucher au registre', async (t) => {
  const { baseDir, calls, reg } = await sandbox(t);
  await assert.rejects(createCameraDevice({ dllPath: path.join(baseDir, 'absente.dll'), baseDir, reg }).install());
  assert.deepEqual(calls, []);
});

test('caméra virtuelle : le désinstalleur retire les clés que l’application pose', async (t) => {
  const { device, calls } = await sandbox(t);
  await device.remove();
  const nsis = await source('build/installer.nsh');
  for (const [, key] of calls) assert.ok(nsis.includes(`DeleteRegKey HKCU "${key.replace('HKCU\\', '')}"`), key);
  // L'identifiant doit être celui que la DLL sert.
  const [, classId] = calls.at(-1);
  const declared = (await source('native/klixa-camera/src/softcam/softcam.cpp')).match(/\{[0-9A-F-]{36}\}/)[0];
  assert.ok(classId.endsWith(declared));
});
