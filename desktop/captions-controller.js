// Sous-titres en direct, côté processus principal : télécharge le modèle, lance le moteur dans un
// processus à part, ouvre le micro dans une fenêtre cachée et rend le texte à qui l'écoute (la
// fenêtre du compagnon, et l'intégration `captions` qui le remonte à Klixa). Le son ne quitte
// jamais ce PC.
import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODEL_FILES, SPOKEN_LANGUAGES, recognitionPaths } from '../src/captions/model-catalog.js';
import { ensureModels, missingModelFiles } from '../src/captions/model-download.js';
import { OBS_SOURCE_AUTO, OBS_SOURCE_NONE, realMicrophones, resolveFollowedInput, resolveMicrophone } from '../src/captions/microphone.js';
import { createWaiters } from '../src/captions/waiters.js';
import { t } from '../src/i18n/core.js';

const directory = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_FILE = path.join(directory, '..', 'src', 'captions', 'engine.js');
const CAPTURE_FILE = path.join(directory, 'captions', 'capture.html');
const CAPTURE_PRELOAD = path.join(directory, 'captions', 'capture-preload.cjs');

// Réglages de la brique, mesurés sur un live enregistré (poc/captions/README.md) : 2 cœurs, un
// texte partiel toutes les 400 ms, segments plafonnés à 6 s (au-delà Parakeet bascule en anglais),
// phrase fermée après 0,6 s de silence.
const ENGINE_SETTINGS = Object.freeze({ threads: 2, partialIntervalMs: 400, maxSegmentSeconds: 6, minSilenceSeconds: 0.6 });
const CAPTURE_TIMEOUT_MS = 10_000;
const ENGINE_READY_TIMEOUT_MS = 60_000;
const ENGINE_STOP_TIMEOUT_MS = 10_000;
const ENGINE_FLUSH_TIMEOUT_MS = 3_000;
const PROGRESS_INTERVAL_MS = 250;
const STATS_LOG_INTERVAL_MS = 10_000;
const two = (value) => String(value).padStart(2, '0');
// Heure locale d'une phrase, et nom du fichier de transcription d'une séance.
const clockTime = (date) => `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
const transcriptName = (date) => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}h${two(date.getMinutes())}`;
const MODELS_MB = Math.round(MODEL_FILES.reduce((sum, file) => sum + file.bytes, 0) / 1e6);

/**
 * @param {object} options
 * @param {{ BrowserWindow: any, ipcMain: any, utilityProcess: any }} options.electron
 * @param {string} options.modelsDir
 * @param {string} options.sessionsDir mesures de chaque séance, sans le texte
 * @param {string} options.transcriptsDir transcriptions, si le streamer les demande
 * @param {() => { microphoneId: string, microphoneLabel: string, language: string, keepText: boolean, autoStart: boolean, nativeCaptions: boolean, clipsData: boolean, obsSource: string }} options.loadPrefs
 * @param {(prefs: object) => void} options.savePrefs
 * @param {() => Promise<{ inputName: string, deviceName: string, isDefault: boolean, muted: boolean }[]>} options.getObsMicrophones micros d'OBS, vide s'il n'est pas joignable
 * @param {(text: string) => Promise<unknown>} options.sendNativeCaption sous-titre natif par OBS (Twitch, YouTube)
 * @param {(state: object) => void} options.onState
 * @param {(levels: number[]) => void} [options.onLevels] niveau de la voix par seconde, si le streamer a autorisé l'usage de ses sous-titres pour ses clips
 * @param {(event: import('../src/captions/contracts.js').CaptionEvent) => void} options.onEvent
 * @param {{ info: Function, warn: Function, error: Function }} options.log
 */
export function createCaptionsController({ electron, modelsDir, sessionsDir, transcriptsDir, loadPrefs, savePrefs, getObsMicrophones, sendNativeCaption, onState, onEvent, onLevels, log }) {
  const { BrowserWindow, ipcMain, utilityProcess } = electron;
  const waiters = createWaiters();
  let captureWindow = null;
  let captureReady = null;
  let engine = null;
  let abort = null;
  // Change à chaque démarrage et à chaque arrêt : une étape qui se réveille après coup s'arrête.
  let runId = 0;
  let session = null;
  let microphones = [];
  /** Micros d'OBS (premier = celui des réglages audio), et coupure de chacun tenue à jour par OBS. */
  let obsMicrophones = [];
  let obsMutes = {};
  // Source d'OBS suivie coupée : rien n'est capté tant qu'elle l'est (vie privée). Tenu à jour
  // même hors écoute (syncMute), pour qu'un démarrage micro coupé n'ouvre rien.
  let muted = false;
  // Ouvertures et fermetures du micro l'une après l'autre.
  let captureChain = Promise.resolve();
  let nativeCaptionFailed = false;
  // Début de la diffusion d'OBS (heure du PC), connu de l'hôte : sert à placer une phrase dans la VOD.
  let streamStartedAt = null;
  let state = {
    phase: 'idle',
    progress: null,
    error: '',
    modelsReady: false,
    paused: false,
    recognizer: '',
    stats: null,
    sessionFile: ''
  };

  function prefs() {
    const stored = loadPrefs();
    return { ...stored, language: SPOKEN_LANGUAGES.includes(stored.language) ? stored.language : SPOKEN_LANGUAGES[0] };
  }

  function currentMicrophone() {
    const stored = prefs();
    return resolveMicrophone({ devices: microphones, chosen: { deviceId: stored.microphoneId, label: stored.microphoneLabel }, obs: obsMicrophones[0] || null });
  }

  /** État complet, tel que la fenêtre l'affiche. */
  function getState() {
    const stored = prefs();
    return {
      ...state,
      languages: SPOKEN_LANGUAGES,
      language: stored.language,
      keepText: stored.keepText,
      autoStart: stored.autoStart,
      nativeCaptions: stored.nativeCaptions,
      clipsData: stored.clipsData,
      microphones,
      microphone: currentMicrophone(),
      obsMicrophone: obsMicrophones[0] || null,
      obsSources: obsMicrophones.map((entry) => entry.inputName),
      obsSource: stored.obsSource,
      followedSource: followedInput(),
      modelsMb: MODELS_MB,
      transcriptsDir
    };
  }

  function setState(patch) {
    state = { ...state, ...patch };
    onState(getState());
  }

  // --- Fenêtre de capture --------------------------------------------------------------------

  function fromCapture(event) {
    return Boolean(captureWindow) && !captureWindow.isDestroyed() && event.sender === captureWindow.webContents;
  }

  function destroyCapture() {
    if (captureWindow && !captureWindow.isDestroyed()) captureWindow.destroy();
    captureWindow = null;
    captureReady = null;
  }

  function ensureCapture() {
    if (captureWindow && !captureWindow.isDestroyed()) return captureReady;
    const created = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: CAPTURE_PRELOAD,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        // Sans ça, Chromium ralentit une fenêtre cachée et le son arrive par à-coups.
        backgroundThrottling: false
      }
    });
    captureWindow = created;
    created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    created.webContents.on('will-navigate', (event) => event.preventDefault());
    created.on('closed', () => { if (captureWindow === created) { captureWindow = null; captureReady = null; } });
    captureReady = waiters.wait('capture:ready', CAPTURE_TIMEOUT_MS, t('captions.errors.captureTimeout'));
    // Fenêtre détruite avant d'être prête : personne n'attend plus cette promesse.
    captureReady.catch(() => {});
    created.loadFile(CAPTURE_FILE);
    return captureReady;
  }

  async function commandCapture(command, answer) {
    await ensureCapture();
    const reply = answer ? waiters.wait(answer, CAPTURE_TIMEOUT_MS, t('captions.errors.captureTimeout')) : null;
    captureWindow.webContents.send('captions-capture:command', command);
    return reply;
  }

  function releaseCaptureIfIdle() {
    if (state.phase === 'idle' || state.phase === 'error') destroyCapture();
  }

  ipcMain.on('captions-capture:ready', (event) => { if (fromCapture(event)) waiters.resolve('capture:ready'); });
  ipcMain.on('captions-capture:devices', (event, devices) => {
    if (!fromCapture(event)) return;
    microphones = realMicrophones(devices);
    waiters.resolve('capture:devices', microphones);
    onState(getState());
  });
  ipcMain.on('captions-capture:started', (event, label) => { if (fromCapture(event)) waiters.resolve('capture:started', String(label || '')); });
  ipcMain.on('captions-capture:error', (event, message) => {
    if (!fromCapture(event)) return;
    const error = new Error(t('captions.errors.microphone', { message: String(message || '') }));
    waiters.rejectAll(error);
    if (state.phase === 'listening') fail(error);
  });
  ipcMain.on('captions-capture:audio', (event, samples) => {
    if (fromCapture(event) && engine && state.phase === 'listening' && !muted) engine.postMessage({ type: 'audio', samples });
  });

  // --- Journal de la séance --------------------------------------------------------------------

  function openSession(recognizer, microphoneLabel) {
    const startedAt = Date.now();
    const file = path.join(sessionsDir, `${new Date(startedAt).toISOString().replace(/[:.]/g, '-')}.jsonl`);
    const stored = prefs();
    let chain = mkdir(sessionsDir, { recursive: true });
    const write = (entry) => {
      chain = chain.then(() => appendFile(file, `${JSON.stringify(entry)}\n`)).catch((error) => log.warn('Journal des sous-titres non écrit', error.message));
      return chain;
    };
    write({ type: 'session', startedAt: new Date(startedAt).toISOString(), recognizer, language: stored.language, microphone: microphoneLabel, ...ENGINE_SETTINGS });
    // Transcription : un fichier texte lisible, une ligne par phrase, seulement si le streamer l'a demandé.
    const transcript = path.join(transcriptsDir, `${transcriptName(new Date(startedAt))}.txt`);
    let transcriptChain = stored.keepText ? mkdir(transcriptsDir, { recursive: true }) : null;
    const writeText = (text) => {
      if (!transcriptChain || !text) return;
      transcriptChain = transcriptChain
        .then(() => appendFile(transcript, `[${clockTime(new Date())}] ${text}\n`))
        .catch((error) => log.warn('Transcription non écrite', error.message));
    };
    return { file, startedAt, write, writeText, lastStatsAt: 0 };
  }

  function onEngineMessage(message) {
    if (message.type === 'ready') waiters.resolve('engine:ready', message.recognizer);
    else if (message.type === 'stopped') waiters.resolve('engine:stopped', message.report);
    else if (message.type === 'flushed') waiters.resolve('engine:flushed');
    else if (message.type === 'error') {
      const error = new Error(message.message);
      waiters.rejectAll(error);
      if (state.phase === 'listening') fail(error);
    } else if (message.type === 'event') {
      if (message.event.type === 'Captions.Final') {
        session?.writeText(message.event.text);
        forwardNativeCaption(message.event.text);
        // Phrase datée pour l'outil Clips : son âge (indépendant de l'horloge du PC) et sa place
        // dans la diffusion d'OBS, donc dans la VOD.
        if (typeof message.event.at === 'number') {
          message.event.ageMs = Math.max(0, Date.now() - message.event.at);
          message.event.streamMs = streamStartedAt === null ? null : message.event.at - streamStartedAt;
        }
      }
      onEvent(message.event);
    } else if (message.type === 'levels') {
      onLevels?.(message.levels);
    } else if (message.type === 'measure' && session) {
      session.write({ type: 'final', at: Date.now() - session.startedAt, ...message.measure });
    } else if (message.type === 'stats') {
      setState({ stats: { cpuPercentOfOneCore: message.cpuPercentOfOneCore, memoryMb: message.memoryMb, ...message.summary } });
      if (session && Date.now() - session.lastStatsAt >= STATS_LOG_INTERVAL_MS) {
        session.lastStatsAt = Date.now();
        session.write({ type: 'stats', at: Date.now() - session.startedAt, cpuPercentOfOneCore: message.cpuPercentOfOneCore, memoryMb: message.memoryMb });
      }
    }
  }

  // Sous-titres natifs : OBS incruste le texte dans le flux (bouton « CC » de Twitch et YouTube).
  // Hors diffusion OBS refuse : noté une fois, pas à chaque phrase.
  function forwardNativeCaption(text) {
    if (!prefs().nativeCaptions) return;
    Promise.resolve().then(() => sendNativeCaption(text)).then(() => { nativeCaptionFailed = false; }, (error) => {
      if (!nativeCaptionFailed) log.warn('Sous-titre natif non envoyé à OBS', error.message);
      nativeCaptionFailed = true;
    });
  }

  // --- Micro coupé dans OBS --------------------------------------------------------------------

  // Ferme ou rouvre le micro selon `muted`, pendant l'écoute. La phrase en cours est close à la
  // coupure : ce qui a été dit micro ouvert s'affiche, rien de la suite n'est capté.
  function applyMute(id) {
    captureChain = captureChain.then(async () => {
      if (id !== runId || state.phase !== 'listening' || state.paused === muted) return;
      if (muted) {
        await commandCapture({ type: 'stop' });
        // La fin de la phrase en cours sort avant l'annonce de la pause : Klixa efface alors l'écran après elle.
        const flushed = waiters.wait('engine:flushed', ENGINE_FLUSH_TIMEOUT_MS, t('captions.errors.engineTimeout')).catch(() => {});
        engine?.postMessage({ type: 'flush' });
        await flushed;
      } else {
        await commandCapture({ type: 'start', deviceId: currentMicrophone().deviceId }, 'capture:started');
      }
      if (id !== runId) return;
      session?.write({ type: muted ? 'paused' : 'resumed', at: Date.now() - session.startedAt });
      setState({ paused: muted });
      // Changé pendant l'ouverture ou la fermeture : on recommence.
      if (state.paused !== muted) applyMute(id);
    }).catch((error) => { if (id === runId) return fail(error); });
    return captureChain;
  }

  // Source d'OBS dont la coupure met en pause : celle choisie, sinon celle branchée sur le même
  // périphérique que le micro du compagnon. Aucune si ce micro n'est pas dans OBS.
  function followedInput() {
    return resolveFollowedInput({ choice: prefs().obsSource, microphone: currentMicrophone(), obsMicrophones });
  }

  // À rappeler dès que change la source suivie, son état, le micro ou le choix du streamer.
  function syncMute() {
    const followed = followedInput();
    muted = Boolean(followed) && obsMutes[followed] === true;
    if (state.phase === 'listening') applyMute(runId);
  }

  /** OBS annonce l'état de ses micros (coupés ou non), ou qu'il n'est plus joignable. */
  function setObsMicrophoneState(next) {
    obsMutes = next?.connected ? { ...next.mutes } : {};
    if (!next?.connected) obsMicrophones = [];
    syncMute();
    onState(getState());
    // Micro ajouté, retiré ou renommé dans OBS (ou OBS revenu) : la liste, avec les périphériques, est relue.
    const known = obsMicrophones.map((entry) => entry.inputName).sort().join('\n');
    if (next?.connected && Object.keys(next.mutes).sort().join('\n') !== known) {
      reloadObsMicrophones().then(() => onState(getState()), () => {});
    }
  }

  async function reloadObsMicrophones() {
    const list = await getObsMicrophones().catch(() => []);
    obsMicrophones = Array.isArray(list) ? list.filter((entry) => entry?.inputName) : [];
    // Lecture fraîche : elle complète ce qu'OBS a déjà annoncé.
    for (const entry of obsMicrophones) obsMutes[entry.inputName] = entry.muted === true;
    syncMute();
  }

  // --- Moteur ----------------------------------------------------------------------------------

  function killEngine() {
    const current = engine;
    engine = null;
    current?.removeAllListeners('exit');
    current?.kill();
  }

  async function startEngine() {
    const child = utilityProcess.fork(ENGINE_FILE, [], { serviceName: 'Klixa Companion (sous-titres)' });
    engine = child;
    child.on('message', onEngineMessage);
    child.on('exit', (code) => {
      if (engine !== child) return;
      engine = null;
      const error = new Error(t('captions.errors.engineStopped', { code }));
      waiters.rejectAll(error);
      if (state.phase === 'listening') fail(error);
    });
    const ready = waiters.wait('engine:ready', ENGINE_READY_TIMEOUT_MS, t('captions.errors.engineTimeout'));
    child.postMessage({ type: 'start', config: { paths: recognitionPaths(modelsDir), language: prefs().language, clipsData: prefs().clipsData, ...ENGINE_SETTINGS } });
    return ready;
  }

  async function teardown() {
    session = null;
    killEngine();
    destroyCapture();
  }

  async function fail(error) {
    runId += 1;
    log.error('Sous-titres arrêtés', error.message);
    session?.write({ type: 'error', at: Date.now() - session.startedAt, message: error.message });
    await teardown();
    setState({ phase: 'error', progress: null, error: error.message, paused: false });
  }

  // --- Commandes de la fenêtre -----------------------------------------------------------------

  /** Relit les micros du PC, le micro d'OBS et la présence du modèle. */
  async function refresh() {
    const [, , missing] = await Promise.all([
      commandCapture({ type: 'list' }, 'capture:devices').catch((error) => { log.warn('Liste des micros illisible', error.message); }),
      reloadObsMicrophones(),
      missingModelFiles(modelsDir, MODEL_FILES)
    ]);
    releaseCaptureIfIdle();
    setState({ modelsReady: missing.length === 0 });
    return getState();
  }

  async function downloadModels(id) {
    const missing = await missingModelFiles(modelsDir, MODEL_FILES);
    if (missing.length === 0) return;
    setState({ phase: 'downloading', progress: 0 });
    abort = new AbortController();
    let lastPush = 0;
    await ensureModels({
      dir: modelsDir,
      files: MODEL_FILES,
      signal: abort.signal,
      onProgress({ received, total }) {
        if (id !== runId || Date.now() - lastPush < PROGRESS_INTERVAL_MS) return;
        lastPush = Date.now();
        setState({ progress: total ? received / total : 0 });
      }
    });
  }

  /** Télécharge le modèle à l'avance, pour que le premier live ne commence pas par 670 Mo à charger. */
  async function prepare() {
    if (state.phase !== 'idle' && state.phase !== 'error') return;
    runId += 1;
    const id = runId;
    try {
      await downloadModels(id);
      if (id === runId) setState({ phase: 'idle', progress: null, error: '', modelsReady: true });
    } catch (error) {
      if (id === runId) await fail(error);
    }
  }

  async function start() {
    if (state.phase !== 'idle' && state.phase !== 'error') return getState();
    runId += 1;
    const id = runId;
    setState({ phase: 'loading', progress: null, error: '', stats: null, sessionFile: '', recognizer: '', paused: false });
    try {
      await downloadModels(id);
      if (id !== runId) return getState();
      setState({ phase: 'loading', progress: null, modelsReady: true });
      const recognizer = await startEngine();
      if (id !== runId) return getState();
      await refresh();
      if (id !== runId) return getState();
      const microphone = currentMicrophone();
      // Source suivie déjà coupée dans OBS : on démarre en pause, sans ouvrir le micro.
      const label = muted ? '' : await commandCapture({ type: 'start', deviceId: microphone.deviceId }, 'capture:started');
      if (id !== runId) return getState();
      session = openSession(recognizer, label || microphone.label);
      log.info('Sous-titres démarrés', { recognizer, microphone: label || microphone.label, source: microphone.source, paused: muted });
      setState({ phase: 'listening', recognizer, sessionFile: session.file, paused: muted });
    } catch (error) {
      // Arrêt demandé pendant le démarrage : stop() a déjà remis l'état à zéro.
      if (id === runId) await fail(error);
    }
    return getState();
  }

  async function stop() {
    const wasListening = state.phase === 'listening';
    runId += 1;
    abort?.abort();
    abort = null;
    waiters.rejectAll(new Error(t('captions.errors.stopped')));
    if (wasListening && engine) {
      setState({ phase: 'stopping' });
      const closing = session;
      try {
        await commandCapture({ type: 'stop' });
        const stopped = waiters.wait('engine:stopped', ENGINE_STOP_TIMEOUT_MS, t('captions.errors.engineTimeout'));
        engine.postMessage({ type: 'stop' });
        await closing?.write({ type: 'summary', ...(await stopped) });
      } catch (error) {
        log.warn('Arrêt des sous-titres incomplet', error.message);
      }
    }
    await teardown();
    setState({ phase: 'idle', progress: null, error: '', paused: false });
    return getState();
  }

  /** Enregistre le micro, la langue ou la conservation du texte ; rouvre le micro s'il a changé en cours d'écoute. */
  async function setPrefs(next = {}) {
    const before = currentMicrophone();
    const stored = loadPrefs();
    const updated = { ...stored };
    if (typeof next.microphoneId === 'string') {
      const found = microphones.find((device) => device.deviceId === next.microphoneId);
      updated.microphoneId = found ? found.deviceId : '';
      updated.microphoneLabel = found ? found.label : '';
    }
    if (SPOKEN_LANGUAGES.includes(next.language)) updated.language = next.language;
    if (typeof next.keepText === 'boolean') updated.keepText = next.keepText;
    if (typeof next.autoStart === 'boolean') updated.autoStart = next.autoStart;
    if (typeof next.nativeCaptions === 'boolean') updated.nativeCaptions = next.nativeCaptions;
    if (typeof next.clipsData === 'boolean') updated.clipsData = next.clipsData;
    if (typeof next.obsSource === 'string') {
      const known = next.obsSource === OBS_SOURCE_NONE || obsMicrophones.some((entry) => entry.inputName === next.obsSource);
      updated.obsSource = known ? next.obsSource : OBS_SOURCE_AUTO;
    }
    savePrefs(updated);
    if (updated.autoStart && !stored.autoStart) void prepare();
    const after = currentMicrophone();
    if (state.phase === 'listening' && !state.paused && after.deviceId !== before.deviceId) {
      try {
        const label = await commandCapture({ type: 'start', deviceId: after.deviceId }, 'capture:started');
        session?.write({ type: 'microphone', at: Date.now() - session.startedAt, microphone: label || after.label });
      } catch (error) {
        await fail(error);
      }
    }
    syncMute();
    onState(getState());
    return getState();
  }

  return {
    getState,
    refresh,
    setPrefs,
    start,
    stop,
    setObsMicrophoneState,
    /** Début de la diffusion d'OBS (heure du PC en ms), ou `null` hors diffusion. */
    setStreamStartedAt(value) {
      streamStartedAt = Number.isFinite(value) ? value : null;
    },
    /** Vrai pour la fenêtre de capture : la seule à qui le micro est accordé. */
    isCaptureContents: (contents) => Boolean(contents) && Boolean(captureWindow) && !captureWindow.isDestroyed() && contents === captureWindow.webContents,
    /** À la fermeture de l'application. */
    dispose() {
      runId += 1;
      abort?.abort();
      killEngine();
      destroyCapture();
    }
  };
}
