import { createLogger } from './logger.js';
import { t } from './i18n/core.js';
import { userError } from './public-error.js';
import { normalizePayload } from './payload.js';

const log = createLogger('registry');

/**
 * Registre des intégrations locales. Chaque intégration expose :
 *   { id, commands: { 'nom.commande': async (payload) => result },
 *     commandScopes?: { 'nom.commande': 'all' | 'local' }, healthcheck?: async () => ({...}),
 *     start?: () => void | Promise, stop?: () => void | Promise }
 * Le registre agrège toutes les commandes dans une map unique pour le dispatch.
 * `start()` (connexion à OBS, écoute d'un port...) n'est appelé qu'une fois l'intégration
 * acceptée : une intégration refusée n'ouvre jamais de connexion.
 */
export function createIntegrationRegistry({ healthcheckTimeoutMs = 5000 } = {}) {
  const integrations = new Map(); // id -> integration
  const commands = new Map(); // name -> { integrationId, handler }
  // Registre arrêté (runtime remplacé) : une intégration enregistrée après coup ne serait
  // jamais arrêtée, elle garderait sa connexion à OBS / Streamer.bot.
  let stopped = false;

  function validateSource(source) {
    if (!['local', 'cloud'].includes(source)) throw new Error(`Source de commande invalide : ${source}`);
  }

  function register(integration) {
    if (!integration?.id) throw new Error('Intégration sans id');
    if (stopped) throw new Error(`Registre arrêté, intégration refusée : ${integration.id}`);
    if (integrations.has(integration.id)) {
      throw new Error(`Intégration déjà enregistrée : ${integration.id}`);
    }
    // Tout est vérifié avant d'écrire : un refus ne laisse rien d'enregistré à moitié.
    const entries = Object.entries(integration.commands || {}).map(([name, handler]) => {
      if (commands.has(name)) throw new Error(`Commande en double : ${name}`);
      const scope = integration.commandScopes?.[name] ?? 'all';
      if (!['all', 'local'].includes(scope)) {
        throw new Error(`Portée invalide pour la commande ${name} : ${scope}`);
      }
      return [name, { integrationId: integration.id, handler, scope }];
    });
    integrations.set(integration.id, integration);
    for (const [name, entry] of entries) commands.set(name, entry);
    log.info(`Intégration enregistrée : ${integration.id}`, Object.keys(integration.commands || {}));
    startIntegration(integration);
  }

  // Un échec de démarrage (port pris, OBS absent) ne fait pas refuser l'intégration : elle
  // reste enregistrée, son healthcheck le signale et elle se reconnecte d'elle-même.
  function startIntegration(integration) {
    if (typeof integration.start !== 'function') return;
    try {
      Promise.resolve(integration.start()).catch((err) => {
        log.error(`Démarrage de l'intégration ${integration.id} en échec`, err?.message || String(err));
      });
    } catch (err) {
      log.error(`Démarrage de l'intégration ${integration.id} en échec`, err?.message || String(err));
    }
  }

  async function unregister(id) {
    const integration = integrations.get(id);
    if (!integration) return;
    integrations.delete(id);
    for (const [name, entry] of commands) {
      if (entry.integrationId === id) commands.delete(name);
    }
    if (typeof integration.stop === 'function') await integration.stop();
  }

  async function dispatch(name, payload, { source = 'local' } = {}) {
    validateSource(source);
    const entry = commands.get(name);
    if (!entry) {
      const error = userError(t('errors.unknownCommand', { name }));
      error.code = 'UNKNOWN_COMMAND';
      throw error;
    }
    if (source === 'cloud' && entry.scope === 'local') {
      const error = userError(t('errors.commandNotAllowed', { name }));
      error.code = 'COMMAND_NOT_ALLOWED';
      throw error;
    }
    return entry.handler(normalizePayload(payload));
  }

  function listCommands({ source = 'local' } = {}) {
    validateSource(source);
    return [...commands]
      .filter(([, entry]) => source !== 'cloud' || entry.scope !== 'local')
      .map(([name]) => name);
  }

  async function healthcheck() {
    const checks = [...integrations].map(async ([id, integration]) => {
      if (typeof integration.healthcheck !== 'function') {
        return [id, { ok: true }];
      }
      let timer;
      try {
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => reject(userError(t('errors.healthcheckTimeout', { timeoutMs: healthcheckTimeoutMs }))), healthcheckTimeoutMs);
        });
        const details = await Promise.race([integration.healthcheck(), timeout]);
        return [id, { ok: true, ...details }];
      } catch (err) {
        // `errorExposed` : message écrit pour l'utilisateur, que /health peut renvoyer tel quel.
        return [id, { ok: false, error: err?.message || String(err), errorExposed: err?.expose === true }];
      } finally {
        clearTimeout(timer);
      }
    });
    return Object.fromEntries(await Promise.all(checks));
  }

  async function stop() {
    stopped = true;
    const stops = [];
    for (const integration of integrations.values()) {
      if (typeof integration.stop === 'function') {
        stops.push(Promise.resolve().then(() => integration.stop()));
      }
    }
    const results = await Promise.allSettled(stops);
    for (const result of results) {
      if (result.status === 'rejected') log.error('Erreur à l’arrêt d’une intégration', result.reason?.message);
    }
  }

  return { register, unregister, dispatch, listCommands, healthcheck, stop };
}
