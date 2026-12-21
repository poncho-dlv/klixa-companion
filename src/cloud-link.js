import { WebSocket } from 'ws';
import { createLogger } from './logger.js';
import { toPublicError } from './public-error.js';
import { positiveOr } from './bounds.js';
import {
  APP_VERSION,
  COMPANION_PROTOCOL_VERSION,
  OUTDATED_CLOSE_CODE,
  isServerTooOld,
  protocolHeaders,
} from './protocol-version.js';

const log = createLogger('cloud-link');
const COMMAND_CACHE_TTL_MS = 5 * 60 * 1000;
const COMMAND_CACHE_MAX_ENTRIES = 1000;
// Fermetures par lesquelles le cloud refuse le token compagnon (régénéré, espace
// supprimé, token faux) : réessayer chaque seconde ne changera rien, seul un nouvel
// appairage règle le problème.
const AUTH_REJECTED_CLOSE_CODES = new Set([4401, 4403]);
const AUTH_RETRY_DELAY_MS = 5 * 60 * 1000;
// Versions incompatibles (compagnon ou serveur trop ancien) : seule une mise à jour règle
// le problème ; on réessaie rarement (le serveur a pu revenir en arrière ou être mis à jour).
const VERSION_RETRY_DELAY_MS = 30 * 60 * 1000;

export function createWebSocketHeartbeat(socket, {
  intervalMs = 30000,
  onTimeout = () => socket.terminate(),
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval
} = {}) {
  let alive = true;
  const onPong = () => { alive = true; };
  socket.on('pong', onPong);
  const timer = setIntervalFn(() => {
    if (!alive) {
      onTimeout();
      return;
    }
    alive = false;
    socket.ping();
  }, intervalMs);
  timer.unref?.();

  return function stopHeartbeat() {
    clearIntervalFn(timer);
    socket.off('pong', onPong);
  };
}

export function createCommandDeduplicator({
  ttlMs = COMMAND_CACHE_TTL_MS,
  maxEntries = COMMAND_CACHE_MAX_ENTRIES,
  now = Date.now
} = {}) {
  const entries = new Map();

  function purgeExpired() {
    const currentTime = now();
    for (const [id, entry] of entries) {
      if (entry.expiresAt > currentTime) break;
      entries.delete(id);
    }
  }

  function execute(id, task) {
    purgeExpired();
    const existing = entries.get(id);
    if (existing) return existing.promise;

    const promise = Promise.resolve().then(task);
    entries.set(id, { expiresAt: now() + ttlMs, promise });
    while (entries.size > maxEntries) {
      entries.delete(entries.keys().next().value);
    }
    return promise;
  }

  return { execute };
}

/**
 * Liaison SORTANTE et persistante vers le serveur Klixa cloud. Le compagnon est
 * client : il ouvre la connexion, le cloud pousse des commandes dedans. Aucune
 * connexion entrante n'est nécessaire (NAS/RPi restent injoignables de l'extérieur).
 */
export function createCloudLink(config, registry, { onCloudStatus = () => {} } = {}) {
  let ws = null;
  let stopped = false;
  let attempt = 0;
  let reconnectTimer = null;
  let stopHeartbeat = null;
  let disconnectTimer = null;
  // Posé par un `connected` dont la fenêtre de protocole est trop ancienne : la fermeture
  // qui suit est alors signalée comme incompatibilité, pas comme une coupure.
  let serverTooOld = false;
  const appVersion = config.appVersion || APP_VERSION;
  // Dernière garde (config.js borne déjà la saisie) : un délai nul ou négatif ferait
  // reconnecter en boucle, un maximum sous le minimum casserait le backoff.
  const minDelayMs = positiveOr(config.reconnect?.minDelayMs, 1000);
  const reconnectConfig = {
    ...config.reconnect,
    minDelayMs,
    maxDelayMs: Math.max(minDelayMs, positiveOr(config.reconnect?.maxDelayMs, 30000)),
  };
  const commandDeduplicator = createCommandDeduplicator();

  // Une coupure suivie d'une reconnexion réussie avant ce délai reste invisible pour
  // l'UI (évite que les sections pilotées par cloudStatus.features, ex. machine à
  // fumée, clignotent affiché/masqué à chaque tentative pendant le backoff initial).
  function notifyConnected(status) {
    if (disconnectTimer) {
      clearTimeout(disconnectTimer);
      disconnectTimer = null;
    }
    onCloudStatus(status);
  }

  function notifyDisconnectedSoon() {
    if (disconnectTimer) return;
    disconnectTimer = setTimeout(() => {
      disconnectTimer = null;
      onCloudStatus({ connected: false, features: {} });
    }, reconnectConfig.minDelayMs);
    disconnectTimer.unref?.();
  }

  function scheduleReconnect({ authRejected = false, versionMismatch = false } = {}) {
    if (stopped) return;
    attempt += 1;
    const {
      minDelayMs,
      maxDelayMs,
      authRetryMs = AUTH_RETRY_DELAY_MS,
      versionRetryMs = VERSION_RETRY_DELAY_MS,
    } = reconnectConfig;
    // Token refusé : on réessaie quand même, mais rarement (le cloud a pu être
    // restauré), plutôt que d'ouvrir une connexion TLS par seconde indéfiniment.
    const delay = versionMismatch
      ? Math.max(versionRetryMs, maxDelayMs)
      : authRejected
        ? Math.max(authRetryMs, maxDelayMs)
        : Math.min(maxDelayMs, minDelayMs * 2 ** (attempt - 1));
    log.warn(`Reconnexion dans ${delay} ms (tentative ${attempt})`);
    reconnectTimer = setTimeout(connect, delay);
  }

  function send(obj) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  }

  // Remontée d'un event local vers le cloud (ex. OBS scènes/stream). Forme du payload =
  // event « brut » { event:{source,type}, data } directement consommable par le cloud
  // (processRawEvent). Émis seulement si la liaison est ouverte (pas de file : un event
  // physique tardif n'a pas de sens à rejouer).
  function sendEvent(payload) {
    send({ type: 'event', payload });
  }

  async function handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      log.warn('Message illisible ignoré');
      return;
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      log.warn('Message non objet ignoré');
      return;
    }
    // Confirmation du handshake cloud (envoyée par le serveur juste après l'upgrade WS,
    // porte les features tenant — ex. machine à fumée — pour que l'app desktop n'affiche
    // que les intégrations effectivement autorisées).
    if (msg.type === 'connected') {
      // Serveur resté en arrière d'une montée cassante : ce compagnon ne sait plus lui
      // parler. On ferme et on le signale (rien à mettre à jour de ce côté).
      if (isServerTooOld(msg.serverProtocol)) {
        log.error('Serveur Klixa trop ancien pour ce compagnon', msg.serverProtocol);
        serverTooOld = true;
        ws?.close(1000, 'server-protocol-too-old');
        return;
      }
      // Le backoff ne repart de zéro qu'une fois le cloud ayant ACCEPTÉ la liaison :
      // le serveur termine le handshake avant de fermer en 4401, `open` ne prouve rien.
      attempt = 0;
      notifyConnected({ connected: true, features: msg.features && typeof msg.features === 'object' ? msg.features : {} });
      return;
    }
    // Le plan de l'espace a changé en cours de connexion (abonnement, essai, bascule de la
    // console d'instance) : le cloud repousse les features à jour, sans reconnexion.
    if (msg.type === 'features') {
      notifyConnected({ connected: true, features: msg.features && typeof msg.features === 'object' ? msg.features : {} });
      return;
    }
    if (msg.type !== 'command') return;
    const { id, name, payload } = msg;
    if (typeof id !== 'string' || !id.trim()) {
      send({ type: 'ack', id: id ?? null, ok: false, error: 'Identifiant de commande invalide', code: 'INVALID_COMMAND_ID' });
      return;
    }
    const ack = await commandDeduplicator.execute(id, async () => {
      try {
        const result = await registry.dispatch(name, payload, { source: 'cloud' });
        return { type: 'ack', id, ok: true, result };
      } catch (err) {
        log.error(`Échec commande ${name}`, err?.message || String(err));
        return { type: 'ack', id, ok: false, ...toPublicError(err) };
      }
    });
    send(ack);
  }

  function connect() {
    if (stopped) return;
    if (!config.url) {
      log.warn('CLOUD_WS_URL non défini — liaison cloud désactivée (mode local seul)');
      return;
    }
    log.info(`Connexion à ${config.url}`);
    ws = new WebSocket(config.url, {
      // Version de protocole lue par le serveur À L'UPGRADE : hors fenêtre, il ferme en
      // 4426 avant tout message.
      headers: {
        ...protocolHeaders(appVersion),
        ...(config.token ? { authorization: `Bearer ${config.token}` } : {}),
      },
      // Échoue vite si le handshake n'aboutit pas (ex. 524 Cloudflare ~100 s) pour
      // que le backoff de reconnexion s'applique au lieu de pendre.
      handshakeTimeout: 10000,
    });

    ws.on('open', () => {
      log.info('Liaison cloud établie');
      stopHeartbeat?.();
      stopHeartbeat = createWebSocketHeartbeat(ws, {
        intervalMs: positiveOr(config.heartbeatMs, 30000),
        onTimeout: () => {
          log.warn('Heartbeat cloud expiré — reconnexion');
          ws.terminate();
        }
      });
      send({
        type: 'hello',
        protocolVersion: COMPANION_PROTOCOL_VERSION,
        appVersion,
        tenantId: config.tenantId,
        token: config.token,
        capabilities: registry.listCommands({ source: 'cloud' }),
      });
    });
    ws.on('message', (data) => handleMessage(data.toString()));
    ws.on('close', (code, reason) => {
      stopHeartbeat?.();
      stopHeartbeat = null;
      const detail = reason?.toString() || '';
      log.warn(`Liaison cloud fermée${code ? ` (code ${code}${detail ? ` : ${detail}` : ''})` : ''}`);
      // Fermeture voulue (`stop()`, ex. redémarrage du runtime par le desktop) : ce lien
      // ne publie plus aucun statut. Sinon son « déconnecté » différé arriverait après le
      // « connecté » du lien suivant, qui partage le même `onCloudStatus`.
      if (stopped) return;
      if (code === OUTDATED_CLOSE_CODE || serverTooOld) {
        // Incompatibilité de version : signalée tout de suite à l'IHM, qui propose la
        // mise à jour (compagnon trop ancien) ou prévient que le serveur l'est.
        const companionOutdated = code === OUTDATED_CLOSE_CODE;
        serverTooOld = false;
        if (disconnectTimer) clearTimeout(disconnectTimer);
        disconnectTimer = null;
        onCloudStatus({
          connected: false,
          features: {},
          ...(companionOutdated ? { companionOutdated: true } : { serverOutdated: true }),
        });
        scheduleReconnect({ versionMismatch: true });
        return;
      }
      if (AUTH_REJECTED_CLOSE_CODES.has(code)) {
        // Signalé tout de suite (pas de délai anti-clignotement) : l'IHM doit dire que
        // le token est refusé et qu'il faut refaire l'appairage.
        if (disconnectTimer) clearTimeout(disconnectTimer);
        disconnectTimer = null;
        onCloudStatus({ connected: false, features: {}, authError: true });
        scheduleReconnect({ authRejected: true });
        return;
      }
      notifyDisconnectedSoon();
      scheduleReconnect();
    });
    ws.on('error', (err) => {
      // 'close' suivra et déclenchera la reconnexion.
      log.error('Erreur liaison cloud', err.message);
    });
  }

  function start() {
    stopped = false;
    connect();
  }

  function stop() {
    stopped = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    if (disconnectTimer) clearTimeout(disconnectTimer);
    disconnectTimer = null;
    stopHeartbeat?.();
    stopHeartbeat = null;
    if (!ws || ws.readyState === WebSocket.CLOSED) return Promise.resolve();
    return new Promise((resolve) => {
      const socket = ws;
      const timer = setTimeout(() => {
        socket.terminate();
        resolve();
      }, 2000);
      timer.unref?.();
      socket.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
      if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
      else socket.close();
    });
  }

  return { start, stop, send, sendEvent };
}
