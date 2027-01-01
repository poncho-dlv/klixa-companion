import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { createLogger } from '../logger.js';
import { t } from '../i18n/core.js';
import { userError } from '../public-error.js';
import { isAllowedOrigin, isAllowedRequestHost } from '../local-server.js';
import { ignoreSocketErrors, parseRequestUrl } from '../ws-safety.js';
import { SKINS } from './camskin/web/skins.js';
import { STORE_PREFIX, cloudOrigin, createSkinStore } from './camskin/skin-store.js';
import { TRIAL_PREFIX } from './camskin/skin-trial.js';
import { sanitizePoseAndBlend } from './camskin/web/skin-manifest.js';
import { sanitizeBody, sanitizeHands } from './camskin/web/body-rig.js';

const log = createLogger('camskin');
const directory = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

export const MAX_DURATION_MS = 3600000;
const WS_PATH = '/ws';
// Photo du decor vide du streamer (une piece de chez lui) : jamais affichable depuis un autre site.
const PLATE_PATH = '/plate.jpg';
const MAX_WS_PAYLOAD = 16 * 1024;
const MAX_OVAL_POINTS = 64;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp'
};

// Pages servies a elles-memes : aucun reseau exterieur. `wasm-unsafe-eval` est requis par
// MediaPipe (WebAssembly) ; la WebSocket ne vise que ce meme serveur local.
const PAGE_CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  // `blob:` : textures contenues dans un modele glTF, que three.js relit depuis la memoire de la page.
  "connect-src 'self' blob: ws://127.0.0.1:* ws://localhost:*",
  "worker-src 'self' blob:"
].join('; ');

function resolveVendorDir() {
  try {
    return path.dirname(require.resolve('@mediapipe/tasks-vision/package.json'));
  } catch {
    return path.resolve(directory, '..', '..', 'node_modules', '@mediapipe', 'tasks-vision');
  }
}

function resolveThreeDir(...parts) {
  try {
    // `three` n'expose pas son package.json : on remonte depuis l'entree CommonJS (build/three.cjs).
    return path.join(path.dirname(require.resolve('three')), '..', ...parts);
  } catch {
    return path.resolve(directory, '..', '..', '..', 'node_modules', 'three', ...parts);
  }
}

// Dans l'application installee, electron-builder exclut le dossier `examples` des node_modules :
// les addons utiles sont donc copies dans `resources/three-addons` (extraResources).
function resolveThreeAddonsDir() {
  if (process.resourcesPath) {
    const packaged = path.join(process.resourcesPath, 'three-addons');
    if (fs.existsSync(path.join(packaged, 'loaders', 'GLTFLoader.js'))) return packaged;
  }
  return resolveThreeDir('examples', 'jsm');
}

// Les modules d'exemples de three.js (GLTFLoader...) importent `'three'` par son nom nu, que le
// navigateur ne sait pas resoudre sans import map (un import map en ligne serait bloque par la
// CSP). On reecrit donc cet unique specificateur vers le fichier servi localement.
const THREE_BARE_IMPORT = /(from\s*)(['"])three\2/g;
function rewriteThreeImports(source) {
  return source.replace(THREE_BARE_IMPORT, '$1$2/vendor-three/three.module.js$2');
}

/** Skins livres avec l'application (id + libelle), dans l'ordre de la page. */
export function listSkins() {
  return Object.entries(SKINS).map(([id, skin]) => ({ id, label: skin.label }));
}

const noStoreSkin = () => false;

/**
 * Valide `skin` : '' / 'none' / null = retirer le skin, sinon un id connu (livre avec l'application, ou du
 * store : `isStoreSkin`, casse comprise).
 * @returns {string|null} id du skin, ou null pour "aucun"
 */
export function normalizeSkin(value, isStoreSkin = noStoreSkin) {
  if (value === undefined || value === null) return null;
  if (isStoreSkin(String(value).trim())) return String(value).trim();
  const skin = String(value).trim().toLowerCase();
  if (skin === '' || skin === 'none') return null;
  if (!Object.hasOwn(SKINS, skin)) {
    const error = userError(t('errors.camskinUnknownSkin', { skin }));
    error.code = 'INVALID_SKIN';
    throw error;
  }
  return skin;
}

/** Valide `durationMs` : absent / 0 = permanent, sinon entier entre 1 et MAX_DURATION_MS. */
export function normalizeDuration(value) {
  if (value === undefined || value === null || value === '') return 0;
  const ms = Number(value);
  if (!Number.isInteger(ms) || ms < 0 || ms > MAX_DURATION_MS) {
    const error = userError(t('errors.camskinInvalidDuration', { max: MAX_DURATION_MS }));
    error.code = 'INVALID_DURATION';
    throw error;
  }
  return ms;
}

const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const point = (p) => p && finite(p.x) && finite(p.y) ? { x: p.x, y: p.y } : null;

/**
 * Valide un visage recu du suivi avant de le relayer aux overlays : forme et bornes strictes
 * (un client local ne doit pas pouvoir faire planter ou saturer la page OBS).
 * @returns {object|null} le visage nettoye, ou null s'il est invalide
 */
export function sanitizeFace(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const { w, h, cx, cy, u, angle, jaw } = raw;
  if (![w, h, cx, cy, u, angle, jaw].every(finite)) return null;
  if (w < 16 || h < 16 || w > 8192 || h > 8192) return null;
  // Échelle du visage : négative, elle sert de rayon à ctx.arc (IndexSizeError). Une trame
  // « mains seules » envoie u: 0.
  if (u < 0) return null;
  const nose = point(raw.nose);
  const mouth = point(raw.mouth);
  const look = point(raw.look);
  if (!nose || !mouth || !look) return null;
  if (!Array.isArray(raw.oval) || raw.oval.length > MAX_OVAL_POINTS) return null;
  const oval = raw.oval.map(point);
  if (oval.includes(null)) return null;
  const face = { w, h, cx, cy, u, angle, jaw, nose, mouth, look, oval };
  // Visage perdu mais corps suivi : le rendu garde la derniere pose de tete.
  if (raw.lost === true) face.lost = true;
  // Objectif bouche par une main : bras (0 gauche, 1 droit) dont la patte refait le geste.
  if (raw.cover === 0 || raw.cover === 1) face.cover = raw.cover;
  // Pose 3D et blendshapes : facultatifs (skins 3D), refuses s'ils sont mal formes.
  const extra = sanitizePoseAndBlend(raw);
  if (!extra) return null;
  // Points du corps et mains suivies (skins avec corps) : facultatifs, refuses s'ils sont mal formes.
  const out = { ...face, ...extra };
  if (raw.body !== undefined && raw.body !== null) {
    out.body = sanitizeBody(raw.body);
    if (!out.body) return null;
  }
  if (raw.hands !== undefined && raw.hands !== null) {
    out.hands = sanitizeHands(raw.hands);
    if (!out.hands) return null;
  }
  // Mains seules : ni visage ni corps, le rendu ne dessine que les pattes.
  if (raw.handsOnly === true) out.handsOnly = true;
  return out;
}

/**
 * Skins camera. Deux pages locales, un moteur commun :
 *  - `tracker.html` (fenetre du compagnon) ouvre la camera (webcam ou OBS Virtual Camera),
 *    fait le suivi du visage, affiche l'apercu et envoie les donnees de visage ;
 *  - `/` (overlay.html, Source navigateur OBS, fond transparent) dessine le skin a partir de
 *    ces donnees, par-dessus la source camera d'OBS. Elle n'ouvre jamais la camera.
 * Les commandes `camskin.*` choisissent le skin ; `onTrackingDemand(bool)` previent l'hote
 * (fenetre Electron) qu'il faut lancer ou arreter le suivi ; `onCameraOutput(bool)`, que des images
 * partent (ou ne partent plus) vers la camera virtuelle.
 * Serveur DEDIE, loopback uniquement, separe du serveur de commandes (actions sensibles).
 */
// Au-delà de ce volume en attente d'envoi (≈ 16 trames maximales), un overlay ne lit
// plus (source OBS figée, débogueur en pause) : ses trames sont jetées au lieu de
// s'accumuler dans la mémoire du compagnon (60 trames/s, sans fin).
export const MAX_OVERLAY_BUFFERED_BYTES = 64 * 1024;

/**
 * Relaie une trame de visage aux overlays ouverts. Les trames sont jetables (seule la
 * dernière compte) : un overlay dont la file d'envoi dépasse `maxBuffered` est sauté.
 * @returns {number} nombre d'overlays servis
 */
export function relayFaceFrame(overlays, frame, maxBuffered = MAX_OVERLAY_BUFFERED_BYTES) {
  let sent = 0;
  for (const overlay of overlays) {
    if (overlay.readyState !== 1 || overlay.bufferedAmount > maxBuffered) continue;
    overlay.send(frame);
    sent++;
  }
  return sent;
}

export function createCamskinIntegration(cfg = {}, { emitEvent } = {}) {
  const webDir = path.join(directory, 'camskin', 'web');
  const mounts = [
    ['/vendor/', resolveVendorDir()],
    ['/vendor-three/', resolveThreeDir('build')],
    ['/vendor-three-addons/', resolveThreeAddonsDir()],
    ['/models/', cfg.modelsDir || path.resolve(directory, '..', '..', 'assets', 'camskin')],
    ['/', webDir]
  ];

  const threeAddonsDir = mounts.find(([prefix]) => prefix === '/vendor-three-addons/')[1];
  const state = { skin: null, expiresAt: null };
  let timer = null;
  let demand = false;
  // Fenetre de suivi qui alimente la camera virtuelle, s'il y en a une.
  let cameraSource = null;
  const overlays = new Set();
  const trackers = new Set();

  // Absent hors de l'application de bureau (aucun dossier) : seuls les skins livres sont proposes.
  const store = cfg.skinsDir
    ? createSkinStore({ dir: cfg.skinsDir, origin: cloudOrigin(cfg.cloudUrl), fetchImpl: cfg.fetchImpl, onChange: onSkinsChange })
    : null;
  const isStoreSkin = (id) => Boolean(store?.has(id));

  function onSkinsChange() {
    // Skin retire de l'espace pendant qu'il est a l'antenne.
    if (state.skin && !Object.hasOwn(SKINS, state.skin) && !isStoreSkin(state.skin)) applySkin(null, 0);
    else broadcastState();
  }

  /** Tout ce que les pages peuvent afficher, avec l'adresse de chaque modele. */
  function pageSkins() {
    return [
      ...Object.entries(SKINS).map(([id, skin]) => ({ id, ...skin })),
      ...(store?.list() ?? []).map((skin) => ({ id: skin.id, label: skin.name, model: store.manifestUrl(skin), body: true }))
    ];
  }

  function publicState() {
    return { skin: state.skin, expiresAt: state.expiresAt };
  }

  function statusSnapshot() {
    return { ...publicState(), overlays: overlays.size, trackers: trackers.size };
  }

  function sendAll(message) {
    const frame = JSON.stringify(message);
    for (const ws of [...overlays, ...trackers]) if (ws.readyState === 1) ws.send(frame);
  }

  const pageState = () => ({ type: 'state', ...statusSnapshot(), skins: pageSkins() });

  // Skin à l'essai (skin-trial.js) : annoncé au suivi seul, l'overlay OBS ne le connaît pas.
  const sendTrial = (sockets) => {
    const frame = JSON.stringify({ type: 'trial', skin: cfg.skinTrial?.page() ?? null });
    for (const ws of sockets) if (ws.readyState === 1) ws.send(frame);
  };
  const forgetTrial = cfg.skinTrial?.onChange(() => sendTrial(trackers));

  function broadcastState() {
    sendAll(pageState());
  }

  function syncDemand() {
    const next = state.skin !== null;
    if (next === demand) return;
    demand = next;
    try {
      cfg.onTrackingDemand?.(demand);
    } catch (err) {
      log.error('Erreur onTrackingDemand', err.message);
    }
  }

  function setCameraSource(tracker) {
    const changed = Boolean(tracker) !== Boolean(cameraSource);
    cameraSource = tracker;
    if (!changed) return;
    try {
      cfg.onCameraOutput?.(Boolean(tracker));
    } catch (err) {
      log.error('Erreur onCameraOutput', err.message);
    }
  }

  function clearTimer() {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  function applySkin(skin, durationMs) {
    clearTimer();
    state.skin = skin;
    state.expiresAt = skin && durationMs > 0 ? Date.now() + durationMs : null;
    if (skin && durationMs > 0) {
      timer = setTimeout(() => {
        timer = null;
        state.skin = null;
        state.expiresAt = null;
        broadcastState();
        syncDemand();
        emitEvent?.({ event: { source: 'CamSkin', type: 'Expired' }, data: {} });
      }, durationMs);
      timer.unref?.();
    }
    broadcastState();
    syncDemand();
  }

  function resolveFile(urlPath) {
    let clean;
    try {
      clean = decodeURIComponent(urlPath.split('?')[0]);
    } catch {
      return null;
    }
    // La racine est l'overlay OBS (c'est l'URL a coller dans la Source navigateur).
    if (clean === '/') clean = '/overlay.html';
    if (clean === PLATE_PATH) return cfg.plateFile && isRegularFile(cfg.plateFile) ? cfg.plateFile : null;
    for (const [prefix, dir] of mounts) {
      if (!clean.startsWith(prefix)) continue;
      const file = path.resolve(dir, clean.slice(prefix.length));
      if (file.startsWith(dir + path.sep) && isRegularFile(file)) return file;
    }
    return null;
  }

  function isRegularFile(file) {
    try {
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  }

  const server = http.createServer((req, res) => {
    if (!isAllowedOrigin(req.headers.origin) || !isAllowedRequestHost(req.headers.host, '127.0.0.1')) {
      res.writeHead(403).end('forbidden');
      return;
    }
    if (req.method !== 'GET') {
      res.writeHead(405).end('method not allowed');
      return;
    }
    const pathname = parseRequestUrl(req)?.pathname;
    if (!pathname) {
      res.writeHead(400).end('bad request');
      return;
    }

    if (pathname === '/state') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(statusSnapshot()));
      return;
    }

    if (pathname === PLATE_PATH && !['same-origin', undefined].includes(req.headers['sec-fetch-site'])) {
      res.writeHead(403).end('forbidden');
      return;
    }

    const stored = pathname.startsWith(STORE_PREFIX) ? store?.resolve(pathname)
      : pathname.startsWith(TRIAL_PREFIX) ? cfg.skinTrial?.resolve(pathname) : null;
    if (stored?.manifest) {
      res.writeHead(200, { 'Content-Type': TYPES['.json'], 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache' });
      res.end(JSON.stringify(stored.manifest));
      return;
    }

    if (stored?.content) {
      res.writeHead(200, { 'Content-Type': TYPES['.glb'], 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
      res.end(stored.content);
      return;
    }

    const file = stored?.file ?? resolveFile(req.url);
    if (!file) {
      res.writeHead(404).end('not found');
      return;
    }
    const headers = {
      'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-cache'
    };
    if (path.extname(file) === '.html') headers['Content-Security-Policy'] = PAGE_CSP;
    // Le fichier peut disparaître ou être verrouillé entre la résolution et la lecture
    // (antivirus, réexport Blender, mise à jour) : une erreur de lecture répond 500 au
    // lieu de lever hors de tout écouteur et de fermer le compagnon.
    if (file.startsWith(threeAddonsDir + path.sep) && path.extname(file) === '.js') {
      let source;
      try {
        source = fs.readFileSync(file, 'utf8');
      } catch (err) {
        log.warn('Fichier skins camera illisible', err.message);
        res.writeHead(500).end('read error');
        return;
      }
      res.writeHead(200, headers);
      res.end(rewriteThreeImports(source));
      return;
    }
    const stream = fs.createReadStream(file);
    stream.once('open', () => {
      res.writeHead(200, headers);
      stream.pipe(res);
    });
    stream.once('error', (err) => {
      log.warn('Fichier skins camera illisible', err.message);
      if (!res.headersSent) res.writeHead(500).end('read error');
      else res.destroy();
    });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD });

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    const url = parseRequestUrl(req);
    // Meme garde que les routes HTTP : Origin et Host loopback uniquement (anti-CSRF et
    // anti-DNS-rebinding), puis chemin et role connus.
    const role = url?.searchParams.get('role');
    if (!url || !isAllowedOrigin(req.headers.origin) || !isAllowedRequestHost(req.headers.host, '127.0.0.1')
      || url.pathname !== WS_PATH || !['overlay', 'tracker'].includes(role)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      // Trame > MAX_WS_PAYLOAD ou invalide : sans écouteur, 'error' fermait le compagnon.
      ignoreSocketErrors(ws);
      const group = role === 'tracker' ? trackers : overlays;
      group.add(ws);
      ws.send(JSON.stringify(pageState()));
      if (role === 'tracker') sendTrial([ws]);
      broadcastState();
      ws.on('message', (data) => {
        // Seul le suivi envoie des donnees ; elles sont relayees aux overlays uniquement.
        if (role !== 'tracker') return;
        let message;
        try {
          message = JSON.parse(data.toString());
        } catch {
          return;
        }
        if (message?.type === 'camera') {
          if (message.active === true) setCameraSource(ws);
          else if (cameraSource === ws) setCameraSource(null);
          return;
        }
        if (message?.type !== 'face') return;
        const face = message.face === null ? null : sanitizeFace(message.face);
        if (message.face !== null && !face) return;
        relayFaceFrame(overlays, JSON.stringify({ type: 'face', face }));
      });
      ws.on('close', () => {
        group.delete(ws);
        if (cameraSource === ws) setCameraSource(null);
        broadcastState();
      });
    });
  });

  const port = Number.isInteger(cfg.port) ? cfg.port : 4777;
  // Écoute ouverte par start(), que le registre appelle une fois l'intégration acceptée.
  let ready = null;
  let stopped = false;
  function start() {
    if (ready) return ready;
    if (stopped) return Promise.reject(new Error('Serveur skins camera arrêté'));
    ready = new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', reject);
        server.on('error', (err) => log.error('Serveur skins camera en erreur', err.message));
        log.info(`Skins camera : overlay OBS sur http://127.0.0.1:${server.address().port}/`);
        resolve();
      });
    });
    // Un echec de bind (port pris) ne doit pas faire tomber le compagnon : il est remonte
    // par le healthcheck, l'integration reste enregistree mais inactive.
    ready.catch((err) => log.error('Serveur skins camera non demarre', err.message));
    return ready;
  }

  function currentPort() {
    return server.listening ? server.address().port : port;
  }

  return {
    id: 'camskin',
    start,
    get port() {
      return currentPort();
    },
    commands: {
      'camskin.set-skin': async (payload = {}) => {
        const skin = normalizeSkin(payload.skin, isStoreSkin);
        const durationMs = skin ? normalizeDuration(payload.durationMs) : 0;
        applySkin(skin, durationMs);
        return publicState();
      },
      'camskin.status': async () => ({
        ...statusSnapshot(),
        port: currentPort(),
        url: `http://127.0.0.1:${currentPort()}/`,
        trackerUrl: `http://127.0.0.1:${currentPort()}/tracker.html`,
        ...(store ? { storeSkins: store.status() } : {})
      }),
      'camskin.list-skins': async () => ({ skins: pageSkins().map(({ id, label }) => ({ id, label })) }),
      // Le telechargement continue apres la reponse : son avancement se lit dans `camskin.status`.
      ...(store ? { 'camskin.sync-skins': async (payload = {}) => ({ skins: store.sync(payload.skins).skins }) } : {})
    },
    healthcheck: async () => {
      if (!ready) throw new Error('Serveur skins camera non démarré');
      await ready;
      return { port: currentPort(), overlays: overlays.size, trackers: trackers.size, skin: state.skin };
    },
    async stop() {
      stopped = true;
      clearTimer();
      // Reconfiguration ou désactivation pendant un skin actif : sans ce retrait, l'hôte
      // garde la fenêtre de suivi (et la webcam) ouverte, et la nouvelle instance, qui
      // démarre sans demande, ne le préviendra jamais.
      state.skin = null;
      state.expiresAt = null;
      syncDemand();
      setCameraSource(null);
      forgetTrial?.();
      await store?.stop();
      for (const ws of [...overlays, ...trackers]) ws.terminate();
      overlays.clear();
      trackers.clear();
      wss.close();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    }
  };
}
