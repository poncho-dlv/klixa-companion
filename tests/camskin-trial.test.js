// Essai d'un skin depuis un fichier : lecture, relecture à chaque export, servi au suivi seul.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { createCamskinIntegration } from '../src/integrations/camskin.js';
import { createSkinTrial, readSkinFile } from '../src/integrations/camskin/skin-trial.js';

// En-tête glTF binaire : signature, version 2, longueur totale.
function glb(text, declared) {
  const body = Buffer.from(text.padEnd(20));
  const header = Buffer.alloc(12);
  header.write('glTF', 'latin1');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(declared ?? 12 + body.length, 8);
  return Buffer.concat([header, body]);
}
const packageOf = (content, patch = {}) => JSON.stringify({
  klixaSkin: 1, name: 'Renard', model: `data:model/gltf-binary;base64,${content.toString('base64')}`,
  settings: { jaw: { node: 'Jaw' }, body: { model: '../x.glb' } }, ...patch
});

async function makeDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'klixa-essai-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
async function until(check, what) {
  for (let i = 0; i < 300 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(check(), what);
}

test('fichier : modèle seul ou paquet du store, réglages de la norme seulement', async (t) => {
  const dir = await makeDir(t);
  const file = async (name, content) => {
    await fs.writeFile(path.join(dir, name), content);
    return path.join(dir, name);
  };
  const model = glb('a');
  assert.deepEqual(await readSkinFile(await file('mon renard.glb', model)), { name: 'mon renard', settings: { avatar: {} }, glb: model });
  assert.deepEqual(await readSkinFile(await file('r.klixa-skin.json', packageOf(model))), { name: 'Renard', settings: { jaw: { node: 'Jaw' }, avatar: {} }, glb: model });
  assert.equal((await readSkinFile(await file('sans nom.klixa-skin.json', packageOf(model, { name: 3 })))).name, 'sans nom');
  for (const [name, content, reason] of [
    ['faux.glb', Buffer.from('bonjour tout le monde, pas un modèle'), /pas un modèle/],
    ['coupe.glb', glb('a', 999), /incomplet/],
    ['gros.glb', Buffer.alloc(25 * 1024 * 1024), /trop lourd/],
    ['enorme.json', Buffer.alloc(33 * 1024 * 1024), /trop lourd/],
    ['mascotte.json', '{"klixaMascot":1}', /pas un paquet/],
    ['adresse.json', packageOf(model, { model: 'https://exemple.fr/a.glb' }), /pas un paquet/],
    ['reglages.json', packageOf(model, { settings: { jaw: {} } }), /jaw/],
    ['texte.json', 'bonjour', /JSON/]
  ]) await assert.rejects(readSkinFile(await file(name, content)), reason, name);
});

test('nouvel export : relu tout seul, illisible il laisse le précédent', async (t) => {
  const dir = await makeDir(t);
  const file = path.join(dir, 'renard.glb');
  await fs.writeFile(file, glb('un'));
  const trial = createSkinTrial({ watchMs: 20 });
  t.after(() => trial.close());
  assert.deepEqual([trial.page(), trial.state()], [null, { name: '', invalid: false }]);
  let changes = 0;
  const forget = trial.onChange(() => { changes++; });

  await trial.open(file);
  const first = trial.page();
  assert.deepEqual(first, { id: 'trial', label: 'renard', model: '/models/trial/1/manifest.json', body: true });
  await assert.rejects(trial.open(path.join(dir, 'absent.glb')));
  assert.deepEqual(trial.page(), first, 'un mauvais choix garde l’essai en cours');

  await fs.writeFile(file, glb('coupé', 9999));
  await until(() => trial.state().invalid, 'export illisible signalé');
  assert.deepEqual(trial.page(), first);

  const second = glb('deuxième export');
  await fs.writeFile(file, second);
  await until(() => trial.page().model !== first.model, 'rechargé');
  assert.equal(trial.state().invalid, false);
  assert.equal(trial.resolve(first.model), null, 'ancienne adresse fermée');
  assert.deepEqual(trial.resolve(trial.page().model.replace('manifest.json', 'model.glb')).content, second);
  assert.equal(trial.resolve(`${trial.page().model}/x`), null);

  await fs.rm(file);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(trial.state().invalid, false, 'fichier retiré : le modèle lu reste');
  assert.equal(changes, 2);
  forget();
  trial.close();
  assert.deepEqual([trial.page(), changes], [null, 2]);
});

test('intégration : annoncé au suivi seul, jamais à l’overlay, ni posable par Klixa', async (t) => {
  const dir = await makeDir(t);
  const file = path.join(dir, 'renard.klixa-skin.json');
  const model = glb('a');
  await fs.writeFile(file, packageOf(model));
  const skinTrial = createSkinTrial();
  t.after(() => skinTrial.close());
  const camskin = createCamskinIntegration({ port: 0, skinTrial });
  await camskin.start();
  t.after(() => camskin.stop());
  const open = (role) => {
    const messages = [];
    const ws = new WebSocket(`ws://127.0.0.1:${camskin.port}/ws?role=${role}`);
    ws.on('message', (data) => messages.push(JSON.parse(data)));
    t.after(() => ws.terminate());
    return messages;
  };
  const tracker = open('tracker');
  const overlay = open('overlay');
  const trials = (messages) => messages.filter(({ type }) => type === 'trial').map(({ skin }) => skin?.label ?? null);
  await until(() => trials(tracker).length === 1 && overlay.length > 0, 'pages reliées');

  await skinTrial.open(file);
  await until(() => trials(tracker).length === 2, 'essai annoncé');
  const late = open('tracker');
  await until(() => trials(late).length === 1, 'suivi ouvert après');
  assert.deepEqual([trials(tracker), trials(late)], [[null, 'Renard'], ['Renard']]);

  const at = `http://127.0.0.1:${camskin.port}${skinTrial.page().model}`;
  assert.deepEqual(await (await fetch(at)).json(), { jaw: { node: 'Jaw' }, avatar: {}, model: 'model.glb' });
  const served = await fetch(at.replace('manifest.json', 'model.glb'));
  assert.equal(served.headers.get('content-type'), 'model/gltf-binary');
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), model);
  assert.equal((await fetch(at.replace('/trial/', '/trial/9'))).status, 404);

  assert.equal(JSON.stringify(overlay).includes('trial'), false);
  assert.equal((await camskin.commands['camskin.list-skins']()).skins.length, 0);
  await assert.rejects(camskin.commands['camskin.set-skin']({ skin: 'trial' }), (error) => error.code === 'INVALID_SKIN');

  skinTrial.close();
  await until(() => trials(tracker).length === 3, 'fin annoncée');
  assert.equal(trials(tracker)[2], null);
});
