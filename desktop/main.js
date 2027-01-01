import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import os from 'node:os';
import { randomUUID, randomBytes } from 'node:crypto';
import electron from 'electron';
import { createConfig } from '../src/config.js';
import { startCompanion } from '../src/runtime.js';
import { createHueIntegration, registerHueBridge } from '../src/integrations/hue.js';
import { normalizeLightIds } from '../src/integrations/light-utils.js';
import { isLoopbackHost } from '../src/local-server.js';
import { createSerialQueue } from '../src/serial-queue.js';
import { ConfigStore } from './config-store.js';
import { createCaptionsController } from './captions-controller.js';
import {
  buildElevatedLauncherCommand,
  buildFirewallRemovalScript,
  buildFirewallRuleScript,
  firewallAction,
  isAllowedCloudWsUrl,
  isTrustedRendererUrl,
  parsePort,
  pickFormConfig,
  planRuntimeUpdate,
  resolvePairingBaseUrl
} from './main-helpers.js';
import { createCameraDevice } from './camskin/camera-device.js';
import { createSkinTrial } from '../src/integrations/camskin/skin-trial.js';
import { createPairingPoller, PAIRING_REQUEST_TIMEOUT_MS } from './pairing-poller.js';
import electronUpdaterPkg from 'electron-updater';
import { SIGNATURE_FIELD, verifyUpdateFile } from './update-signature.js';
import { UPDATE_PUBLIC_KEY } from './update-public-key.js';
import { createLogger, setLogFile } from '../src/logger.js';
import { t, setLanguage, resolveLanguage } from '../src/i18n/core.js';

const { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, session, shell, Tray, utilityProcess } = electron;
const directory = path.dirname(fileURLToPath(import.meta.url));
const RENDERER_FILE = path.join(directory, 'renderer', 'index.html');
const logDir = path.join(app.getPath('userData'), 'logs');
setLogFile(path.join(logDir, 'companion.log'));
const log = createLogger('desktop');

process.on('uncaughtException', (error) => {
  log.error('uncaughtException', error.stack || error.message);
  app.quit();
});
process.on('unhandledRejection', (reason) => {
  log.error('unhandledRejection', reason?.stack || String(reason));
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  log.warn('Verrou instance unique refuse, une instance tourne deja');
  app.quit();
  process.exit(0);
}

let window;
let tray;
let runtime;
let store;
let status = { running: false, message: t('status.starting') };
let quitting = false;
// Statut du handshake cloud (distinct de `status` : le runtime local peut demarrer
// sans que la liaison WS au serveur Klixa soit etablie). Pilote l'affichage des
// sections d'integration dans le renderer (masquees tant que non connecte).
let cloudStatus = { connected: false, features: {} };
// Statut connecte/deconnecte par integration (OBS, Streamer.bot, fumee, Hue), pousse
// par polling depuis runtime.js (cf. onIntegrationStatus). Cle = id d'integration,
// absente si l'integration est desactivee dans la config.
let integrationStatus = {};
// Début de la diffusion en cours dans OBS (ms), null hors live : label « En direct » de la fenêtre.
let streamStartedAt = null;
// Statut du mecanisme de mise a jour (idle/checking/downloading/ready/error), pousse
// au renderer pour afficher une banniere. `ready` = redemarrage necessaire pour
// appliquer (autoUpdater.quitAndInstall), propose via un bouton plutot que d'attendre
// une fermeture complete (l'app reste en tray, un `quit` reel peut se faire attendre).
let updateState = { phase: 'idle' };
// Sous-titres en direct : créé une fois la config lisible, cf. createCaptions().
let captions = null;
// Qui écoute les sous-titres en plus de la fenêtre : l'intégration `captions` du runtime courant.
const captionsSubscribers = new Set();
// Vrai quand l'écoute en cours a été lancée par le début de la diffusion : elle s'arrête avec elle.
let captionsAutoStarted = false;

function trayImage() {
  return nativeImage.createFromPath(path.join(directory, 'icon.ico')).resize({ width: 16, height: 16 });
}

function showWindow() {
  window?.show();
  window?.focus();
}

// --- Skins camera : fenetre de suivi du visage -------------------------------------------
// La page `tracker.html` (servie par l'integration camskin) ouvre la camera, fait le suivi
// et envoie les donnees a l'overlay OBS. Elle vit dans une fenetre du compagnon toujours cachee,
// ouverte pour un skin, l'apercu ou la photo du decor, detruite des qu'elle ne sert
// plus (la camera est alors liberee). `backgroundThrottling: false` : sans ca, Chromium
// ralentit une fenetre cachee a ~1 image/s.
let trackerWindow = null;
// Port servi à la fenêtre de suivi à sa création : si le port CamSkin change, la page
// chargée vise un serveur qui n'existe plus (et une origine qui n'a plus la caméra).
let trackerWindowPort = null;
let trackingDemand = false;
// Fin d'un skin sur la caméra virtuelle : la fenêtre envoie encore des images le temps qu'OBS masque la source.
const TRACKER_LINGER_MS = 1500;
let trackerCloseTimer = null;
let camskinPort = 4777;

function isCamskinOrigin(value) {
  try {
    const url = new URL(value);
    return url.hostname === '127.0.0.1' && url.port === String(camskinPort);
  } catch {
    return false;
  }
}

function destroyTrackerWindow() {
  if (trackerWindow && !trackerWindow.isDestroyed()) trackerWindow.destroy();
  trackerWindow = null;
}

// Sortie « caméra virtuelle » (réglage CAMSKIN_CAMERA) : la fenêtre de suivi pousse l'image
// composée vers le périphérique « Klixa Camera ». Le préchargement charge la DLL du périphérique,
// ce qu'un bac à sable interdit : la fenêtre n'est sortie du bac à sable que dans ce mode, et la
// page reste isolée (contextIsolation), elle ne reçoit que `window.klixaCamera`.
let camskinCamera = false;
let trackerWindowCamera = false;

function cameraDllPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'klixa-camera', 'klixa-camera.dll')
    : path.join(directory, '..', 'native', 'klixa-camera', 'dist', 'klixa-camera.dll');
}

function trackerWebPreferences() {
  const base = { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false };
  if (!camskinCamera) return base;
  return {
    ...base,
    sandbox: false,
    preload: path.join(directory, 'camskin', 'camera-preload.cjs'),
    additionalArguments: [`--klixa-camera-dll=${cameraDllPath()}`]
  };
}

function ensureTrackerWindow() {
  if (trackerWindow && !trackerWindow.isDestroyed()) {
    if (trackerWindowPort === camskinPort && trackerWindowCamera === camskinCamera) return trackerWindow;
    destroyTrackerWindow();
  }
  trackerWindowPort = camskinPort;
  trackerWindowCamera = camskinCamera;
  const created = new BrowserWindow({
    width: 960,
    height: 600,
    show: false,
    webPreferences: trackerWebPreferences()
  });
  trackerWindow = created;
  created.loadURL(`http://127.0.0.1:${camskinPort}/tracker.html`);
  // `closed` d'une fenêtre remplacée (port changé) arrive après la création de la
  // suivante : ne pas oublier celle-ci, qui tiendrait la caméra hors de tout contrôle.
  created.on('closed', () => { if (trackerWindow === created) trackerWindow = null; });
  created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  created.webContents.on('will-navigate', (event) => event.preventDefault());
  return trackerWindow;
}

// Appelee par l'integration camskin : un skin vient d'etre active (true) ou retire (false).
function setTrackingDemand(needed) {
  trackingDemand = needed;
  clearTimeout(trackerCloseTimer);
  if (needed) ensureTrackerWindow();
  else if (trackerWindowCamera) trackerCloseTimer = setTimeout(closeIdleTracker, TRACKER_LINGER_MS);
  else closeIdleTracker();
}

function closeIdleTracker() {
  if (!takingPlate && !previewing && !trackingDemand) destroyTrackerWindow();
}

// --- Photo du décor vide -------------------------------------------------------------------
// Prise depuis la page « Skins caméra » : la fenêtre de suivi, cachée, ouvre la caméra, puis un compte
// à rebours laisse au streamer le temps de sortir du champ.
const PLATE_COUNTDOWN_S = 5;
const PLATE_CAMERA_TIMEOUT_MS = 20000;
let takingPlate = false;

const plateFile = () => path.join(app.getPath('userData'), 'camskin', 'plate.jpg');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Vignette de la photo gardée, vide s'il n'y en a pas.
function plateThumbnail() {
  const image = nativeImage.createFromPath(plateFile());
  return image.isEmpty() ? '' : image.resize({ width: 640 }).toDataURL();
}

async function takePlate() {
  if (takingPlate) return { ok: false };
  takingPlate = true;
  try {
    const page = ensureTrackerWindow().webContents;
    const failed = sleep(PLATE_CAMERA_TIMEOUT_MS).then(() => { throw new Error('caméra sans image'); });
    failed.catch(() => {});
    await Promise.race([page.executeJavaScript('window.camskin.ready()'), failed]);
    for (let left = PLATE_COUNTDOWN_S; left > 0; left--) {
      window?.webContents.send('camskin:plate-countdown', left);
      await sleep(1000);
    }
    const photo = await page.executeJavaScript('window.camskin.capture()');
    await mkdir(path.dirname(plateFile()), { recursive: true });
    await writeFile(plateFile(), Buffer.from(photo.slice(photo.indexOf(',') + 1), 'base64'));
    return { ok: true, thumbnail: plateThumbnail() };
  } catch (error) {
    log.warn('Photo du décor impossible', error.message);
    return { ok: false };
  } finally {
    takingPlate = false;
    closeIdleTracker();
  }
}

// Vrai tant que des images partent vers « Klixa Camera » : la source n'est visible dans OBS qu'à ce moment.
let cameraOutput = false;

function syncObsCamera() {
  runtime?.dispatch('obs.set-klixa-camera-visible', { visible: cameraOutput })
    .catch((error) => log.warn('Source Klixa Camera non basculée dans OBS', error.message));
}

function onCameraOutput(active) {
  cameraOutput = active;
  syncObsCamera();
}

let cameraDevice = null;
const cameraDeviceQueue = createSerialQueue();

// Déclare (ou retire) la caméra virtuelle auprès de Windows selon les réglages : elle s'installe donc avec
// la mise à jour, sans action du streamer.
function syncCameraDevice(enabled) {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) return;
  cameraDevice ??= createCameraDevice({ dllPath: cameraDllPath(), baseDir: path.join(process.env.LOCALAPPDATA, 'klixa-camera') });
  cameraDeviceQueue.run(() => (enabled ? cameraDevice.install() : cameraDevice.remove()))
    .catch((error) => log.error('Klixa Camera non enregistrée', error.message));
}

// Aperçu de la page « Skins caméra » : elle demande les images une à une ; sans demande, la caméra se referme.
const PREVIEW_IDLE_MS = 2000;
let previewing = false;
let previewTimer = null;

// Skin à l'essai : gardé ici et non dans l'intégration, qu'un enregistrement des réglages recrée.
const skinTrial = createSkinTrial();

async function trySkin() {
  const { canceled, filePaths } = await dialog.showOpenDialog(window, {
    title: t('camskin.trialStart'), properties: ['openFile'], filters: [{ name: t('camskin.trialFilter'), extensions: ['glb', 'json'] }]
  });
  if (canceled || !filePaths.length) return { canceled: true };
  try {
    await skinTrial.open(filePaths[0]);
    return { ok: true, name: skinTrial.state().name };
  } catch (error) {
    log.warn('Essai de skin impossible', error.message);
    return { ok: false };
  }
}

async function cameraPreview() {
  previewing = true;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    previewing = false;
    closeIdleTracker();
  }, PREVIEW_IDLE_MS);
  const page = ensureTrackerWindow().webContents;
  const frame = page.isLoading() ? { image: '', cameras: [], camera: '', failed: false, trial: '' } : await page.executeJavaScript('window.camskin.preview()');
  // Nouvel export illisible : l'aperçu montre encore le précédent, mais l'échec se dit.
  return skinTrial.state().invalid ? { ...frame, trial: 'failed' } : frame;
}

// --- Sous-titres en direct -----------------------------------------------------------------
// Réglages gardés dans la config locale, hors du gros formulaire (comme la langue) : les changer
// ne redémarre pas le runtime.
function loadCaptionsPrefs() {
  const values = store.load();
  return {
    microphoneId: String(values.CAPTIONS_MIC_ID || ''),
    microphoneLabel: String(values.CAPTIONS_MIC_LABEL || ''),
    language: String(values.CAPTIONS_LANGUAGE || resolveLanguage(values.LANGUAGE)),
    // Le texte reconnu n'est écrit sur le disque (transcription) que si le streamer le demande.
    keepText: values.CAPTIONS_KEEP_TEXT === true,
    autoStart: values.CAPTIONS_AUTO_START === true,
    nativeCaptions: values.CAPTIONS_NATIVE === true,
    // Autorise Klixa à garder le texte et le niveau de la voix pour proposer et sous-titrer des clips.
    clipsData: values.CAPTIONS_CLIPS === true,
    // Source d'OBS dont la coupure met en pause : `auto`, `none` ou son nom.
    obsSource: String(values.CAPTIONS_OBS_SOURCE || 'auto')
  };
}

function saveCaptionsPrefs(prefs) {
  store.save({
    ...store.load(),
    CAPTIONS_MIC_ID: prefs.microphoneId,
    CAPTIONS_MIC_LABEL: prefs.microphoneLabel,
    CAPTIONS_LANGUAGE: prefs.language,
    CAPTIONS_KEEP_TEXT: prefs.keepText,
    CAPTIONS_AUTO_START: prefs.autoStart,
    CAPTIONS_NATIVE: prefs.nativeCaptions,
    CAPTIONS_CLIPS: prefs.clipsData,
    CAPTIONS_OBS_SOURCE: prefs.obsSource
  });
}

function createCaptions() {
  const captionsDir = path.join(app.getPath('userData'), 'captions');
  return createCaptionsController({
    electron: { BrowserWindow, ipcMain, utilityProcess },
    modelsDir: path.join(captionsDir, 'models'),
    sessionsDir: path.join(captionsDir, 'sessions'),
    transcriptsDir: path.join(captionsDir, 'transcriptions'),
    loadPrefs: loadCaptionsPrefs,
    savePrefs: saveCaptionsPrefs,
    // OBS absent, désactivé ou non connecté : pas de micro d'OBS, on retombe sur celui du système.
    getObsMicrophones: async () => (runtime ? (await runtime.dispatch('obs.get-microphones', {})).microphones : []),
    sendNativeCaption: async (text) => runtime?.dispatch('obs.send-caption', { text }),
    onState(state) {
      window?.webContents.send('captions:state', state);
      for (const subscriber of captionsSubscribers) subscriber.onState(state);
    },
    onEvent(event) {
      window?.webContents.send('captions:event', event);
      for (const subscriber of captionsSubscribers) subscriber.onEvent(event);
    },
    onLevels(levels) {
      for (const subscriber of captionsSubscribers) subscriber.onLevels?.(levels);
    },
    log: createLogger('captions')
  });
}

// Ce que l'intégration `captions` du runtime voit des sous-titres (src/integrations/captions.js).
const captionsBackend = {
  getState: () => captions.getState(),
  subscribe(listeners) {
    captionsSubscribers.add(listeners);
    return () => captionsSubscribers.delete(listeners);
  }
};

// Les sous-titres font partie du plan de l'espace : sans liaison à Klixa ou sans la
// fonctionnalité, on n'ouvre pas le micro (le serveur ne relaierait de toute façon rien).
function captionsAllowed() {
  return cloudStatus.connected === true && cloudStatus.features?.captions === true;
}

function captionsIdle() {
  const phase = captions?.getState().phase;
  return phase === 'idle' || phase === 'error';
}

// « Démarrer avec la diffusion » : l'écoute part quand OBS commence à diffuser, et s'arrête avec.
async function autoStartCaptions() {
  if (!captions || !loadCaptionsPrefs().autoStart || !captionsAllowed() || !captionsIdle()) return;
  captionsAutoStarted = true;
  await captions.start();
}

function setStreamStartedAt(startedAt) {
  streamStartedAt = startedAt;
  window?.webContents.send('live:status', streamStartedAt);
  captions?.setStreamStartedAt(startedAt);
}

function onRuntimeEvent(payload) {
  if (payload?.event?.source !== 'Obs') return;
  if (payload.event.type === 'StreamingStarted') setStreamStartedAt(Date.now());
  if (payload.event.type === 'StreamingStopped') setStreamStartedAt(null);
  if (payload.event.type === 'StreamingStarted') {
    autoStartCaptions().catch((error) => log.warn('Démarrage automatique des sous-titres impossible', error.message));
  } else if (payload.event.type === 'StreamingStopped' && captionsAutoStarted) {
    captionsAutoStarted = false;
    captions.stop().catch((error) => log.warn('Arrêt automatique des sous-titres impossible', error.message));
  }
}

// Micros du streamer dans OBS (src/integrations/obs-microphone.js). Source suivie coupée : l'écoute
// se met en pause, micro fermé. OBS perdu : une écoute lancée par la diffusion s'arrête, faute de savoir si
// le live continue et si le micro est coupé ; elle repart si OBS revient en pleine diffusion.
function onObsMicrophoneState(state) {
  captions?.setObsMicrophoneState(state);
  if (state.connected) {
    syncStreamStart().catch(() => {});
    autoStartCaptionsIfStreaming().catch(() => {});
  } else {
    setStreamStartedAt(null);
  }
  if (!state.connected && captions && captionsAutoStarted) {
    captionsAutoStarted = false;
    captions.stop().catch((error) => log.warn('Arrêt automatique des sous-titres impossible', error.message));
  }
}

// Compagnon lancé (ou relié) alors que la diffusion est déjà en cours : pas d'event à attendre.
async function autoStartCaptionsIfStreaming() {
  if (!runtime || !loadCaptionsPrefs().autoStart || !captionsAllowed() || !captionsIdle()) return;
  const status = await runtime.dispatch('obs.get-regie-status', {});
  if (status?.health?.active === true) await autoStartCaptions();
}

// Début de la diffusion relu dans OBS : le compagnon a pu être lancé en plein live.
async function syncStreamStart() {
  if (!runtime) return;
  const status = await runtime.dispatch('obs.get-regie-status', {});
  setStreamStartedAt(status?.health?.active === true ? Date.now() - (Number(status.health.durationMs) || 0) : null);
}

function createWindow() {
  window = new BrowserWindow({
    width: 1040,
    height: 740,
    minWidth: 360, // un quart d’écran Windows, même à 125 % (styles.css : menu en icônes)
    minHeight: 600,
    title: 'Klixa Companion',
    show: false,
    backgroundColor: '#11151F', // --bg-base (styles.css) : pas d'éclair blanc à l'ouverture
    webPreferences: {
      preload: path.join(directory, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  window.setMenuBarVisibility(false);
  window.loadFile(RENDERER_FILE);
  // Un fichier glissé-déposé sur la fenêtre la ferait naviguer vers lui : l'IHM
  // disparaîtrait (pas de bouton retour) et la page déposée hériterait du pont
  // `window.klixa` (le preload est réinjecté à chaque navigation).
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('will-redirect', (event) => event.preventDefault());
  window.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      window.hide();
    }
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
}

function updateStatus(next) {
  status = next;
  window?.webContents.send('runtime:status', status);
  tray?.setToolTip(`Klixa Companion - ${status.message}`);
}

function updateCloudStatus(next) {
  const wasOutdated = cloudStatus.companionOutdated === true;
  const couldCaption = captionsAllowed();
  cloudStatus = { connected: false, features: {}, ...next };
  window?.webContents.send('cloud:status', cloudStatus);
  // Le cloud refuse cette version (fermeture 4426) : on cherche la mise à jour tout de
  // suite plutôt qu'au prochain check horaire ; le téléchargement et le prompt suivent.
  if (cloudStatus.companionOutdated === true && !wasOutdated) triggerUpdateCheck?.();
  // OBS absent ou non connecté : rien à faire, le début de la diffusion préviendra.
  if (!couldCaption && captionsAllowed()) autoStartCaptionsIfStreaming().catch(() => {});
}

function updateIntegrationStatus(next) {
  integrationStatus = next || {};
  window?.webContents.send('integration:status', integrationStatus);
}

function pushUpdateState(next) {
  updateState = next;
  window?.webContents.send('update:status', updateState);
}

// Lance un script PowerShell en administrateur (UAC) pour gérer la règle de pare-feu
// des appareils LAN (cf. desktop/main-helpers.js : règle limitée aux profils privé et
// domaine et au sous-réseau local). Le script passe par un .ps1 temporaire plutôt qu'en
// ligne (échappement à travers PowerShell -> Start-Process -> PowerShell élevé -> netsh).
// Le code de sortie du processus élevé est propagé : un échec de netsh (service pare-feu
// arrêté, stratégie de groupe) rejette, au lieu de marquer la règle « configurée ».
// Best-effort côté appelant : un refus ou un échec n'empêche jamais la sauvegarde.
async function runElevatedFirewallScript(script) {
  const scriptPath = path.join(os.tmpdir(), `klixa-firewall-${randomUUID()}.ps1`);
  await writeFile(scriptPath, script, 'utf8');
  try {
    await new Promise((resolve, reject) => {
      execFile('powershell.exe', ['-NoProfile', '-Command', buildElevatedLauncherCommand(scriptPath)], (error, stdout, stderr) => {
        if (error) reject(new Error(stderr?.trim() || error.message));
        else resolve();
      });
    });
  } finally {
    unlink(scriptPath).catch(() => { /* fichier temporaire, echec sans consequence */ });
  }
}

// Construit la config runtime et y branche la persistance du registre des tokens device.
function buildRuntimeConfig(values) {
  const runtimeConfig = createConfig({ ...process.env, ...values, NODE_ENV: 'production' });
  // Registre des tokens device (id -> hash) : pas un secret au sens de SECRET_KEYS
  // (un hash SHA-256 ne permet pas de reconstruire le token), donc pas chiffré via
  // safeStorage — même traitement que tokenHash côté control-access-service.js cloud.
  runtimeConfig.devices.onTokensChange = async (tokensJson) => {
    const current = store.load();
    store.save({ ...current, DEVICES_TOKENS_JSON: tokensJson });
  };
  camskinPort = runtimeConfig.camskin.port;
  // Port changé : l'ancienne fenêtre (même ouverte en aperçu) tourne à vide sur l'ancien
  // serveur avec la caméra ouverte. Elle sera recréée au prochain besoin.
  camskinCamera = runtimeConfig.camskin.camera;
  if (trackerWindowPort !== null && (trackerWindowPort !== camskinPort || trackerWindowCamera !== camskinCamera)) destroyTrackerWindow();
  runtimeConfig.camskin.onTrackingDemand = setTrackingDemand;
  runtimeConfig.camskin.onCameraOutput = onCameraOutput;
  runtimeConfig.camskin.plateFile = plateFile();
  runtimeConfig.camskin.skinTrial = skinTrial;
  runtimeConfig.camskin.skinsDir = path.join(app.getPath('userData'), 'camskin', 'store');
  // La source peut être restée visible dans OBS (compagnon fermé pendant un skin).
  runtimeConfig.obs.onConnected = () => { if (camskinCamera) syncObsCamera(); };
  syncCameraDevice(runtimeConfig.camskin.enabled && camskinCamera);
  runtimeConfig.captions = { backend: captionsBackend };
  runtimeConfig.obs.onMicrophoneState = onObsMicrophoneState;
  return runtimeConfig;
}

// Toutes les mutations du runtime (redémarrage, reconfiguration d'une intégration,
// appairage, déconnexion, Hue) passent une à une : deux mutations entrelacées
// démarraient deux runtimes, ou enregistraient une intégration dans un runtime déjà
// arrêté, qui restait alors connectée à OBS / Streamer.bot sans jamais être arrêtée.
const runtimeQueue = createSerialQueue();

// À n'appeler que depuis une tâche de runtimeQueue.
async function restartRuntime(values) {
  updateStatus({ running: false, message: t('status.restarting') });
  updateCloudStatus({ connected: false, features: {} });
  // Pas de reset d'integrationStatus ici (contrairement a cloudStatus) : le prochain
  // healthcheck (lance immediatement par startCompanion) l'ecrasera vite avec des
  // valeurs a jour, et remettre a {} entre-temps ferait clignoter chaque section en
  // « Desactive » a chaque sauvegarde de config, ce qu'on veut justement eviter.
  await runtime?.stop();
  // Runtime arrêté : plus personne ne doit le reconfigurer si le suivant ne démarre pas.
  runtime = null;
  // Le runtime (et donc le skin actif) repart de zero : plus de demande de suivi.
  setTrackingDemand(false);
  try {
    runtime = startCompanion(
      buildRuntimeConfig(values),
      {
        onCloudStatus: updateCloudStatus,
        onIntegrationStatus: updateIntegrationStatus,
        onEvent: onRuntimeEvent,
        // Port local déjà pris : le compagnon reste ouvert (liaison cloud intacte), mais
        // le streamer doit savoir que les appareils LAN ne peuvent pas se connecter.
        onLocalServerError: (error, { port }) => {
          const message = error?.code === 'EADDRINUSE'
            ? t('status.localPortInUse', { port })
            : t('status.localServerError', { message: error?.message || String(error) });
          updateStatus({ running: true, warning: true, message });
        }
      }
    );
    updateStatus({ running: true, message: values.CLOUD_WS_URL ? t('status.activeCloud') : t('status.activeLocal') });
  } catch (error) {
    log.error('Echec du demarrage du runtime', error.stack || error.message);
    updateStatus({ running: false, message: t('status.error', { message: error.message }) });
    throw error;
  }
}

const LOGIN_ITEM_ARGS = ['--hidden'];

// Borne de la sélection de lampes Hue (même ordre de grandeur que HUE_MAX_LIGHTS côté config).
const MAX_HUE_LIGHT_IDS = 200;

// Pairing device-code (cf. server/companion-pairing-service.js cote Klixa) : le
// compagnon demande un code a l'instance cloud (URL par defaut, surchargeable pour
// le self-host), affiche le userCode 6 chiffres et poll jusqu'a ce que le streamer
// l'ait saisi dans la console admin. Etat garde en memoire du process main uniquement
// (jamais persiste : un redemarrage pendant un pairing en cours force juste a relancer).
const DEFAULT_CLOUD_PAIR_URL = 'https://klixa.live';
let pairingPoll = null;

function stopPairingPoll() {
  pairingPoll?.stop();
  pairingPoll = null;
}

function sendPairingStatus(payload) {
  window?.webContents.send('pairing:status', payload);
}

async function applyPairingResult(poller, data) {
  if (pairingPoll === poller) pairingPoll = null;

  if (data.status === 'expired') {
    sendPairingStatus({ phase: 'expired' });
    return;
  }

  if (data.status === 'claimed') {
    if (!isAllowedCloudWsUrl(data.wsUrl)) {
      log.error('Appairage refuse : URL de liaison cloud invalide', String(data.wsUrl));
      sendPairingStatus({ phase: 'error', message: t('errors.cloudUrlInvalid') });
      return;
    }
    try {
      await runtimeQueue.run(async () => {
        const current = store.load();
        const next = { ...current, CLOUD_WS_URL: data.wsUrl, COMPANION_TOKEN: data.token };
        store.save(next);
        await restartRuntime(next);
      });
      sendPairingStatus({ phase: 'claimed' });
    } catch (error) {
      sendPairingStatus({ phase: 'error', message: error.message });
    }
  }
}

// Secrets : jamais renvoyes en clair au renderer (remplaces par un booleen *_CONFIGURED)
// et jamais ecrases par une valeur vide a la sauvegarde. Doit rester aligne avec
// `secretKeys` de config-store.js (qui les chiffre au repos via safeStorage).
const SECRET_KEYS = ['COMPANION_TOKEN', 'OBS_WS_PASSWORD', 'SB_PASSWORD', 'HUE_APP_KEY', 'COMPANION_LOCAL_TOKEN'];

function publicConfig(values) {
  const result = { ...values };
  try {
    const obsUrl = new URL(result.OBS_WS_URL || 'ws://127.0.0.1:4455');
    result.OBS_WS_HOST = obsUrl.hostname;
    result.OBS_WS_PORT = obsUrl.port || (obsUrl.protocol === 'wss:' ? '443' : '4455');
  } catch {
    result.OBS_WS_HOST = '127.0.0.1';
    result.OBS_WS_PORT = '4455';
  }
  delete result.OBS_WS_URL;
  result.HUE_BRIDGE_PORT = String(result.HUE_BRIDGE_PORT || 443);
  // Case à cocher unique de la page Réseau local : dérivée de COMPANION_HOST à chaque
  // lecture (pas un champ stocké séparément) — une seule source de vérité, jamais de
  // risque de désync entre les deux. Pas de champ HOST/PORT/TOKEN exposé au renderer :
  // trop technique pour un streamer lambda (cf. commit precedent), tout est géré par
  // l'app (voir config:save).
  result.LAN_DEVICES_ENABLED = !isLoopbackHost(result.COMPANION_HOST || '127.0.0.1');
  for (const key of SECRET_KEYS) {
    result[`${key}_CONFIGURED`] = Boolean(result[key]);
    delete result[key];
  }
  result.AUTO_LAUNCH = app.getLoginItemSettings({ args: LOGIN_ITEM_ARGS }).openAtLogin;
  // 'system' (defaut) = pas de reglage explicite, la langue suit la locale OS (cf.
  // resolveLanguage dans src/i18n/core.js, appele identiquement cote renderer).
  result.LANGUAGE = (result.LANGUAGE === 'fr' || result.LANGUAGE === 'en') ? result.LANGUAGE : 'system';
  return result;
}

function registerIpc() {
  // Seule la page packagée de l'IHM peut appeler le main : une page étrangère chargée
  // dans la fenêtre (navigation) aurait sinon le pont complet (config, appairage…).
  const handle = (channel, listener) => ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedRendererUrl(event.senderFrame?.url, RENDERER_FILE)) {
      log.warn('Appel IPC refuse (emetteur inattendu)', channel, String(event.senderFrame?.url));
      throw new Error('Emetteur IPC non autorise');
    }
    return listener(event, ...args);
  });
  handle('config:get', () => publicConfig(store.load()));
  handle('runtime:status', () => status);
  handle('cloud:status', () => cloudStatus);
  handle('integration:status', () => integrationStatus);
  handle('live:status', () => streamStartedAt);
  handle('auto-launch:set', (_event, enabled) => {
    app.setLoginItemSettings({ openAtLogin: Boolean(enabled), openAsHidden: true, args: LOGIN_ITEM_ARGS });
    return app.getLoginItemSettings({ args: LOGIN_ITEM_ARGS }).openAtLogin;
  });
  // Reglage de langue independant du gros formulaire de config (comme auto-launch) :
  // ne redemarre PAS le runtime (couperait la liaison cloud pour rien), juste persiste
  // + reapplique immediatement aux surfaces cote main (tray, futurs dialogues natifs).
  handle('language:set', (_event, language) => {
    const current = store.load();
    const next = { ...current, LANGUAGE: (language === 'fr' || language === 'en') ? language : 'system' };
    store.save(next);
    setLanguage(resolveLanguage(next.LANGUAGE));
    applyTrayLanguage();
    return publicConfig(next);
  });
  handle('config:save', (_event, rawSubmitted, { integrationId } = {}) => runtimeQueue.run(async () => {
    // Liste blanche : seules les clés du formulaire sont acceptées (CLOUD_WS_URL, PORT,
    // FIREWALL_RULE_* et les autres réglages internes ne viennent jamais du renderer).
    const submitted = pickFormConfig(rawSubmitted);
    const current = store.load();
    const obsHost = String(submitted.OBS_WS_HOST || '').trim();
    const obsPort = Number.parseInt(submitted.OBS_WS_PORT, 10);
    if (!obsHost) throw new Error(t('errors.obsHostRequired'));
    if (!Number.isInteger(obsPort) || obsPort < 1 || obsPort > 65535) throw new Error(t('errors.obsPortInvalid'));
    const obsUrl = new URL(`ws://${obsHost.includes(':') && !obsHost.startsWith('[') ? `[${obsHost}]` : obsHost}:${obsPort}`);
    const normalizedSubmitted = { ...submitted, OBS_WS_URL: obsUrl.href.replace(/\/$/, '') };
    delete normalizedSubmitted.OBS_WS_HOST;
    delete normalizedSubmitted.OBS_WS_PORT;
    // Dérivé en COMPANION_HOST ci-dessous, jamais stocké tel quel.
    delete normalizedSubmitted.LAN_DEVICES_ENABLED;
    const huePort = Number.parseInt(submitted.HUE_BRIDGE_PORT || '443', 10);
    if (!Number.isInteger(huePort) || huePort < 1 || huePort > 65535) throw new Error(t('errors.huePortInvalid'));
    normalizedSubmitted.HUE_BRIDGE_PORT = String(huePort);
    // Sélection des lampes Hue utilisées avec Klixa (assistant du compagnon) : chaîne vide =
    // jamais choisie (Klixa garde sa sélection d'avant), sinon tableau JSON d'identifiants
    // normalisé (dédupliqué, borné) — un choix explicite peut être `[]`.
    if (typeof submitted.HUE_LIGHT_IDS === 'string' && submitted.HUE_LIGHT_IDS.trim()) {
      const lightIds = normalizeLightIds(submitted.HUE_LIGHT_IDS);
      if (lightIds.length > MAX_HUE_LIGHT_IDS) throw new Error(t('errors.hueTooManyLights', { count: lightIds.length, max: MAX_HUE_LIGHT_IDS }));
      normalizedSubmitted.HUE_LIGHT_IDS = JSON.stringify(lightIds);
    } else {
      normalizedSubmitted.HUE_LIGHT_IDS = '';
    }
    const next = { ...current, ...normalizedSubmitted };
    for (const key of SECRET_KEYS) {
      if (!normalizedSubmitted[key]) next[key] = current[key] || '';
    }

    // Réseau local : un seul interrupteur ("Autoriser les appareils LAN"), jamais de
    // champ host/port/token exposé au streamer — trop technique pour un utilisateur
    // lambda (retour direct de Poncho). COMPANION_HOST est dérivé du toggle ;
    // COMPANION_LOCAL_TOKEN est généré ici si besoin, jamais montré ni demandé. Dérivé
    // à CHAQUE sauvegarde (formulaire unique, la case reflète toujours l'état voulu),
    // donc idempotent quelle que soit la page depuis laquelle "Enregistrer" est cliqué.
    const lanDevicesEnabled = submitted.LAN_DEVICES_ENABLED === true || submitted.LAN_DEVICES_ENABLED === 'true';
    next.COMPANION_HOST = lanDevicesEnabled ? '0.0.0.0' : '127.0.0.1';
    if (lanDevicesEnabled && !next.COMPANION_LOCAL_TOKEN) {
      next.COMPANION_LOCAL_TOKEN = randomBytes(32).toString('hex');
    }

    // Pare-feu Windows géré automatiquement, sur un état persisté (FIREWALL_RULE_CONFIGURED
    // + FIREWALL_RULE_PORT), PAS sur une transition loopback->LAN : un streamer qui avait
    // mis COMPANION_HOST=0.0.0.0 à la main avant cette fonctionnalité ne « change » rien en
    // cochant la case. La règle est (re)créée tant qu'elle n'a pas été confirmée pour le
    // port courant (FIREWALL_RULE_PORT absent = règle d'une version antérieure, ouverte à
    // tous les profils réseau : elle est refaite), et supprimée quand la case est décochée.
    // Best-effort : un échec/refus ne bloque jamais la sauvegarde, juste remonté via
    // firewallWarning.
    let firewallWarning = null;
    const companionPort = parsePort(next.PORT, 8786);
    const action = firewallAction({
      lanDevicesEnabled,
      configured: next.FIREWALL_RULE_CONFIGURED === true || next.FIREWALL_RULE_CONFIGURED === 'true',
      rulePort: next.FIREWALL_RULE_PORT,
      port: companionPort
    });
    if (action === 'create') {
      try {
        await runElevatedFirewallScript(buildFirewallRuleScript(companionPort));
        next.FIREWALL_RULE_CONFIGURED = true;
        next.FIREWALL_RULE_PORT = String(companionPort);
      } catch (error) {
        log.error('Configuration pare-feu echouee', error.message);
        next.FIREWALL_RULE_CONFIGURED = false;
        delete next.FIREWALL_RULE_PORT;
        firewallWarning = t('errors.firewallRuleFailed', { message: error.message });
      }
    } else if (action === 'remove') {
      try {
        await runElevatedFirewallScript(buildFirewallRemovalScript());
        next.FIREWALL_RULE_CONFIGURED = false;
        delete next.FIREWALL_RULE_PORT;
      } catch (error) {
        log.error('Suppression de la regle pare-feu echouee', error.message);
        firewallWarning = t('errors.firewallRuleRemoveFailed', { message: error.message });
      }
    }

    store.save(next);
    // Chaque page a son propre bouton "Enregistrer" cible sur SON integration (cf.
    // data-integration cote renderer), mais le formulaire est unique : les champs
    // modifiés d'autres pages sont persistés en même temps. On reconfigure donc chaque
    // intégration dont la config a changé (plus celle du bouton), sans redémarrer tout
    // le runtime (ce qui couperait la liaison cloud pour rien) ; redémarrage complet
    // seulement si un réglage hors intégration a changé (réseau local) ou si le bouton
    // ne vise pas une intégration.
    const plan = runtime
      ? planRuntimeUpdate(createConfig({ ...process.env, ...current, NODE_ENV: 'production' }), createConfig({ ...process.env, ...next, NODE_ENV: 'production' }), integrationId)
      : { restart: true, integrations: [] };
    if (plan.restart) {
      await restartRuntime(next);
    } else {
      const runtimeConfig = buildRuntimeConfig(next);
      for (const id of plan.integrations) await runtime.reconfigureIntegration(id, runtimeConfig);
    }
    return { ...publicConfig(next), firewallWarning };
  }));
  // Appairage Hue déclenché LOCALEMENT (bouton dans l'UI desktop) : appelle le bridge
  // directement (aucun aller-retour cloud), persiste bridgeIp/appKey via le ConfigStore
  // chiffré existant. Klixa ne voit jamais l'IP ni la clé, même transitoirement.
  handle('hue:register', async (_event, { bridgeIp, bridgePort } = {}) => {
    const trimmedIp = String(bridgeIp || '').trim();
    if (!trimmedIp) throw new Error(t('errors.hueBridgeIpRequired'));
    const port = Number.parseInt(bridgePort || '443', 10);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(t('errors.huePortInvalid'));
    const { appKey } = await registerHueBridge(trimmedIp, port);
    return runtimeQueue.run(async () => {
      const current = store.load();
      const next = { ...current, HUE_BRIDGE_IP: trimmedIp, HUE_BRIDGE_PORT: String(port), HUE_APP_KEY: appKey };
      store.save(next);
      await runtime?.reconfigureIntegration('hue', createConfig({ ...process.env, ...next, NODE_ENV: 'production' }));
      return publicConfig(next);
    });
  });
  // Recherche des lampes du bridge pour l'assistant Hue (étape « Lampes ») et son récapitulatif :
  // appel local au bridge (IP/clé jamais transmises), résultat destiné uniquement à l'IHM du
  // compagnon. Volontairement HORS runtime : une intégration Hue désactivée n'est pas
  // enregistrée, or on doit pouvoir relister les lampes pour reconfigurer ou afficher le
  // récapitulatif. Il suffit que le bridge soit appairé.
  handle('hue:discover', async () => {
    const { hue } = createConfig({ ...process.env, ...store.load(), NODE_ENV: 'production' });
    return createHueIntegration(hue).commands['hue.discover']({});
  });
  handle('hue:disconnect', () => runtimeQueue.run(async () => {
    const current = store.load();
    const next = { ...current, HUE_APP_KEY: '' };
    store.save(next);
    await runtime?.reconfigureIntegration('hue', createConfig({ ...process.env, ...next, NODE_ENV: 'production' }));
    return publicConfig(next);
  }));
  // Dispatch direct vers le runtime (commandes du registre) ; le runtime peut ne pas etre
  // encore demarre au tout debut de la vie de l'app.
  function requireRuntime() {
    if (!runtime) throw new Error(t('errors.companionStarting'));
    return runtime;
  }
  // Appareils LAN génériques (RPi, ESP...) : gestion des tokens et liste des devices
  // connectés — jamais exposé au cloud (portée 'local' côté registry, cf.
  // integrations/devices.js). requireRuntime() suffit : contrairement à Hue, il n'y a
  // pas de reconfigureIntegration à appeler, le hub vit tant que le runtime tourne.
  handle('devices:list', async () => {
    if (!runtime) return { devices: [] };
    return runtime.dispatch('devices.list', {});
  });
  handle('devices:list-tokens', async () => {
    if (!runtime) return { tokens: [] };
    return runtime.dispatch('devices.listTokens', {});
  });
  handle('devices:generate-token', async (_event, { deviceId, name } = {}) => {
    return requireRuntime().dispatch('devices.generateToken', { deviceId, name });
  });
  handle('devices:revoke-token', async (_event, { deviceId } = {}) => {
    return requireRuntime().dispatch('devices.revokeToken', { deviceId });
  });
  // L'instance vient de la config (CLOUD_PAIR_URL, édition manuelle pour le self-host
  // ou les tests), jamais du renderer : https:// exigé, http:// seulement en local.
  handle('pairing:start', async () => {
    stopPairingPoll();
    const baseUrl = resolvePairingBaseUrl(store.load().CLOUD_PAIR_URL || DEFAULT_CLOUD_PAIR_URL);
    if (!baseUrl) throw new Error(t('errors.pairInstanceUrlInvalid'));

    const response = await fetch(`${baseUrl}/api/companion-pair/start`, {
      method: 'POST',
      signal: AbortSignal.timeout(PAIRING_REQUEST_TIMEOUT_MS)
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || `HTTP ${response.status}`);

    stopPairingPoll();
    const poller = createPairingPoller({
      baseUrl,
      deviceCode: data.deviceCode,
      intervalMs: Math.max(1000, Number(data.intervalMs) || 3000),
      onResult: (result) => applyPairingResult(poller, result),
      onError: (error) => log.warn('Echec du poll de pairing', error.message)
    });
    pairingPoll = poller;

    return { userCode: data.userCode, expiresInMs: data.expiresInMs };
  });
  handle('pairing:cancel', () => {
    stopPairingPoll();
  });
  handle('cloud:disconnect', () => runtimeQueue.run(async () => {
    const current = store.load();
    const next = { ...current, CLOUD_WS_URL: '', COMPANION_TOKEN: '' };
    store.save(next);
    await restartRuntime(next);
    return publicConfig(next);
  }));
  handle('camskin:preview', () => cameraPreview());
  handle('camskin:select-camera', (_event, id) => ensureTrackerWindow().webContents.executeJavaScript(`window.camskin.selectCamera(${JSON.stringify(String(id))})`));
  handle('camskin:try', () => trySkin());
  handle('camskin:stop-trial', () => skinTrial.close());
  handle('camskin:plate', () => plateThumbnail());
  handle('camskin:take-plate', () => takePlate());
  handle('captions:state', () => captions.getState());
  handle('captions:refresh', () => captions.refresh());
  handle('captions:set-prefs', (_event, prefs) => captions.setPrefs(prefs));
  handle('captions:start', () => {
    if (!captionsAllowed()) throw new Error(t('lock.premium'));
    captionsAutoStarted = false;
    return captions.start();
  });
  handle('captions:stop', () => {
    captionsAutoStarted = false;
    return captions.stop();
  });
  handle('captions:open-transcripts', async () => {
    const dir = captions.getState().transcriptsDir;
    await mkdir(dir, { recursive: true });
    return shell.openPath(dir);
  });
  handle('update:status', () => updateState);
  handle('update:install', () => {
    const { autoUpdater } = electronUpdaterPkg;
    autoUpdater.quitAndInstall();
  });
}

// Frequence de re-check en plus de celui au demarrage : le compagnon tourne en tray
// potentiellement plusieurs jours (toute la duree d'un live et au-dela), un seul
// check au lancement laisserait passer les MAJ publiees entre-temps. Le check lui-meme est
// silencieux (une requete GitHub) : seule la MAJ telechargee declenche un prompt, une
// seule fois par version, donc un intervalle court ne spamme pas.
const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
// Reprises rapides apres un echec (typiquement reseau pas encore pret quand l'app demarre
// avec la session Windows), avant de retomber sur le rythme normal.
const UPDATE_RETRY_DELAYS_MS = [2 * 60 * 1000, 10 * 60 * 1000];

// Version deja proposee via le prompt natif : evite de le rejouer a chaque check periodique
// (electron-updater re-emet update-downloaded pour un fichier deja en cache) ou de
// l'empiler si l'utilisateur n'a pas encore repondu. La banniere reste disponible.
let promptedUpdateVersion = null;
// Check de mise à jour à la demande (posé par configureUpdates, app packagée seulement) :
// déclenché quand le cloud ferme la liaison parce que ce compagnon est trop ancien.
let triggerUpdateCheck = null;

async function promptRestartToInstall(version) {
  if (promptedUpdateVersion === version) return;
  promptedUpdateVersion = version;
  const { response } = await dialog.showMessageBox({
    type: 'info',
    title: t('dialogs.updateReadyTitle'),
    message: t('dialogs.updateReadyMessage', { version }),
    detail: t('dialogs.updateReadyDetail'),
    buttons: [t('dialogs.restartNow'), t('dialogs.later')],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  });
  if (response === 0) {
    const { autoUpdater } = electronUpdaterPkg;
    autoUpdater.quitAndInstall();
  }
}

// Verification manuelle declenchee depuis le menu tray « A propos », pour ne pas
// attendre le prochain check periodique (UPDATE_CHECK_INTERVAL_MS). Feedback via
// dialogues natifs (fonctionne meme fenetre fermee, contrairement a la banniere UI).
async function checkForUpdatesManually() {
  if (!app.isPackaged) {
    await dialog.showMessageBox({
      type: 'info',
      title: t('dialogs.updateTitle'),
      message: t('dialogs.updateUnavailableDev')
    });
    return;
  }
  const { autoUpdater } = electronUpdaterPkg;
  // Demande explicite : le prompt « pret a installer » doit reapparaitre meme s'il a deja
  // ete ecarte pour cette version.
  promptedUpdateVersion = null;
  try {
    const result = await autoUpdater.checkForUpdates();
    const latestVersion = result?.updateInfo?.version;
    if (!latestVersion || latestVersion === app.getVersion()) {
      await dialog.showMessageBox({
        type: 'info',
        title: t('dialogs.updateTitle'),
        message: t('dialogs.updateAlreadyLatest', { version: app.getVersion() })
      });
      return;
    }
    // Le telechargement demarre automatiquement (autoDownload=true) ; le dialogue
    // « pret a installer » (promptRestartToInstall) prendra le relais tout seul.
    await dialog.showMessageBox({
      type: 'info',
      title: t('dialogs.updateTitle'),
      message: t('dialogs.updateAvailable', { version: latestVersion }),
      detail: t('dialogs.updateDownloadingDetail')
    });
  } catch (error) {
    log.warn('Echec du check manuel de mise a jour', error.message);
    await dialog.showMessageBox({
      type: 'error',
      title: t('dialogs.updateTitle'),
      message: t('dialogs.updateCheckFailed'),
      detail: error.message
    });
  }
}

function showAboutDialog() {
  dialog.showMessageBox({
    type: 'info',
    title: t('dialogs.aboutTitle'),
    message: 'Klixa Companion',
    detail: t('dialogs.aboutVersion', { version: app.getVersion() }),
    buttons: [t('dialogs.checkForUpdates'), t('dialogs.close')],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  }).then(({ response }) => {
    if (response === 0) checkForUpdatesManually();
  });
}

function configureUpdates() {
  if (!app.isPackaged) return;
  const { autoUpdater } = electronUpdaterPkg;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  // Provider GitHub embarque au build via `build.publish` (package.json) : aucune URL
  // a fournir en prod, electron-builder ecrit app-update.yml dans les resources.
  // KLIXA_UPDATE_URL reste une surcharge pour tester un flux generique auto-heberge.
  const overrideUrl = process.env.KLIXA_UPDATE_URL;
  if (overrideUrl) {
    try {
      autoUpdater.setFeedURL({ provider: 'generic', url: overrideUrl });
    } catch (error) {
      log.warn('Feed URL de mise a jour invalide', error.message);
    }
  }

  // Signature ed25519 des installeurs (cf. update-signature.js). electron-updater n'appelle
  // ce hook que si app-update.yml contient un publisherName : d'où `publisherName` dans
  // build.publish (package.json). Sans le hook, son vérificateur Authenticode par défaut
  // refuserait l'installeur : l'échec reste fermé. Avec un certificat Authenticode, mettre
  // publisherName au nom du certificat et appeler aussi le vérificateur par défaut ici.
  // Les infos de latest.yml (version, signature) arrivent par update-available, émis
  // avant chaque téléchargement ; un installeur déjà en cache a été vérifié avant d'y entrer.
  let announcedUpdate = null;
  autoUpdater.verifyUpdateCodeSignature = async (_publisherNames, filePath) => {
    const problem = await verifyUpdateFile({
      filePath,
      version: announcedUpdate?.version,
      signature: announcedUpdate?.[SIGNATURE_FIELD],
      publicKeyBase64: UPDATE_PUBLIC_KEY
    });
    if (problem) log.warn('Mise a jour refusee', problem);
    return problem;
  };

  autoUpdater.on('checking-for-update', () => pushUpdateState({ phase: 'checking' }));
  autoUpdater.on('update-available', (info) => {
    announcedUpdate = info;
    log.info('Mise a jour disponible', info.version);
    pushUpdateState({ phase: 'downloading', version: info.version });
  });
  autoUpdater.on('update-not-available', () => pushUpdateState({ phase: 'idle' }));
  autoUpdater.on('update-downloaded', (info) => {
    log.info('Mise a jour telechargee', info.version);
    // Pas de updateStatus ici : le statut du runtime (erreur, liaison) doit rester
    // visible ; la bannière `update:status` et le dialogue natif annoncent la mise à jour.
    pushUpdateState({ phase: 'ready', version: info.version });
    // Prompt natif en plus de la banniere de la fenetre (souvent fermee/masquee, l'app
    // vit en tray) : sans ca, l'install attendrait un `quit` reel qui peut se faire
    // attendre des jours.
    promptRestartToInstall(info.version);
  });
  autoUpdater.on('error', (error) => {
    log.warn('Echec de mise a jour', error.message);
    pushUpdateState({ phase: 'error', message: error.message });
  });

  let failedChecks = 0;
  const check = async () => {
    try {
      const result = await autoUpdater.checkForUpdates();
      failedChecks = 0;
      log.info('Check de mise a jour termine, derniere version publiee :', result?.updateInfo?.version);
    } catch (error) {
      log.warn('Echec du check de mise a jour', error.message);
      const retryDelay = UPDATE_RETRY_DELAYS_MS[failedChecks++];
      if (retryDelay) setTimeout(check, retryDelay);
    }
  };
  check();
  setInterval(check, UPDATE_CHECK_INTERVAL_MS);
  triggerUpdateCheck = check;
}

// Reconstruit le menu tray avec les libellés de la langue courante — appelé au
// premier lancement et a chaque changement de langue (cf. IPC `language:set`).
function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: t('tray.open'), click: showWindow },
    { label: t('tray.openLogs'), click: () => shell.openPath(logDir) },
    { label: t('tray.about'), click: showAboutDialog },
    { type: 'separator' },
    { label: t('tray.quit'), click: () => { quitting = true; app.quit(); } }
  ]);
}

function applyTrayLanguage() {
  tray?.setContextMenu(buildTrayMenu());
}

app.whenReady().then(async () => {
  app.setAppUserModelId('live.klixa.companion');
  store = new ConfigStore(app.getPath('userData'));
  // Seule la page locale des skins camera peut utiliser la camera (le reste de l'app n'en a
  // aucun besoin) : on remplace l'autorisation implicite d'Electron par une liste blanche.
  // La fenêtre de capture des sous-titres, elle, n'a droit qu'au micro.
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (permission !== 'media') { callback(false); return; }
    if (captions?.isCaptureContents(contents)) {
      callback((details.mediaTypes || []).every((type) => type === 'audio'));
      return;
    }
    callback(isCamskinOrigin(details.requestingUrl));
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission, origin) => {
    return permission === 'media' && (isCamskinOrigin(origin) || Boolean(captions?.isCaptureContents(contents)));
  });
  // Langue résolue une fois au démarrage (réglage explicite en config, sinon locale
  // système via Intl, cf. src/i18n/core.js) — reappliquée par le handler IPC
  // `language:set` des qu'elle change depuis les Paramètres, sans redémarrer le runtime.
  const initialConfig = loadConfigAtStartup();
  if (!initialConfig) return;
  setLanguage(resolveLanguage(initialConfig.LANGUAGE));
  captions = createCaptions();
  createWindow();
  tray = new Tray(trayImage());
  applyTrayLanguage();
  tray.on('double-click', showWindow);
  registerIpc();
  // Mises à jour branchées AVANT le runtime : si son démarrage échoue, une version
  // corrigée doit encore pouvoir arriver.
  configureUpdates();
  await runtimeQueue.run(() => restartRuntime(store.load()));
  if (!process.argv.includes('--hidden')) showWindow();
}).catch((error) => {
  log.error('Echec du demarrage de l\'application', error.stack || error.message);
  updateStatus({ running: false, message: t('status.error', { message: error.message }) });
  dialog.showErrorBox(
    t('dialogs.startupErrorTitle'),
    t('dialogs.startupErrorDetail', { message: error.message })
  );
  // Sans fenêtre (échec avant sa création), le process resterait vivant, invisible, et
  // garderait le verrou d'instance unique : une relance ne ferait que le réveiller.
  if (!window) {
    app.exit(1);
    return;
  }
  showWindow();
});

// Config refusée par `store.load()` (fichier tronqué, secrets chiffrés sur un autre
// PC) : sans elle rien ne démarre. L'utilisateur choisit entre réinitialiser (cf.
// ConfigStore.recover, le fichier n'est jamais supprimé) et quitter. Renvoie null s'il quitte.
function loadConfigAtStartup() {
  try {
    return store.load();
  } catch (error) {
    log.error('Configuration illisible au demarrage', error.stack || error.message);
    const choice = dialog.showMessageBoxSync({
      type: 'error',
      title: t('dialogs.startupErrorTitle'),
      message: t('dialogs.configUnreadableMessage'),
      detail: t('dialogs.configUnreadableDetail', { message: error.message }),
      buttons: [t('dialogs.configReset'), t('dialogs.quit')],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    });
    if (choice !== 0) {
      app.exit(1);
      return null;
    }
    const { value, lostSecrets, backupFile } = store.recover();
    log.warn('Configuration reinitialisee', JSON.stringify({ lostSecrets, backupFile }));
    return value;
  }
}

app.on('second-instance', showWindow);
app.on('window-all-closed', () => {});
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => { stopPairingPoll(); captions?.dispose(); runtime?.stop(); });
