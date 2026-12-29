// Fenêtre d'essai des sous-titres au micro (POC, lot 0). Isolée du compagnon : rien ne part vers
// Klixa, les sous-titres s'affichent ici avec les mesures.
//   npm run mic              essai au micro
//   npm run mic:self-test    essai automatique, la voix française du modèle servant de faux micro
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { recognitionPaths } from '../lib/model-store.js';

const { app, BrowserWindow, ipcMain, session, utilityProcess } = electron;
const here = path.dirname(fileURLToPath(import.meta.url));
const selfTest = process.argv.includes('--self-test');
const SELF_TEST_TIMEOUT_MS = 60_000;

if (selfTest) {
  // Faux micro de Chromium : le fichier est lu en boucle à la place d'un vrai périphérique.
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
  app.commandLine.appendSwitch('use-file-for-fake-audio-capture', path.join(recognitionPaths().testWavs, 'fr.wav'));
}

let window = null;
let engine = null;

function toWindow(message) {
  if (window && !window.isDestroyed()) window.webContents.send('captions:message', message);
}

async function saveReport(report) {
  const dir = path.join(here, '..', 'sessions');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  await writeFile(file, JSON.stringify(report, null, 2));
  return file;
}

let selfTestDone = false;

function finishSelfTest(ok, detail) {
  // L'arrêt de l'application ferme le moteur : ne pas le compter comme une panne.
  if (selfTestDone) return;
  selfTestDone = true;
  console.log(ok ? `ESSAI RÉUSSI : ${detail}` : `ESSAI ÉCHOUÉ : ${detail}`);
  app.exit(ok ? 0 : 1);
}

function startEngine() {
  engine = utilityProcess.fork(path.join(here, 'engine.mjs'), [], { serviceName: 'Klixa sous-titres (POC)' });
  engine.on('message', async (message) => {
    if (message.type === 'stopped') {
      message.file = await saveReport(message.report).catch(() => null);
    }
    toWindow(message);
    if (!selfTest) return;
    if (message.type === 'error') finishSelfTest(false, message.message);
    if (message.type === 'event' && message.event.type === 'Captions.Final') {
      const { text, translations } = message.event;
      console.log(`[fr] ${text}\n[en] ${translations.en}\n[es] ${translations.es}`);
      finishSelfTest(Boolean(text && translations.en && translations.es), 'micro, moteur et traduction répondent');
    }
  });
  engine.on('exit', (code) => {
    engine = null;
    toWindow({ type: 'error', message: `Le moteur s'est arrêté (code ${code}).` });
    if (selfTest) finishSelfTest(false, `moteur arrêté (code ${code})`);
  });
}

app.whenReady().then(() => {
  // Micro seulement, et pour cette fenêtre seulement.
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const audioOnly = (details.mediaTypes || []).every((type) => type === 'audio');
    callback(permission === 'media' && audioOnly && contents === window?.webContents);
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission) => permission === 'media' && contents === window?.webContents);

  ipcMain.on('captions:start', (_event, config) => engine?.postMessage({ type: 'start', config }));
  ipcMain.on('captions:stop', () => engine?.postMessage({ type: 'stop' }));
  ipcMain.on('captions:audio', (_event, samples) => engine?.postMessage({ type: 'audio', samples }));

  startEngine();
  window = new BrowserWindow({
    width: 980,
    height: 760,
    show: !selfTest,
    title: 'Sous-titres en direct (essai)',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false }
  });
  window.loadFile(path.join(here, 'index.html'), selfTest ? { query: { selftest: '1' } } : undefined);
  if (selfTest) {
    window.webContents.on('console-message', (details) => console.log(`fenêtre : ${details.message}`));
    setTimeout(() => finishSelfTest(false, 'aucun sous-titre en une minute'), SELF_TEST_TIMEOUT_MS);
  }
});

app.on('window-all-closed', () => {
  engine?.kill();
  app.quit();
});
