// Cycle de connexion du pont Streamer.bot contre un faux serveur WebSocket Streamer.bot (JSON) :
// handshake Hello, abonnement aux events, relais des events, DoAction, coupure et reconnexion.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer } from 'ws';
import { createStreamerbotIntegration as createIntegration } from '../src/integrations/streamerbot.js';

// Hors registre, rien n'appelle start() : ces tests portent sur une intégration démarrée.
function createStreamerbotIntegration(...args) {
  const sb = createIntegration(...args);
  sb.start();
  return sb;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 4000) {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > timeoutMs) throw new Error('condition non atteinte');
    await sleep(20);
  }
}

async function createFakeStreamerbot({ silentConnections = 0 } = {}) {
  const wss = new WebSocketServer({ port: 0 });
  await new Promise((resolve) => wss.on('listening', resolve));
  const requests = [];
  const sockets = new Set();
  let connections = 0;
  wss.on('connection', (ws) => {
    connections += 1;
    const silent = connections <= silentConnections;
    sockets.add(ws);
    ws.on('close', () => sockets.delete(ws));
    ws.on('message', (raw) => {
      if (silent) return;
      const msg = JSON.parse(raw);
      requests.push(msg);
      ws.send(JSON.stringify({
        id: msg.id,
        status: 'ok',
        info: { version: '0.2.5', name: 'faux-sb' },
        events: { Pulsoid: ['HeartRatePulse'] }
      }));
    });
    // Streamer.bot envoie son Hello dès l'ouverture (pas d'authentification ici). Les
    // `silentConnections` premières connexions restent muettes (SB encore en chargement).
    if (silent) return;
    ws.send(JSON.stringify({ request: 'Hello', info: { version: '0.2.5', name: 'faux-sb' } }));
  });
  return {
    port: wss.address().port,
    requests,
    connections: () => connections,
    emit(payload) { for (const ws of sockets) ws.send(JSON.stringify(payload)); },
    dropAll() { for (const ws of sockets) ws.terminate(); },
    async close() {
      for (const ws of sockets) ws.terminate();
      await new Promise((resolve) => wss.close(resolve));
    }
  };
}

const healthy = (sb) => sb.healthcheck().then(() => true, () => false);

test('Streamer.bot : connexion, abonnement Pulsoid et relais des events au cloud', async () => {
  const fake = await createFakeStreamerbot();
  const events = [];
  const sb = createStreamerbotIntegration(
    { host: '127.0.0.1', port: fake.port, endpoint: '/', scheme: 'ws' },
    { emitEvent: (event) => events.push(event) }
  );
  try {
    await waitFor(() => healthy(sb));
    await waitFor(() => fake.requests.some((r) => r.request === 'Subscribe'));
    const subscribe = fake.requests.find((r) => r.request === 'Subscribe');
    assert.deepEqual(subscribe.events, { Pulsoid: ['HeartRatePulse'] });

    fake.emit({ event: { source: 'Pulsoid', type: 'HeartRatePulse' }, data: { heartRate: 92 } });
    fake.emit({ event: { source: 'Twitch', type: 'ChatMessage' }, data: { message: 'non relayé' } });
    await waitFor(() => events.length >= 1);
    await sleep(50);
    assert.deepEqual(events, [{ event: { source: 'Pulsoid', type: 'HeartRatePulse' }, data: { heartRate: 92 } }]);
  } finally {
    sb.stop();
    await fake.close();
  }
});

test('Streamer.bot : streamerbot.action envoie DoAction avec des arguments sérialisés', async () => {
  const fake = await createFakeStreamerbot();
  const sb = createStreamerbotIntegration({ host: '127.0.0.1', port: fake.port, endpoint: '/', scheme: 'ws' });
  try {
    await assert.rejects(sb.commands['streamerbot.action']({}), /actionId manquant/);
    await waitFor(() => healthy(sb));
    const result = await sb.commands['streamerbot.action']({
      actionId: 'abc-123',
      args: { user: 'viewer', meta: { level: 2 }, count: 3 }
    });
    const doAction = fake.requests.find((r) => r.request === 'DoAction');
    assert.deepEqual(doAction.action, { id: 'abc-123' });
    assert.deepEqual(doAction.args, { user: 'viewer', meta: '{"level":2}', count: 3 });
    // `requestId` porte la réponse complète de la lib (id de requête + statut), cf. protocol/messages.md.
    assert.equal(result.requestId.id, doAction.id);
    assert.equal(result.requestId.status, 'ok');
  } finally {
    sb.stop();
    await fake.close();
  }
});

test('Streamer.bot : coupure du serveur → non connecté, puis reconnexion automatique', async () => {
  const fake = await createFakeStreamerbot();
  const sb = createStreamerbotIntegration({ host: '127.0.0.1', port: fake.port, endpoint: '/', scheme: 'ws' });
  try {
    await waitFor(() => healthy(sb));
    fake.dropAll();
    await waitFor(async () => !(await healthy(sb)));
    await assert.rejects(sb.commands['streamerbot.action']({ actionId: 'x' }), /Streamer.bot non connecté/);
    // La lib retente après 1 s (1 s × nombre d'essais).
    await waitFor(() => healthy(sb), 5000);
    assert.equal(fake.connections(), 2);
  } finally {
    sb.stop();
    await fake.close();
  }
});

test('Streamer.bot : stop() ferme la connexion sans reconnexion', async () => {
  const fake = await createFakeStreamerbot();
  const sb = createStreamerbotIntegration({ host: '127.0.0.1', port: fake.port, endpoint: '/', scheme: 'ws' });
  try {
    await waitFor(() => healthy(sb));
    sb.stop();
    await sleep(1500);
    assert.equal(fake.connections(), 1);
  } finally {
    await fake.close();
  }
});

test('Streamer.bot : après un handshake raté (Hello absent), le pont se reconnecte au lieu de rester mort', async () => {
  const fake = await createFakeStreamerbot({ silentConnections: 1 });
  const sb = createStreamerbotIntegration(
    { host: '127.0.0.1', port: fake.port, endpoint: '/', scheme: 'ws', recoveryDelayMs: 300 },
    { emitEvent: () => {} }
  );
  try {
    // La bibliothèque abandonne le handshake au bout de 5 s puis coupe sa propre reconnexion.
    await waitFor(() => healthy(sb), 12000);
    assert.ok(fake.connections() >= 2, `${fake.connections()} connexions`);
  } finally {
    sb.stop();
    await fake.close();
  }
});

test('Streamer.bot : avec une liste locale d’actions autorisées, une autre action est refusée sans être envoyée', async () => {
  const fake = await createFakeStreamerbot();
  const sb = createStreamerbotIntegration(
    { host: '127.0.0.1', port: fake.port, endpoint: '/', scheme: 'ws', allowedActions: ['action-ok'] },
    { emitEvent: () => {} }
  );
  try {
    await waitFor(() => healthy(sb));
    await assert.rejects(sb.commands['streamerbot.action']({ actionId: 'action-pirate' }), /non autorisée|not allowed/);
    await sb.commands['streamerbot.action']({ actionId: 'action-ok' });
    const actions = fake.requests.filter((r) => r.request === 'DoAction').map((r) => r.action?.id);
    assert.deepEqual(actions, ['action-ok']);
  } finally {
    sb.stop();
    await fake.close();
  }
});
