import { StreamerbotClient } from '@streamerbot/client';
import { createLogger } from '../logger.js';
import { t } from '../i18n/core.js';
import { userError } from '../public-error.js';
import { requiredString } from '../payload.js';

const log = createLogger('streamerbot');

// Events SB encore servis par le pont. Les compteurs sont geres nativement cote Klixa.
export const DEFAULT_EVENTS = [
  'Pulsoid.HeartRatePulse'
];

// Args d'action SB : les valeurs objet sont serialisees en JSON (comportement repris du
// client SB cloud ; Streamer.bot attend des arguments scalaires/strings).
function serializeArgs(args = {}) {
  const out = {};
  for (const [key, value] of Object.entries(args)) {
    out[key] = value !== null && typeof value === 'object' ? JSON.stringify(value) : value;
  }
  return out;
}

/**
 * Pont Streamer.bot : le compagnon (sur le LAN, la ou tourne SB) heberge la connexion
 * et fait transiter dans les deux sens ; le cloud ne parle plus jamais a SB directement.
 *  - Events SB -> cloud : Pulsoid.HeartRatePulse pour le mode BPM local.
 *  - Commande `streamerbot.action` (cloud -> SB) : execute une action SB par id
 *    (raccourcis moderation, actions declenchees par overlay).
 */
export function createStreamerbotIntegration(sbConfig = {}, { emitEvent } = {}) {
  let client = null;
  let connected = false;
  let stopped = false;
  let loggedOffline = false;

  // Supervision : après un handshake raté (Hello absent sous 5 s, requête d'ouverture en
  // échec, authentification refusée), @streamerbot/client appelle lui-même disconnect(),
  // qui coupe sa reconnexion automatique pour de bon. Sans connexion au bout du délai, le
  // client est donc recréé, avec un délai qui double jusqu'à 60 s (remis à zéro à la
  // connexion). Une coupure ordinaire reste gérée par la reconnexion de la bibliothèque.
  const baseRecoveryMs = Math.max(100, Number(sbConfig.recoveryDelayMs) || 10000);
  let recoveryMs = baseRecoveryMs;
  let recoveryTimer = null;
  let loggedRecovery = false;

  function scheduleRecovery() {
    if (stopped || recoveryTimer) return;
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null;
      if (stopped || connected) return;
      recoveryMs = Math.min(60000, recoveryMs * 2);
      // Une seule ligne par panne (Streamer.bot absent du PC = cas courant, pas de log chaque minute).
      if (!loggedRecovery) log.info('Streamer.bot toujours injoignable : nouvelles connexions jusqu\'à son retour');
      loggedRecovery = true;
      const previous = client;
      previous?.disconnect?.().catch(() => {});
      connect();
      scheduleRecovery();
    }, recoveryMs);
    recoveryTimer.unref?.();
  }

  function noteOffline(msg, detail) {
    if (stopped || loggedOffline) return;
    loggedOffline = true;
    log.warn(msg, detail);
  }

  const allowedActions = new Set((Array.isArray(sbConfig.allowedActions) ? sbConfig.allowedActions : [])
    .map((id) => String(id).trim()).filter(Boolean));

  const events = Array.isArray(sbConfig.events) && sbConfig.events.length
    ? sbConfig.events
    : DEFAULT_EVENTS;

  function forward(eventName, payload) {
    const [source = '', type = ''] = String(eventName).split('.');
    const event = {
      source: payload?.event?.source || source,
      type: payload?.event?.type || type
    };
    emitEvent?.({ event, data: payload?.data ?? payload });
  }

  function connect() {
    if (stopped) return;

    client = new StreamerbotClient({
      host: sbConfig.host,
      port: sbConfig.port,
      endpoint: sbConfig.endpoint,
      password: sbConfig.password || undefined,
      scheme: sbConfig.scheme,
      immediate: false,
      autoReconnect: true,
      retries: -1,
      logLevel: 'none',
      onConnect: () => {
        if (client !== current) return; // client remplacé par la supervision
        connected = true;
        loggedOffline = false;
        recoveryMs = baseRecoveryMs;
        loggedRecovery = false;
        log.info('Connecte a Streamer.bot');
      },
      onDisconnect: () => {
        if (client !== current) return;
        connected = false;
        noteOffline('Connexion Streamer.bot perdue (reconnexion en cours)');
        scheduleRecovery();
      },
      onError: (err) => {
        if (client !== current) return;
        const message = err?.message || String(err);
        // Mot de passe absent ou refusé : erreur de réglage, qu'une reconnexion ne corrige pas.
        if (/authentication/i.test(message)) noteOffline('Streamer.bot refuse l\'authentification : vérifier le mot de passe', message);
        else noteOffline('Connexion Streamer.bot indisponible (reconnexion en cours)', message);
        scheduleRecovery();
      }
    });
    const current = client;

    for (const name of events) {
      client.on(name, (payload) => forward(name, payload));
    }

    client.connect().catch((err) => {
      noteOffline('Connexion initiale Streamer.bot echouee (reconnexion en cours)', err?.message || String(err));
      scheduleRecovery();
    });
  }


  async function action(payload = {}) {
    const actionId = requiredString(payload, ['actionId', 'id'], t('errors.streamerbotMissingActionId'));
    // Liste locale d'actions autorisées : Klixa (ou un modérateur, via un raccourci à
    // l'actionId libre) ne lance alors que celles-là, même si le serveur l'accepte.
    if (allowedActions.size > 0 && !allowedActions.has(actionId)) {
      throw userError(t('errors.streamerbotActionNotAllowed', { id: actionId }));
    }
    if (!connected || !client) throw userError(t('errors.streamerbotNotConnected'));

    const args = serializeArgs(payload.args && typeof payload.args === 'object' ? payload.args : {});
    const requestId = await client.doAction({ id: actionId }, args);
    return { requestId };
  }

  return {
    id: 'streamerbot',
    commands: { 'streamerbot.action': action },
    healthcheck: async () => {
      if (!connected) throw userError(t('errors.streamerbotNotConnected'));
      return { connected };
    },
    // Appelé par le registre une fois l'intégration acceptée (jamais à la construction).
    start() {
      if (!client) connect();
    },
    stop() {
      stopped = true;
      if (recoveryTimer) clearTimeout(recoveryTimer);
      recoveryTimer = null;
      client?.disconnect?.().catch(() => {});
    }
  };
}
