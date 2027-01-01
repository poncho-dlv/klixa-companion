import { createHueIntegration } from './hue.js';
import { createObsIntegration } from './obs.js';
import { createStreamerbotIntegration } from './streamerbot.js';
import { createCamskinIntegration } from './camskin.js';
import { createCaptionsIntegration } from './captions.js';
import { createLogger } from '../logger.js';

const log = createLogger('integrations');

/**
 * Enregistre les intégrations activées. `emitEvent` permet à une intégration de
 * REMONTER des events vers le cloud (ex. OBS scènes/stream). Point d'extension :
 * ajouter ici les futures intégrations locales (Streamer.bot, etc.).
 */
export function registerIntegrations(registry, config, { emitEvent } = {}) {
  for (const id of ['hue', 'obs', 'streamerbot', 'camskin', 'captions']) registerIntegration(registry, id, config, { emitEvent });
}

const FACTORIES = {
  hue: { label: 'Hue', enabled: (config) => config.hue.enabled, create: (config, options) => createHueIntegration(config.hue, options) },
  obs: { label: 'OBS', enabled: (config) => config.obs.enabled, create: (config, options) => createObsIntegration(config.obs, options) },
  streamerbot: { label: 'Streamer.bot', enabled: (config) => config.streamerbot.enabled, create: (config, options) => createStreamerbotIntegration(config.streamerbot, options) },
  camskin: { label: 'skins caméra', enabled: (config) => config.camskin?.enabled, create: (config, options) => createCamskinIntegration({ ...config.camskin, cloudUrl: config.cloud?.url }, options) },
  // Présente seulement dans l'application de bureau, qui fournit le micro (cf. captions.js).
  captions: { label: 'sous-titres', enabled: (config) => Boolean(config.captions?.backend), create: (config, options) => createCaptionsIntegration(config.captions, options) }
};

/**
 * Enregistre une intégration déjà construite ; si le registre la refuse (id déjà pris,
 * registre arrêté), l'arrête aussitôt. Le registre ne démarre (start) que les intégrations
 * acceptées, donc une instance refusée n'a pas ouvert de connexion : l'arrêt libère
 * seulement ce qu'elle aurait préparé à la construction.
 * @returns {boolean} true si l'intégration a été enregistrée.
 */
export function registerOrStop(registry, integration, label) {
  try {
    registry.register(integration);
    return true;
  } catch (err) {
    log.error(`Intégration ${label} non chargée`, err.message);
    Promise.resolve()
      .then(() => integration?.stop?.())
      .catch((stopError) => log.error(`Arrêt de l'intégration ${label} refusée impossible`, stopError?.message));
    return false;
  }
}

export function registerIntegration(registry, id, config, { emitEvent } = {}) {
  const factory = FACTORIES[id];
  if (!factory?.enabled(config)) return;
  let integration;
  try {
    integration = factory.create(config, { emitEvent });
  } catch (err) {
    log.error(`Intégration ${factory.label} non chargée`, err.message);
    return;
  }
  registerOrStop(registry, integration, factory.label);
}
