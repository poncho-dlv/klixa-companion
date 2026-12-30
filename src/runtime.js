import { createLogger } from './logger.js';
import { createIntegrationRegistry } from './integration-registry.js';
import { registerIntegration, registerIntegrations } from './integrations/index.js';
import { createCloudLink } from './cloud-link.js';
import { createLocalServer } from './local-server.js';
import { createDeviceHub } from './device-hub.js';
import { createDeviceTokenStore } from './device-token-store.js';
import { createDevicesIntegration } from './integrations/devices.js';
import { createSerialQueue } from './serial-queue.js';

const log = createLogger('runtime');
const INTEGRATION_STATUS_POLL_MS = 5000;

// Câblage spécial (hors registerIntegrations) : contrairement à hue/obs, cette
// intégration a besoin d'un hub partagé avec le serveur local (upgrade WS /devices/ws),
// pas seulement de `config` — cf. docs/local-device-agent-plan.md (repo Klixa).
function createDevicesIntegrationIfEnabled(config) {
  if (!config.devices?.enabled) return { integration: null, deviceHub: null };

  const tokenStore = createDeviceTokenStore({
    initialJson: config.devices.tokensJson,
    onChange: async (tokensJson) => {
      config.devices.tokensJson = tokensJson;
      if (typeof config.devices.onTokensChange === 'function') await config.devices.onTokensChange(tokensJson);
    }
  });
  const deviceHub = createDeviceHub({
    tokenStore,
    maxDevices: config.devices.maxDevices,
    commandTimeoutMs: config.devices.commandTimeoutMs
  });
  return { integration: createDevicesIntegration(deviceHub, tokenStore), deviceHub };
}

export function startCompanion(config, { onCloudStatus, onIntegrationStatus, onLocalServerError, onEvent } = {}) {
  const registry = createIntegrationRegistry();
  const cloudLink = createCloudLink(config.cloud, registry, { onCloudStatus });
  // `onEvent` : l'hôte (application de bureau) voit passer les events remontés à Klixa, par
  // exemple le début de la diffusion OBS, sans pouvoir les retenir.
  const emitEvent = (event) => {
    cloudLink.sendEvent(event);
    try {
      onEvent?.(event);
    } catch (err) {
      log.error('Erreur onEvent', err?.message || String(err));
    }
  };
  registerIntegrations(registry, config, { emitEvent });
  const { integration: devicesIntegration, deviceHub } = createDevicesIntegrationIfEnabled(config);
  if (devicesIntegration) {
    try {
      registry.register(devicesIntegration);
    } catch (err) {
      log.error('Intégration devices non chargée', err.message);
    }
  }
  const localServer = createLocalServer(config, registry, { deviceHub, onError: onLocalServerError });
  cloudLink.start();
  localServer.start();
  log.info('Compagnon Klixa demarre', { commands: registry.listCommands() });

  // Statut connecte/deconnecte par integration pour l'UI desktop (OBS, Streamer.bot,
  // fumee, Hue) : reutilise le healthcheck deja expose sur /health, en polling plutot
  // qu'en push, car OBS/Streamer.bot n'exposent pas d'event de connexion et
  // fumee/Hue n'ont pas de connexion persistante (juste des requetes HTTP).
  let healthTimer;
  if (onIntegrationStatus) {
    const pollHealth = async () => {
      try {
        onIntegrationStatus(await registry.healthcheck());
      } catch (err) {
        log.error('Echec healthcheck integrations', err.message);
      }
    };
    pollHealth();
    healthTimer = setInterval(pollHealth, INTEGRATION_STATUS_POLL_MS);
    healthTimer.unref?.();
  }

  let stopping;
  // Deux reconfigurations entrelacées d'une même intégration (désinscription, attente
  // de l'arrêt, construction) en laisseraient une orpheline : elles passent une à une.
  const reconfigureQueue = createSerialQueue();
  return {
    commands: registry.listCommands(),
    // Dispatch direct d'une commande enregistrée (ex. `hue.discover`), pour les
    // actions déclenchées depuis l'IHM desktop (cf. desktop/main.js IPC `hue:*`)
    // sans passer par le serveur HTTP local ni recréer l'intégration.
    dispatch(name, payload) {
      return registry.dispatch(name, payload);
    },
    reconfigureIntegration(id, nextConfig) {
      return reconfigureQueue.run(async () => {
        if (stopping) throw new Error('Runtime arrêté : reconfiguration impossible');
        await registry.unregister(id);
        registerIntegration(registry, id, nextConfig, { emitEvent });
        if (onIntegrationStatus) onIntegrationStatus(await registry.healthcheck());
      });
    },
    stop() {
      if (healthTimer) clearInterval(healthTimer);
      stopping ||= Promise.allSettled([cloudLink.stop(), localServer.stop(), registry.stop()]);
      return stopping;
    }
  };
}
