// Suivi du visage + apercu. Tourne dans une fenetre cachee du compagnon (les reglages de la page ne
// servent qu'a la mise au point, page ouverte a la main) : c'est
// elle qui ouvre la camera (webcam, ou "OBS Virtual Camera" pour partager la vraie webcam
// avec OBS) et envoie les donnees de visage a l'overlay OBS via le serveur local.
import { createFaceEngine, handsOnlyFrame } from './engine.js';
import { needsBodyTracking, toCatalog } from './skins.js';
import { BODY_JOINT } from './body-rig.js';
import { createLazyLoader } from './lazy-loader.js';
import { decodeCalibration, encodeCalibration, manifestFingerprint } from './calibration-store.js';
import { sourceCameras } from './camera-list.js';
import { createCameraOutput, ERASE_MODES } from './camera-output.js';
import { createHiddenFace } from './hidden-face.js';
import { createLensCover } from './lens-cover.js';

const $ = (id) => document.getElementById(id);
const video = $('cam');
const canvas = $('stage');
const ctx = canvas.getContext('2d');
// Points de suivi : couche au-dessus du rendu 3D (sinon le corps du skin les cache).
const debugCanvas = $('stagedebug');
const dctx = debugCanvas.getContext('2d');
const CAMERA_KEY = 'camskin.camera';
const ERASE_KEY = 'camskin.erase';

const state = {
  // Skins proposes, envoyes par le serveur local.
  skins: [],
  catalog: toCatalog(),
  override: '',
  serverSkin: null,
  // Skin a l'essai (fichier choisi dans le compagnon), et skin dessine sur l'image courante.
  trial: null,
  shown: null,
  overlays: 0,
  mirror: true,
  body: true,
  debug: false,
  // Effacer la personne de l'image (remplacee par le decor vide) avant de dessiner le skin.
  // Voir ERASE_MODES (camera-output.js).
  // Par defaut le decor fige : rien a decouper, donc jamais de morceau de la personne a l'image.
  erase: ERASE_MODES.includes(localStorage.getItem(ERASE_KEY)) ? localStorage.getItem(ERASE_KEY) : 'plate',
  // Envoi force vers la camera virtuelle, sans skin pose par Klixa (reglage de la source dans OBS).
  cameraTest: false,
  info3d: '',
  notice: '',
  error: ''
};

// --- Image composee et camera virtuelle --------------------------------------------------
// `window.klixaCamera` : pont vers le peripherique « Klixa Camera », pose par le prechargement de
// la fenetre du compagnon. Sans lui (page ouverte dans un navigateur), l'image composee reste un apercu.
let output = null;
try {
  output = createCameraOutput({ canvas: $('stageout'), sink: window.klixaCamera ?? null });
} catch (error) {
  console.error('Image composee indisponible', error);
}

function syncOutputUi() {
  $('erase').value = state.erase;
  $('erase').disabled = !output;
  $('camera-test').hidden = !output?.available;
}
$('erase').onchange = (e) => {
  state.erase = ERASE_MODES.includes(e.target.value) ? e.target.value : 'off';
  localStorage.setItem(ERASE_KEY, state.erase);
};
$('camera-on').onchange = (e) => { state.cameraTest = e.target.checked; };
// Vrai tant que quelqu'un regarde : cette page si elle est visible, sinon l'apercu du compagnon, qui
// demande ses images une a une (il s'arrete donc tout seul).
const PREVIEW_WIDTH = 640;
const PREVIEW_IDLE_MS = 1000;
let previewUntil = 0;
const watched = () => !document.hidden || performance.now() < previewUntil;

const previewCanvas = document.createElement('canvas');
let previewReady = false;
// Copie de ce qui part vers OBS ; sans skin, la camera telle quelle (le decor fige y montrerait une photo).
function drawCompanionPreview(composing, layer) {
  if (performance.now() >= previewUntil) return;
  previewCanvas.width = PREVIEW_WIDTH;
  previewCanvas.height = Math.round(PREVIEW_WIDTH * video.videoHeight / video.videoWidth);
  const context = previewCanvas.getContext('2d');
  const layers = layer && composing ? [$('stageout')] : [video, layer];
  for (const source of layers) if (source) context.drawImage(source, 0, 0, previewCanvas.width, previewCanvas.height);
  previewReady = true;
}

// Fonctions appelees par la page du compagnon (executeJavaScript). `ready` attend la premiere image de la
// camera ; `capture` photographie le decor vide et rend le JPEG a garder.
window.camskin = {
  preview() {
    if (!watched()) previewReady = false;
    previewUntil = performance.now() + PREVIEW_IDLE_MS;
    return {
      image: previewReady ? previewCanvas.toDataURL('image/jpeg', 0.7) : '',
      cameras: [...$('device').options].map(({ value, text }) => ({ id: value, label: text })),
      camera: $('device').value,
      failed: Boolean(state.error),
      trial: trialStatus()
    };
  },
  selectCamera,
  async ready() {
    while (!(cameraReady && video.readyState >= 2 && video.videoWidth > 0)) await new Promise((resolve) => setTimeout(resolve, 100));
  },
  capture: () => output.capturePlate(video, video.videoWidth, video.videoHeight)
};
syncOutputUi();

// Le skin a l'essai ne se dessine que dans l'apercu : des qu'une image part vers OBS (`sending`), derniere
// seconde d'un skin comprise, il s'efface.
function shownSkin(sending) {
  const trial = !sending && state.trial && state.catalog[state.trial.id];
  return state.override || state.serverSkin || (trial ? state.trial.id : null);
}

// Dernier essai que le moteur a refuse : il le retente seul, l'echec reste annonce entre-temps.
let refusedTrial = '';
/** @returns {''|'waiting'|'loading'|'ready'|'failed'} '' sans essai ; waiting : un autre skin est affiche */
function trialStatus() {
  if (!state.trial) return '';
  if (state.shown !== state.trial.id) return 'waiting';
  const status = renderer3d?.status(state.trial.id, state.trial.model) ?? 'idle';
  if (status === 'failed') refusedTrial = state.trial.model;
  if (status === 'ready') return 'ready';
  return refusedTrial === state.trial.model ? 'failed' : 'loading';
}

function syncCatalog(list) {
  state.skins = list ?? state.skins;
  state.catalog = toCatalog(state.trial ? [...state.skins, state.trial] : state.skins);
  syncSkinList();
}

// Liste envoyee par le serveur local : elle change quand un skin du store arrive ou s'en va.
function syncSkinList() {
  const options = Object.values(state.catalog).map((skin) => new Option(skin.label, skin.id));
  $('skin').replaceChildren(new Option('Auto (Klixa)', ''), ...options);
  if (!state.catalog[state.override]) state.override = '';
  $('skin').value = state.override;
}
$('skin').onchange = (e) => { state.override = e.target.value; };
// Vue de la camera d'origine en bas a droite, tant que les points sont affiches.
function syncInset() {
  const inset = $('cam-inset');
  inset.hidden = !state.debug;
  inset.classList.toggle('mirror', state.mirror);
  const stream = state.debug ? video.srcObject : null;
  if (inset.srcObject === stream) return;
  inset.srcObject = stream;
  if (stream) inset.play().catch(() => {});
}
$('mirror').onchange = (e) => {
  state.mirror = e.target.checked;
  syncInset();
};
$('body').onchange = (e) => { state.body = e.target.checked; };
$('debug').onchange = (e) => {
  state.debug = e.target.checked;
  $('record').hidden = !state.debug;
  syncInset();
};

// --- Enregistrement de diagnostic --------------------------------------------------------
// Dix secondes de ce que le suivi produit (les trames envoyees au rendu : visage, corps, mains),
// telechargees en JSON : pour chercher l'origine d'un a-coup du modele sans deviner.
const RECORD_MS = 10000;
let recording = null;
$('record').onclick = () => {
  if (!recording) recording = { started: performance.now(), frames: [] };
};

function finishRecording() {
  const data = {
    width: video.videoWidth, height: video.videoHeight, skin: state.shown,
    erase: state.erase, body: state.body, frames: recording.frames
  };
  recording = null;
  state.notice = '';
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
  link.download = `camskin-suivi-${Date.now()}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

// `pose` : cadence et duree des mesures du corps au moment de la trame (elles arrivent d'un autre fil).
function recordFrame(face, pose, frame) {
  if (!recording) return;
  const elapsed = performance.now() - recording.started;
  // Silhouette mesuree a chaque trame enregistree, meme quand le suivi n'en a pas besoin : pour juger
  // sa tenue (part de l'image qui differe du decor) dans toutes les situations.
  let silhouette = null;
  if (output) {
    output.torsoBody(frame, video.videoWidth, video.videoHeight);
    silhouette = output.torsoInfo();
  }
  recording.frames.push({ t: Math.round(elapsed * 10) / 10, videoTime: video.currentTime, pose, silhouette, face });
  state.notice = `Enregistrement du suivi : ${Math.max(0, Math.ceil((RECORD_MS - elapsed) / 1000))} s`;
  if (elapsed >= RECORD_MS) finishRecording();
}

// --- Rendu 3D (a la demande) et calibrage ----------------------------------------------
// La sortie 3D est dessinee dans un canvas WebGL cache, puis recopiee dans l'apercu.
const CALIB_KEY = 'camskin.calib.';
let renderer3d = null;
// Un echec (contexte WebGL, import) est retente apres un delai (cf. lazy-loader.js).
const renderer3dLoader = createLazyLoader(
  () => import('./skin3d.js').then((module) => { renderer3d = module.createSkin3DRenderer({ canvas: $('stage3d') }); return renderer3d; }),
  { onError: (error) => console.error('Rendu 3D indisponible', error) }
);
const ensureRenderer3d = () => renderer3dLoader.get();

const CALIB_FIELDS = [
  ['px', 'Position X', 'position', 0, -15, 15, 0.1], ['py', 'Position Y', 'position', 1, -15, 15, 0.1], ['pz', 'Position Z', 'position', 2, -15, 15, 0.1],
  ['rx', 'Rotation X', 'rotation', 0, -180, 180, 1], ['ry', 'Rotation Y', 'rotation', 1, -180, 180, 1], ['rz', 'Rotation Z', 'rotation', 2, -180, 180, 1]
];
let calibSkin = null;
// Empreinte du manifeste tel que livre (avant calibrage), relevee une fois par skin : le
// calibrage memorise n'est reapplique que sur ce meme manifeste (cf. calibration-store.js).
const calibBase = new Map();
// Skins dont le calibrage memorise vient d'etre ignore (manifeste modifie depuis).
const staleCalibration = new Set();

// Reapplique les reglages de calibrage memorises (par navigateur) des que le modele est charge.
function restoreCalibration(skinId) {
  if (!calibBase.has(skinId)) calibBase.set(skinId, manifestFingerprint(renderer3d.getManifest(skinId)));
  const { patch, stale } = decodeCalibration(localStorage.getItem(CALIB_KEY + skinId), calibBase.get(skinId));
  if (stale) {
    localStorage.removeItem(CALIB_KEY + skinId);
    staleCalibration.add(skinId);
    console.warn(`Calibrage memorise de ${skinId} ignore : le manifeste a change depuis`);
  }
  if (patch) renderer3d.patchManifest(skinId, patch);
}

function saveCalibration(skinId) {
  const m = renderer3d.getManifest(skinId);
  localStorage.setItem(CALIB_KEY + skinId, encodeCalibration(calibBase.get(skinId), {
    transform: { position: m.position, rotation: m.rotation, scale: m.scale },
    occluder: m.occluder,
    light: m.light,
    ...(m.jaw ? { jaw: m.jaw } : {}),
    ...(m.eyes ? { eyes: m.eyes } : {}),
    ...(m.texture ? { texture: m.texture } : {}),
    ...(m.stabilize ? { stabilize: m.stabilize } : {}),
    ...(m.body ? { body: m.body } : {})
  }));
}

function buildCalibration(skinId) {
  const panel = $('calib-body');
  const manifest = renderer3d.getManifest(skinId);
  panel.replaceChildren();
  if (staleCalibration.has(skinId)) {
    const notice = document.createElement('p');
    notice.textContent = 'Calibrage memorise ignore : le manifeste du skin a change depuis (mise a jour). Les curseurs partent du nouveau manifeste.';
    panel.append(notice);
  }
  const addRow = (label, min, max, step, value, onInput) => {
    const row = document.createElement('label');
    const name = document.createElement('span');
    name.textContent = label;
    const input = document.createElement('input');
    Object.assign(input, { type: 'range', min, max, step, value });
    const out = document.createElement('output');
    out.textContent = String(value);
    input.oninput = () => {
      out.textContent = input.value;
      onInput(Number(input.value));
      saveCalibration(skinId);
    };
    row.append(name, input, out);
    panel.append(row);
  };
  for (const [, label, key, index, min, max, step] of CALIB_FIELDS) {
    addRow(label, min, max, step, manifest[key][index], (value) => {
      const next = [...renderer3d.getManifest(skinId)[key]];
      next[index] = value;
      renderer3d.patchManifest(skinId, { transform: { [key]: next } });
    });
  }
  addRow('Echelle', 0.2, 5, 0.01, manifest.scale, (value) => renderer3d.patchManifest(skinId, { transform: { scale: value } }));
  if (manifest.jaw) {
    addRow('Machoire : gain', 0.5, 6, 0.1, manifest.jaw.gain, (value) => {
      renderer3d.patchManifest(skinId, { jaw: { ...renderer3d.getManifest(skinId).jaw, gain: value } });
    });
    addRow('Machoire : gain levres', 0, 12, 0.1, manifest.jaw.lipGain, (value) => {
      renderer3d.patchManifest(skinId, { jaw: { ...renderer3d.getManifest(skinId).jaw, lipGain: value } });
    });
    addRow('Machoire : courbe', 0.3, 1.5, 0.05, manifest.jaw.curve, (value) => {
      renderer3d.patchManifest(skinId, { jaw: { ...renderer3d.getManifest(skinId).jaw, curve: value } });
    });
    addRow('Machoire : angle max', 5, 60, 1, manifest.jaw.maxAngleDeg, (value) => {
      renderer3d.patchManifest(skinId, { jaw: { ...renderer3d.getManifest(skinId).jaw, maxAngleDeg: value } });
    });
  }
  if (manifest.eyes) {
    addRow('Regard : gain', 0.5, 4, 0.1, manifest.eyes.gain, (value) => {
      renderer3d.patchManifest(skinId, { eyes: { ...renderer3d.getManifest(skinId).eyes, gain: value } });
    });
  }
  if (manifest.body) {
    addRow('Corps : epaisseur', 0.4, 2, 0.05, manifest.body.thickness, (value) => {
      renderer3d.patchManifest(skinId, { body: { ...renderer3d.getManifest(skinId).body, thickness: value } });
    });
    addRow('Epaules : ecartement', 0.8, 1.8, 0.01, manifest.body.shoulderSpread, (value) => {
      renderer3d.patchManifest(skinId, { body: { ...renderer3d.getManifest(skinId).body, shoulderSpread: value } });
    });
    addRow('Torse : largeur', 0.5, 2.5, 0.05, manifest.body.torsoWidth, (value) => {
      renderer3d.patchManifest(skinId, { body: { ...renderer3d.getManifest(skinId).body, torsoWidth: value } });
    });
    addRow('Bras : epaisseur', 0.4, 2.5, 0.05, manifest.body.armThickness, (value) => {
      renderer3d.patchManifest(skinId, { body: { ...renderer3d.getManifest(skinId).body, armThickness: value } });
    });
    addRow('Corps : profondeur', -1, 1.5, 0.05, manifest.body.depthGain, (value) => {
      renderer3d.patchManifest(skinId, { body: { ...renderer3d.getManifest(skinId).body, depthGain: value } });
    });
    addRow('Cou : accroche', 0, 0.5, 0.01, manifest.body.neckBase, (value) => {
      renderer3d.patchManifest(skinId, { body: { ...renderer3d.getManifest(skinId).body, neckBase: value } });
    });
  }
  if (manifest.stabilize) {
    addRow('Nez : maintien tete', 0, 1, 0.05, manifest.stabilize.noseHold, (value) => {
      renderer3d.patchManifest(skinId, { stabilize: { noseHold: value } });
    });
  }
  if (manifest.texture) {
    for (const [label, key, min, max, step] of [['Peau : relief', 'bump', 0, 1.5, 0.05], ['Peau : taches', 'blotch', 0, 1, 0.05], ['Peau : ecailles', 'scales', 0, 1, 0.05], ['Peau : echelle', 'scale', 0.3, 3, 0.05]]) {
      addRow(label, min, max, step, manifest.texture[key], (value) => {
        renderer3d.patchManifest(skinId, { texture: { ...renderer3d.getManifest(skinId).texture, [key]: value } });
      });
    }
  }
  for (const [label, key] of [['Lumiere : ambiante', 'ambient'], ['Lumiere : principale', 'key'], ['Lumiere : contour', 'rim'], ['Lumiere : environnement', 'env']]) {
    addRow(label, 0, 4, 0.05, manifest.light[key], (value) => renderer3d.patchManifest(skinId, { light: { [key]: value } }));
  }
  const occ = manifest.occluder;
  for (const [i, axis] of ['X', 'Y', 'Z'].entries()) {
    addRow(`Cache tete ${axis}`, 1, 20, 0.1, occ.radii[i], (value) => {
      const radii = [...renderer3d.getManifest(skinId).occluder.radii];
      radii[i] = value;
      renderer3d.patchManifest(skinId, { occluder: { radii } });
    });
  }
  for (const [i, axis] of ['X', 'Y', 'Z'].entries()) {
    addRow(`Cache tete pos ${axis}`, -15, 15, 0.1, occ.position[i], (value) => {
      const position = [...renderer3d.getManifest(skinId).occluder.position];
      position[i] = value;
      renderer3d.patchManifest(skinId, { occluder: { position } });
    });
  }
}

$('calib-debug').onchange = (e) => renderer3d?.setDebug(e.target.checked);
$('calib-copy').onclick = async () => {
  if (!calibSkin || !renderer3d) return;
  const m = renderer3d.getManifest(calibSkin);
  const out = { model: m.model, transform: { position: m.position, rotation: m.rotation, scale: m.scale }, occluder: m.occluder, morphGain: m.morphGain, light: m.light };
  if (m.jaw) out.jaw = m.jaw;
  if (m.eyes) out.eyes = m.eyes;
  if (m.breath) out.breath = m.breath;
  if (m.texture) out.texture = m.texture;
  if (m.stabilize) out.stabilize = m.stabilize;
  if (m.body) out.body = m.body;
  if (Object.keys(m.morphGains).length) out.morphGains = m.morphGains;
  await navigator.clipboard.writeText(JSON.stringify(out, null, 2));
  $('calib-copy').textContent = 'Copie !';
  setTimeout(() => { $('calib-copy').textContent = 'Copier le manifeste'; }, 1500);
};
$('calib-reset').onclick = () => {
  if (!calibSkin) return;
  localStorage.removeItem(CALIB_KEY + calibSkin);
  location.reload();
};

// Panneau visible uniquement pour un skin 3D charge ; reconstruit quand le skin change.
function syncCalibration(skinId) {
  const wanted = skinId && renderer3d?.isReady(skinId) ? skinId : null;
  if (wanted === calibSkin) return;
  calibSkin = wanted;
  $('calib').hidden = !wanted;
  if (wanted) {
    restoreCalibration(wanted);
    buildCalibration(wanted);
  }
}

// --- Liaison avec le serveur local (etat du skin, envoi des visages) -------------------
let socket = null;
// Dernier etat de la camera virtuelle annonce au serveur (remis a zero a chaque connexion).
let cameraReported = false;
function connect() {
  socket = new WebSocket(`ws://${location.host}/ws?role=tracker`);
  socket.onmessage = (event) => {
    try {
      const message = JSON.parse(event.data);
      if (message.type === 'trial') {
        state.trial = message.skin;
        syncCatalog();
        return;
      }
      if (message.type !== 'state') return;
      syncCatalog(message.skins);
      state.serverSkin = state.catalog[message.skin] ? message.skin : null;
      state.overlays = message.overlays ?? 0;
    } catch { /* trame invalide ignoree */ }
  };
  socket.onopen = () => { cameraReported = false; };
  socket.onclose = () => setTimeout(connect, 1000);
}
connect();
const send = (face) => {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'face', face }));
};

// Vrai des que le skin a ete dessine une fois (modele charge, personne vue) depuis qu'il est demande.
let skinDrawn = false;

// Le compagnon affiche la source « Klixa Camera » dans OBS des que des images avec le skin partent, et la
// masque a la fin du skin.
function reportCamera(active) {
  if (active === cameraReported || socket?.readyState !== WebSocket.OPEN) return;
  cameraReported = active;
  socket.send(JSON.stringify({ type: 'camera', active }));
}

// --- Camera -----------------------------------------------------------------------------
async function listCameras(selectedId) {
  const devices = sourceCameras(await navigator.mediaDevices.enumerateDevices());
  $('device').replaceChildren(...devices.map((d) => new Option(d.label || d.deviceId.slice(0, 8), d.deviceId, false, d.deviceId === selectedId)));
  return devices;
}

async function openCamera(deviceId) {
  video.srcObject?.getTracks().forEach((t) => t.stop());
  // resizeMode 'none' : sans ca Chrome recadre/etire l'image vers le ratio demande (16:9) au lieu
  // de garder le format natif de la camera (4:3...), d'ou un ratio different de celui d'OBS.
  const stream = await navigator.mediaDevices.getUserMedia({
    // 1080p demande : la camera virtuelle sort a la definition de l'image recue (720p si la camera n'a pas mieux).
    video: { deviceId: deviceId ? { exact: deviceId } : undefined, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 }, resizeMode: 'none' },
    audio: false
  });
  video.srcObject = stream;
  await video.play();
  syncInset();
  return stream.getVideoTracks()[0].getSettings().deviceId;
}

// Ouvre une camera (la memorisee si elle existe), remplit la liste. Si la camera memorisee
// refuse de s'ouvrir, on revient a celle qui vient de marcher (sinon plus aucune image).
async function startCamera() {
  let currentId = await openCamera();
  const devices = await listCameras(currentId);
  // La camera par defaut de Windows peut etre « Klixa Camera » elle-meme.
  if (!devices.some((d) => d.deviceId === currentId)) {
    if (devices.length === 0) {
      video.srcObject?.getTracks().forEach((t) => t.stop());
      throw new Error('aucune autre camera que Klixa Camera');
    }
    currentId = await openCamera(devices[0].deviceId);
    await listCameras(currentId);
  }
  // La camera choisie la derniere fois (retrouvee par son libelle : l'id change d'une session a l'autre).
  const saved = localStorage.getItem(CAMERA_KEY);
  const wanted = saved && devices.find((d) => d.label === saved);
  if (wanted && wanted.deviceId !== currentId) {
    try {
      currentId = await openCamera(wanted.deviceId);
    } catch (error) {
      console.warn('Camera memorisee indisponible, camera par defaut conservee', error);
      currentId = await openCamera(currentId);
    }
    await listCameras(currentId);
  }
}

// Camera indisponible au lancement (tenue en exclusivite par OBS, branchement USB en
// cours) : la fenetre est souvent cachee, personne ne peut cliquer. On remplit quand meme
// la liste (choix manuel possible dans l'apercu) et on retente seul, periodiquement et a
// chaque branchement/debranchement, jusqu'a ce qu'une camera s'ouvre.
const CAMERA_RETRY_MS = 4000;
let cameraReady = false;
let cameraStarting = false;
let cameraRetryTimer = null;

async function ensureCamera() {
  if (cameraReady || cameraStarting) return;
  cameraStarting = true;
  clearTimeout(cameraRetryTimer);
  try {
    await startCamera();
    cameraReady = true;
    state.error = '';
  } catch (error) {
    state.error = `${error.name} - ${error.message}`;
    console.error('Camera indisponible, nouvelle tentative', error);
    await listCameras(null).catch(() => {});
    cameraRetryTimer = setTimeout(ensureCamera, CAMERA_RETRY_MS);
  } finally {
    cameraStarting = false;
  }
}
navigator.mediaDevices.addEventListener?.('devicechange', () => { ensureCamera(); });

async function selectCamera(deviceId) {
  try {
    const id = await openCamera(deviceId);
    const label = (await listCameras(id)).find((d) => d.deviceId === id)?.label;
    if (label) localStorage.setItem(CAMERA_KEY, label);
    cameraReady = true;
    clearTimeout(cameraRetryTimer);
    state.error = '';
  } catch (error) {
    state.error = `${error.name} - ${error.message}`;
  }
}
$('device').onchange = (e) => selectCamera(e.target.value);

// --- Boucle : suivi + apercu ------------------------------------------------------------
const stats = { frames: 0, lastLog: performance.now(), inferMs: [], text: '' };

// Squelette du corps (points filtres envoyes au rendu) : vert = visible, rouge = peu fiable.
const BODY_BONES = [['shoulderL', 'shoulderR'], ['shoulderL', 'elbowL'], ['elbowL', 'wristL'], ['shoulderR', 'elbowR'],
  ['elbowR', 'wristR'], ['wristL', 'pinkyL'], ['wristL', 'indexL'], ['wristR', 'pinkyR'], ['wristR', 'indexR'],
  ['shoulderL', 'hipL'], ['shoulderR', 'hipR'], ['hipL', 'hipR']];

function drawBodyDebug(ctx, body, w, h) {
  const at = (name) => body[BODY_JOINT[name]];
  ctx.lineCap = 'round';
  const bones = BODY_BONES.map(([a, b]) => [at(a), at(b)]);
  // Deux passes : un contour sombre, puis la couleur (lisible sur n'importe quel fond / skin).
  for (const [width, colored] of [[8, false], [4, true]]) {
    ctx.lineWidth = width;
    for (const [p, q] of bones) {
      ctx.strokeStyle = colored ? (Math.min(p[3], q[3]) >= 0.5 ? '#3f3' : '#f55') : 'rgba(0,0,0,.75)';
      ctx.beginPath();
      ctx.moveTo(p[0] * w, p[1] * h);
      ctx.lineTo(q[0] * w, q[1] * h);
      ctx.stroke();
    }
  }
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0,0,0,.85)';
  for (const p of body) {
    ctx.fillStyle = p[3] >= 0.5 ? '#3f3' : '#f55';
    ctx.beginPath();
    ctx.arc(p[0] * w, p[1] * h, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
}

// Mains (21 points chacune) : os des doigts en jaune, pouce en orange.
const HAND_BONES = [[0, 1, 2, 3, 4], [0, 5, 6, 7, 8], [0, 9, 10, 11, 12], [0, 13, 14, 15, 16], [0, 17, 18, 19, 20], [5, 9, 13, 17]];

function drawHandsDebug(ctx, hands, w, h) {
  ctx.lineCap = 'round';
  for (const hand of hands) {
    if (!hand) continue;
    for (const [width, colored] of [[5, false], [2.5, true]]) {
      ctx.lineWidth = width;
      HAND_BONES.forEach((chain, index) => {
        ctx.strokeStyle = colored ? (index === 0 ? '#f80' : '#fe3') : 'rgba(0,0,0,.75)';
        ctx.beginPath();
        chain.forEach((i, k) => (k ? ctx.lineTo(hand[i][0] * w, hand[i][1] * h) : ctx.moveTo(hand[i][0] * w, hand[i][1] * h)));
        ctx.stroke();
      });
    }
  }
}

// Diagnostic : les bras tels que le squelette les pose sur le modele (epaule, coude, poignet, bout de
// la patte), en bleu clair ; trait plein si la main est suivie point par point, pointille sinon. Ils
// doivent tomber sur les points du suivi (vert, jaune) : un ecart vient du calcul, pas du suivi.
function drawArmsDebug(context, w, h) {
  const arms = renderer3d?.armsOnImage(w / h);
  if (!arms) return;
  context.lineCap = 'round';
  for (const arm of arms) {
    context.setLineDash(arm.tracked ? [] : [10, 8]);
    for (const [width, color] of [[9, 'rgba(0,0,0,.8)'], [5, '#4df']]) {
      context.lineWidth = width;
      context.strokeStyle = color;
      context.beginPath();
      arm.points.forEach(([x, y], index) => (index ? context.lineTo(x * w, y * h) : context.moveTo(x * w, y * h)));
      context.stroke();
    }
    context.setLineDash([]);
    context.fillStyle = '#4df';
    for (const [x, y] of arm.points) {
      context.beginPath();
      context.arc(x * w, y * h, 8, 0, Math.PI * 2);
      context.fill();
    }
  }
}

// Diagnostic : ce que la difference avec le decor prend pour la personne, en voile rouge (seulement
// quand une mesure vient d'etre faite : enregistrement en cours, ou suivi du corps perdu).
const silhouetteLayer = document.createElement('canvas');
function drawSilhouetteDebug(w, h) {
  // Seulement quand la silhouette sert vraiment : sinon le voile cache ce qu'on veut regarder.
  const mask = silhouetteUsed ? output?.torsoMask() : null;
  if (!mask) return;
  if (silhouetteLayer.width !== mask.width || silhouetteLayer.height !== mask.height) {
    silhouetteLayer.width = mask.width;
    silhouetteLayer.height = mask.height;
  }
  const layerContext = silhouetteLayer.getContext('2d');
  const image = layerContext.createImageData(mask.width, mask.height);
  for (let i = 0; i < mask.data.length; i++) {
    if (!mask.data[i]) continue;
    image.data[i * 4] = 255;
    image.data[i * 4 + 3] = 110;
  }
  layerContext.putImageData(image, 0, 0);
  dctx.imageSmoothingEnabled = false;
  dctx.drawImage(silhouetteLayer, 0, 0, w, h);
}

// Apercu simple (sans composition) : la camera seule, le skin 3D est un calque au-dessus.
function drawPreview(w, h) {
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  if (state.mirror) {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(video, 0, 0, w, h);
  ctx.restore();
}

function info3dText(renderer, skin, face) {
  if (!renderer) return '3D chargement du moteur';
  const cm = (v) => (v === null || v === undefined ? '?' : `${v > 0 ? '+' : ''}${v.toFixed(0)}`);
  const ahead = renderer.handsAhead().map((hand) => (hand ? `${cm(hand.ahead)} (taille ${cm(hand.size)}, corps ${cm(hand.pose)})` : '-')).join(' / ');
  return `3D ${renderer.status(skin)}${face.pose ? ` z=${face.pose[14]}` : ' sans pose'}${state.debug ? ` - mains ${ahead} cm` : ''}`;
}

/**
 * Dessine l'image courante. `frame` : l'image qui a servi au suivi. `composing` : camera, silhouette
 * effacee et skin fondus dans une seule image (apercu compose) ; `sending` : cette image part aussi
 * vers la camera virtuelle, meme fenetre cachee.
 */
function render({ face, landmarks, body, hands }, frame, { composing, sending }) {
  const w = video.videoWidth;
  const h = video.videoHeight;
  const visible = watched();
  const skin = state.shown;
  const erasing = composing && output.willErase(state.erase, w, h);
  let layer = null;
  if (face && skin) {
    const renderer = ensureRenderer3d();
    // Personne effacee : plus de tete reelle a respecter, le cache de tete trouerait le modele.
    renderer?.setOutput({ fullResolution: sending, occlusion: !erasing });
    if (renderer?.render(face, skin, state.catalog[skin].model)) layer = renderer.canvas;
    if (visible) state.info3d = info3dText(renderer, skin, face);
  }
  if (layer) skinDrawn = true;
  else renderer3d?.clear();
  if (composing) {
    output.compose({ frame, width: w, height: h, erase: state.erase, skin: layer, preview: visible, send: sending });
  }
  if (!visible) return;
  // Image composee : elle contient deja le skin, le calque 3D seul n'est plus montre. Sinon le canvas
  // WebGL est superpose a l'apercu (comme dans l'overlay OBS).
  $('stageout').hidden = !composing;
  $('stageout').classList.toggle('mirror', state.mirror);
  $('stage3d').classList.toggle('composed', composing);
  $('stage3d').classList.toggle('mirror', state.mirror);
  if (!composing) drawPreview(w, h);
  drawCompanionPreview(composing, layer);
  syncCalibration(skin);
  if (debugCanvas.width !== w || debugCanvas.height !== h) {
    debugCanvas.width = w;
    debugCanvas.height = h;
  }
  debugCanvas.classList.toggle('mirror', state.mirror);
  dctx.clearRect(0, 0, w, h);
  if (landmarks) {
    dctx.fillStyle = 'rgba(0,255,255,.8)';
    for (const p of landmarks) dctx.fillRect(p.x * w - 1, p.y * h - 1, 2, 2);
  }
  if (state.debug) drawSilhouetteDebug(w, h);
  if (body) drawBodyDebug(dctx, body, w, h);
  if (hands) drawHandsDebug(dctx, hands, w, h);
  if (state.debug) drawArmsDebug(dctx, w, h);
}

// Le modele du corps ne voit plus personne (ni visage ni epaules : buste debout, tete sortie par le
// haut) : le torse est retrouve par difference avec le decor vide, et le skin garde son corps.
// Seulement quand la personne est effacee : c'est la qu'un decor existe et qu'un corps manquant se voit.
// Une main sur l'objectif remplit l'image comme un buste debout : le skin garde alors sa place (lens-cover.js).
let silhouetteUsed = false;
const lensCover = createLensCover();
const hiddenFace = createHiddenFace(); // mains devant les yeux
function withTorsoFromSilhouette(result, frame) {
  const face = result.face;
  const now = performance.now() / 1000;
  silhouetteUsed = false;
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!needsBodyTracking({ ...state, override: state.shown }) || !output?.willErase(state.erase, w, h)) {
    lensCover.reset();
    return { ...result, face: hiddenFace.step(face, now) };
  }
  if (face && !face.lost) {
    return { ...result, face: lensCover.see(hiddenFace.step(face, now), now) };
  }
  const body = output.torsoBody(frame, w, h);
  const { filled, decor } = output.torsoInfo();
  const { hold, torso } = lensCover.decide({ body: face?.body, hands: face?.hands, filled, decor }, now);
  if (hold) return { ...result, face: hold };
  const fallback = body && torso ? { ...(face ?? handsOnlyFrame(w, h)), body, fromSilhouette: true } : null;
  const shown = hiddenFace.step(lensCover.standing(face, fallback, now), now);
  silhouetteUsed = Boolean(shown?.fromSilhouette);
  return { ...result, face: shown };
}

// Image figee de la video (l'element <video>, lui, peut changer d'image entre deux lectures).
function snapshot(source) {
  try {
    return new VideoFrame(source);
  } catch {
    return source;
  }
}

// Etat de l'image composee pour la ligne de diagnostic.
function outputText(composing, sending) {
  if (!composing) return '';
  const info = output.info();
  let erase = '';
  if (state.erase !== 'off' && !output.hasPlate) erase = ' - effacement sans decor';
  else if (state.erase === 'plate') erase = ' - decor fige';
  else if (state.erase === 'mask') erase = ` - silhouette ${info.silhouetteMs.toFixed(1)} ms`;
  if (!sending) return erase;
  return `${erase} - Klixa Camera ${info.failed ? 'envoi impossible' : `${info.rate.toFixed(0)}/s`}`;
}

// Le moteur de suivi est cree une seule fois, independamment de la camera : la boucle
// demarre des qu'il est pret et attend simplement qu'une image arrive (camera ouverte au
// lancement, par une nouvelle tentative ou par un choix dans la liste).
const ENGINE_RETRY_MS = 5000;

async function createEngineWithRetry() {
  for (;;) {
    try {
      return await createFaceEngine();
    } catch (error) {
      $('status').textContent = `Erreur moteur de suivi : ${error.name} - ${error.message}`;
      console.error('Moteur de suivi indisponible, nouvelle tentative', error);
      await new Promise((resolve) => setTimeout(resolve, ENGINE_RETRY_MS));
    }
  }
}

// Fin du skin : les images continuent le temps qu'OBS masque la source, au lieu de se figer a l'ecran.
// Le processus principal garde la fenetre un peu plus longtemps (TRACKER_LINGER_MS, desktop/main.js).
const CAMERA_TAIL_MS = 1000;

async function main() {
  ensureCamera();
  const engine = await createEngineWithRetry();
  let lastVideoTime = -1;

  let lastStatus = '';
  let wasSending = false;
  let sendUntil = 0;

  // Une image de la camera : suivi, puis apercu et/ou image composee.
  const processFrame = (mode) => {
    // Image composee : l'image est figee avant le suivi, pour que le suivi, la silhouette et la
    // composition portent sur la MEME image (la video, elle, avance pendant le calcul).
    const frame = mode.composing ? snapshot(video) : video;
    try {
      let result = { face: null, landmarks: null };
      // Sans skin a afficher, on ne lance pas l'inference (la fenetre reste une simple camera).
      if (state.shown || state.debug) {
        const t = performance.now();
        // Le corps est calcule si le skin pose par Klixa (envoye a OBS) OU celui de l'apercu en a un :
        // un skin d'apercu sans corps ne doit pas priver l'overlay OBS du torse et des bras.
        result = engine.detect(video, state.debug, needsBodyTracking({ ...state, override: state.shown }), frame);
        stats.inferMs.push(performance.now() - t);
        result = withTorsoFromSilhouette(result, frame);
        recordFrame(result.face, engine.poseInfo(), frame);
        // Camera virtuelle lue par OBS : le skin est deja dans l'image, l'overlay ne doit pas le redessiner.
        // Personne ne la lit (source pas encore ajoutee dans OBS) : l'overlay garde le skin.
        if (state.serverSkin) send(mode.sending && output.isWatched() ? null : result.face);
      } else {
        engine.reset();
        lensCover.reset();
        hiddenFace.reset();
      }
      // Fenetre cachee sans camera virtuelle (suivi pour l'overlay OBS seulement) : l'apercu n'est
      // vu par personne, on economise le rendu.
      if (watched() || mode.sending) render(result, frame, mode);
    } finally {
      if (frame !== video) frame.close();
    }
  };

  const loop = () => {
    const wanted = Boolean(output?.available) && (Boolean(state.serverSkin) || state.cameraTest);
    if (wanted) sendUntil = performance.now() + CAMERA_TAIL_MS;
    const sending = wanted || performance.now() < sendUntil;
    if (!wanted) skinDrawn = false;
    reportCamera(wanted && output.delivering && (skinDrawn || state.cameraTest));
    state.shown = shownSkin(sending);
    const composing = Boolean(output) && (sending || (state.erase !== 'off' && watched()));
    if (wasSending && !sending) output.stop();
    wasSending = sending;
    // L'image precedente est relue AVANT de composer la suivante : sinon sa relecture est encore en
    // attente au moment d'envoyer la nouvelle, et une image sur deux est perdue.
    output?.flush();
    // Image prete (pas pendant un changement de camera) et nouvelle depuis le dernier passage.
    if (video.readyState >= 2 && video.videoWidth > 0 && video.currentTime !== lastVideoTime) {
      lastVideoTime = video.currentTime;
      stats.frames++;
      // Une erreur ponctuelle (image invalide, contexte graphique perdu...) ne doit pas arreter le suivi.
      try {
        processFrame({ composing, sending });
      } catch (error) {
        console.error('Suivi : image ignoree', error);
      }
    }
    output?.flush();
    const now = performance.now();
    if (now - stats.lastLog >= 1000) {
      const avg = stats.inferMs.reduce((s, v) => s + v, 0) / (stats.inferMs.length || 1);
      const pose = engine.poseInfo();
      const poseText = ['worker', 'inline'].includes(pose.mode) ? ` - corps ${pose.mode} ${pose.rate.toFixed(0)}/s ${pose.ms.toFixed(0)} ms` : '';
      stats.text = `${engine.delegate} - ${(stats.frames / ((now - stats.lastLog) / 1000)).toFixed(0)} fps - suivi ${avg.toFixed(1)} ms - ${video.videoWidth}x${video.videoHeight} ${poseText} - OBS : ${state.overlays} overlay${outputText(composing, sending)}${state.info3d ? ` - ${state.info3d}` : ''}`;
      stats.frames = 0;
      stats.inferMs = [];
      stats.lastLog = now;
    }
    const status = state.error ? `Erreur camera : ${state.error}${cameraReady ? '' : ' (nouvelle tentative automatique)'}` : (state.notice || stats.text);
    if (status !== lastStatus) {
      lastStatus = status;
      $('status').textContent = status;
    }
    // Minuteur et non requestAnimationFrame : dans une fenetre cachee, rAF est ralenti a ~1 image/s.
    // 1 ms : une attente plus longue fait rater des images a 60 fps.
    setTimeout(loop, 1);
  };
  loop();
}

main().catch((error) => {
  $('status').textContent = `Erreur suivi : ${error.name} - ${error.message}`;
  console.error(error);
});
