import process from 'node:process';
import dotenv from 'dotenv';
import { normalizeLightIds } from './integrations/light-utils.js';
import { boundedInt, portOr } from './bounds.js';

dotenv.config();

function bool(value, fallback = false) {
  if (value === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function int(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

// Délais de reconnexion au cloud : un minimum à 0 ouvrirait une connexion en boucle,
// un maximum sous le minimum casserait le backoff.
function reconnectDelays(env) {
  const minDelayMs = boundedInt(env.CLOUD_RECONNECT_MIN_MS, 1000, 250, 60000);
  const maxDelayMs = Math.max(minDelayMs, boundedInt(env.CLOUD_RECONNECT_MAX_MS, 30000, 1000, 600000));
  return { minDelayMs, maxDelayMs };
}

export function createConfig(env = process.env) {
return {
  port: portOr(int(env.PORT, 8786), 8786),
  host: env.COMPANION_HOST || '127.0.0.1',
  localToken: env.COMPANION_LOCAL_TOKEN || '',
  cloud: {
    url: env.CLOUD_WS_URL || '',
    token: env.COMPANION_TOKEN || '',
    tenantId: env.TENANT_ID || '',
    heartbeatMs: boundedInt(env.CLOUD_HEARTBEAT_MS, 30000, 5000, 300000),
    reconnect: reconnectDelays(env),
  },
  hue: {
    // Intégration Hue NATIVE : le compagnon parle directement au bridge sur le LAN.
    // bridgeIp/appKey viennent EXCLUSIVEMENT d'ici (jamais du cloud, cf. hue.js).
    enabled: bool(env.HUE_ENABLED, true),
    bridgeIp: env.HUE_BRIDGE_IP || '',
    bridgePort: portOr(int(env.HUE_BRIDGE_PORT, 443), 443),
    appKey: env.HUE_APP_KEY || '',
    maxLights: boundedInt(env.HUE_MAX_LIGHTS, 50, 1, 200),
    concurrency: boundedInt(env.HUE_CONCURRENCY, 5, 1, 20),
    // Écritures par seconde vers le bridge (~10 conseillé par Philips), toutes commandes confondues.
    maxCommandsPerSecond: boundedInt(env.HUE_MAX_COMMANDS_PER_SECOND, 10, 1, 50),
    // Lampes utilisées avec Klixa, choisies dans l'assistant du compagnon (JSON ou liste
    // séparée par virgules). `selectionConfigured` distingue « jamais choisi » (chaîne
    // vide : Klixa garde sa sélection d'avant) d'un choix explicite, même vide (`[]`).
    lightIds: normalizeLightIds(env.HUE_LIGHT_IDS),
    selectionConfigured: String(env.HUE_LIGHT_IDS ?? '').trim() !== '',
  },
  obs: {
    // Intégration OBS NATIVE (obs-websocket) : le compagnon parle directement à OBS sur le LAN.
    // `overlayBase` n'est PAS configuré ici : il est toujours fourni par le serveur dans la commande.
    enabled: bool(env.OBS_ENABLED, true),
    url: env.OBS_WS_URL || 'ws://127.0.0.1:4455',
    password: env.OBS_WS_PASSWORD || '',
  },
  streamerbot: {
    // Pont Streamer.bot : le compagnon héberge la connexion SB (sur le LAN avec SB).
    enabled: bool(env.SB_ENABLED, true),
    host: env.SB_HOST || '127.0.0.1',
    port: portOr(int(env.SB_PORT, 8080), 8080),
    endpoint: env.SB_ENDPOINT || '/',
    password: env.SB_PASSWORD || '',
    scheme: env.SB_SCHEME || 'ws',
    // Ids d'actions Streamer.bot que Klixa (cloud ou API locale) peut lancer ; vide = toutes
    // (comportement historique : les raccourcis de modération existants continuent de marcher).
    allowedActions: normalizeLightIds(env.SB_ALLOWED_ACTIONS),
  },
  camskin: {
    // Skins camera : page locale (suivi du visage + skins) a charger en Source navigateur OBS.
    // Loopback uniquement ; le port est celui de l'URL a coller dans OBS.
    enabled: bool(env.CAMSKIN_ENABLED, true),
    port: portOr(int(env.CAMSKIN_PORT, 4777), 4777),
    // Sortie « camera virtuelle » : le skin est fondu dans l'image de la camera et publie par le
    // peripherique « Klixa Camera », au lieu d'etre dessine par l'overlay de la Source navigateur.
    camera: bool(env.CAMSKIN_CAMERA, false),
  },
  devices: {
    // Appareils LAN génériques (RPi, ESP...) qui se connectent AU compagnon en WS
    // sortant sur /devices/ws et s'annoncent avec leurs éléments pilotables (switch
    // on/off, lampes, etc.) — la machine à fumée en est un exemple, pas un cas spécial. Voir
    // docs/local-device-agent-plan.md (repo Klixa) pour le protocole complet.
    // Un token PAR DEVICE (jamais COMPANION_LOCAL_TOKEN) : seul son hash est persisté
    // (device-token-store.js), le JSON de l'état est injecté/sauvegardé via
    // (tokensJson/tokensFile/onTokensChange).
    enabled: bool(env.DEVICES_ENABLED, true),
    maxDevices: boundedInt(env.DEVICES_MAX, 20, 1, 200),
    commandTimeoutMs: boundedInt(env.DEVICES_COMMAND_TIMEOUT_MS, 5000, 500, 60000),
    tokensJson: env.DEVICES_TOKENS_JSON || '',
    tokensFile: env.DEVICES_TOKENS_FILE || '',
    onTokensChange: undefined,
  },
};
}

export const config = createConfig();
