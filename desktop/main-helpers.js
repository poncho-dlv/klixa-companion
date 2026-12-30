// Logique pure du processus principal (desktop/main.js), sortie ici pour être testée
// sans Electron : filtrage de la config reçue du renderer, règle de pare-feu, choix des
// intégrations à reconfigurer, contrôle de l'émetteur IPC et des URL cloud.
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { isLoopbackHost } from '../src/local-server.js';

/**
 * Clés que le formulaire de l'IHM peut écrire via `config:save` (champs de
 * desktop/renderer/index.html). Toute autre clé (CLOUD_WS_URL, PORT,
 * FIREWALL_RULE_CONFIGURED, COMPANION_TOKEN…) est ignorée : seul le main la gère
 * (appairage, pare-feu, réseau local), jamais une page affichée dans la fenêtre.
 */
const FORM_CONFIG_KEYS = Object.freeze([
  'OBS_ENABLED', 'OBS_WS_HOST', 'OBS_WS_PORT', 'OBS_WS_PASSWORD',
  'SB_ENABLED', 'SB_HOST', 'SB_PORT', 'SB_PASSWORD', 'SB_ALLOWED_ACTIONS',
  'CAMSKIN_ENABLED', 'CAMSKIN_PORT', 'CAMSKIN_CAMERA',
  'HUE_ENABLED', 'HUE_BRIDGE_IP', 'HUE_BRIDGE_PORT', 'HUE_LIGHT_IDS',
  'LAN_DEVICES_ENABLED'
]);

/** Ne garde que les clés du formulaire (cf. FORM_CONFIG_KEYS). */
export function pickFormConfig(submitted) {
  const source = submitted && typeof submitted === 'object' ? submitted : {};
  const result = {};
  for (const key of FORM_CONFIG_KEYS) {
    if (Object.hasOwn(source, key)) result[key] = source[key];
  }
  return result;
}

/** Port TCP entier 1-65535, sinon `fallback` (une valeur éditée à la main n'est jamais interpolée telle quelle). */
export function parsePort(value, fallback) {
  const text = String(value ?? '').trim();
  if (!/^\d{1,5}$/.test(text)) return fallback;
  const port = Number(text);
  return port >= 1 && port <= 65535 ? port : fallback;
}

/** Nom fixe de la règle : la retrouver/remplacer sans jamais en accumuler plusieurs. */
const FIREWALL_RULE_NAME = 'Klixa Companion (Appareils LAN)';

/**
 * Script PowerShell (exécuté élevé) qui (re)crée la règle entrante du compagnon.
 * Limitée aux profils privé/domaine et au sous-réseau local : un voisin d'un Wi-Fi
 * public (hôtel, salon) n'atteint pas le port. `exit $LASTEXITCODE` remonte l'échec
 * de `netsh` au lanceur (cf. buildElevatedLauncherCommand).
 */
export function buildFirewallRuleScript(port) {
  const safePort = parsePort(port, null);
  if (safePort === null) throw new Error(`Port invalide pour la règle de pare-feu : ${port}`);
  return [
    `netsh advfirewall firewall delete rule name="${FIREWALL_RULE_NAME}" | Out-Null`,
    `netsh advfirewall firewall add rule name="${FIREWALL_RULE_NAME}" dir=in action=allow protocol=TCP localport=${safePort} profile=private,domain remoteip=localsubnet`,
    'exit $LASTEXITCODE'
  ].join('\r\n');
}

/** Script PowerShell (exécuté élevé) qui supprime la règle (case « appareils LAN » décochée). */
export function buildFirewallRemovalScript() {
  return [
    `netsh advfirewall firewall delete rule name="${FIREWALL_RULE_NAME}" | Out-Null`,
    // Règle déjà absente : netsh sort en 1, ce n'est pas un échec pour nous.
    'exit 0'
  ].join('\r\n');
}

/**
 * Commande passée à `powershell -Command` : relance le script en administrateur
 * (invite UAC), attend sa fin et propage son code de sortie (`Start-Process -Wait`
 * seul ne le fait pas). Le chemin est placé dans une chaîne entre apostrophes :
 * une apostrophe du chemin (`C:\Users\D'Angelo\…`) est doublée.
 */
export function buildElevatedLauncherCommand(scriptPath) {
  const quotedPath = String(scriptPath).replaceAll("'", "''");
  return `$p = Start-Process powershell -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File "${quotedPath}"'; exit $p.ExitCode`;
}

/**
 * Action de pare-feu à mener à la sauvegarde : `create` (règle absente, jamais créée
 * avec succès, ou créée pour un autre port ou par une version antérieure sans
 * restriction de profil, donc sans FIREWALL_RULE_PORT), `remove` (case décochée alors
 * qu'une règle existe), sinon `null`.
 */
export function firewallAction({ lanDevicesEnabled, configured, rulePort, port }) {
  if (lanDevicesEnabled) {
    return configured && String(rulePort ?? '') === String(port) ? null : 'create';
  }
  return configured ? 'remove' : null;
}

const INTEGRATION_SECTIONS = ['obs', 'streamerbot', 'hue', 'camskin'];

function comparable(value) {
  // JSON.stringify ignore les fonctions (onTokensChange, onTrackingDemand).
  return JSON.stringify(value ?? null);
}

/**
 * Compare deux configs runtime (sorties de createConfig) : intégrations à
 * reconfigurer (section modifiée, plus celle du bouton cliqué) et nécessité d'un
 * redémarrage complet (réglage hors intégration modifié, ex. réseau local, ou bouton
 * qui ne vise pas une intégration). Le formulaire est unique : un « Enregistrer »
 * persiste aussi les champs modifiés des autres pages, qui doivent donc être appliqués.
 * @returns {{ restart: boolean, integrations: string[] }}
 */
export function planRuntimeUpdate(previous, next, clickedId) {
  const rest = (config) => {
    const copy = { ...config };
    for (const section of INTEGRATION_SECTIONS) delete copy[section];
    copy.devices = { ...config.devices, tokensJson: undefined };
    return comparable(copy);
  };
  if (!INTEGRATION_SECTIONS.includes(clickedId) || rest(previous) !== rest(next)) {
    return { restart: true, integrations: [] };
  }
  const integrations = INTEGRATION_SECTIONS.filter((section) => section === clickedId
    || comparable(previous[section]) !== comparable(next[section]));
  return { restart: false, integrations };
}

/**
 * Vrai si l'URL de l'émetteur d'un message IPC est la page packagée de l'IHM. Après
 * une navigation (fichier glissé-déposé), le preload serait réinjecté dans une page
 * étrangère : ses appels doivent être refusés.
 */
export function isTrustedRendererUrl(senderUrl, rendererFile) {
  if (typeof senderUrl !== 'string' || !senderUrl.startsWith('file:')) return false;
  try {
    const url = new URL(senderUrl);
    return path.resolve(fileURLToPath(url)) === path.resolve(rendererFile);
  } catch {
    return false;
  }
}

function parseUrl(value) {
  try {
    return new URL(String(value));
  } catch {
    return null;
  }
}

function hostnameOf(url) {
  return url.hostname.replace(/^\[|\]$/g, '');
}

/**
 * URL de liaison cloud acceptée : `wss://`, ou `ws://` seulement vers la boucle locale
 * (développement) — le token compagnon part en en-tête `Authorization`.
 */
export function isAllowedCloudWsUrl(value) {
  const url = parseUrl(value);
  if (!url) return false;
  if (url.protocol === 'wss:') return true;
  return url.protocol === 'ws:' && isLoopbackHost(hostnameOf(url));
}

/**
 * Instance d'appairage : `https://`, ou `http://` seulement vers la boucle locale.
 * Renvoie l'URL normalisée (sans `/` final) ou null.
 */
export function resolvePairingBaseUrl(value) {
  const text = String(value ?? '').trim().replace(/\/+$/, '');
  const url = parseUrl(text);
  if (!url) return null;
  if (url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackHost(hostnameOf(url)))) return text;
  return null;
}
