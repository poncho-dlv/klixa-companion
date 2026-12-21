import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { WebSocketServer } from 'ws';
import { toPublicError, toPublicHealth, userError } from '../src/public-error.js';
import { boundedInt, portOr, positiveOr } from '../src/bounds.js';
import { createConfig } from '../src/config.js';
import { createLocalServer } from '../src/local-server.js';
import { createCloudLink } from '../src/cloud-link.js';
import { createIntegrationRegistry } from '../src/integration-registry.js';

// Erreur système typique : elle porte l'IP et le port d'une machine du LAN.
function systemError() {
  const error = new Error('connect ECONNREFUSED 192.168.1.42:4455');
  error.code = 'ECONNREFUSED';
  return error;
}

test('toPublicError : message utilisateur transmis, erreur interne masquée', () => {
  assert.deepEqual(toPublicError(userError('OBS non connecté', 'OBS_OFFLINE')), { error: 'OBS non connecté', code: 'OBS_OFFLINE' });
  assert.deepEqual(toPublicError(userError('Lampe introuvable')), { error: 'Lampe introuvable' });
  for (const err of [systemError(), new TypeError("Cannot read properties of undefined (reading 'x')"), 'texte', null]) {
    const result = toPublicError(err);
    assert.equal(result.code, 'INTERNAL_ERROR');
    assert.doesNotMatch(result.error, /192\.168|ECONNREFUSED|undefined/);
  }
  assert.equal(toPublicError(userError('x'.repeat(5000))).error.length, 500);
});

test('toPublicHealth : seule une erreur marquée exposée sort de /health', () => {
  const health = toPublicHealth({
    obs: { ok: false, error: 'connect ECONNREFUSED 192.168.1.42:4455', errorExposed: false },
    streamerbot: { ok: false, error: 'Streamer.bot non connecté', errorExposed: true },
    hue: { ok: true, lights: 3 }
  });
  assert.doesNotMatch(health.obs.error, /192\.168/);
  assert.equal(health.obs.errorExposed, undefined);
  assert.deepEqual(health.streamerbot, { ok: false, error: 'Streamer.bot non connecté' });
  assert.deepEqual(health.hue, { ok: true, lights: 3 });
});

function listening(server) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('listen timeout')), 2000);
    const poll = () => {
      if (server.address()) { clearTimeout(timer); resolve(server.address().port); } else setTimeout(poll, 10);
    };
    poll();
  });
}

function post(port, path, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path, headers: { 'content-type': 'application/json' } }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

function get(port, path) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
    }).on('error', reject);
  });
}

test('serveur local : une erreur interne n’est pas renvoyée au client HTTP, un message utilisateur l’est', async () => {
  const registry = createIntegrationRegistry();
  registry.register({
    id: 'demo',
    commands: {
      'demo.internal': async () => { throw systemError(); },
      'demo.user': async () => { throw userError('Source OBS introuvable', 'OBS_REQUEST_FAILED'); }
    },
    healthcheck: async () => { throw systemError(); }
  });
  const server = createLocalServer({ host: '127.0.0.1', port: 0, localToken: '' }, registry);
  server.start();
  const port = await listening(server);
  try {
    const internal = await post(port, '/commands/demo.internal', '{}');
    assert.equal(internal.status, 500);
    assert.equal(internal.body.code, 'INTERNAL_ERROR');
    assert.doesNotMatch(internal.body.error, /192\.168|ECONNREFUSED/);

    const user = await post(port, '/commands/demo.user', '{}');
    assert.deepEqual(user.body, { ok: false, error: 'Source OBS introuvable', code: 'OBS_REQUEST_FAILED' });

    const unknown = await post(port, '/commands/demo.absente', '{}');
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.code, 'UNKNOWN_COMMAND');

    const health = await get(port, '/health');
    assert.equal(health.status, 503);
    assert.doesNotMatch(JSON.stringify(health.body), /192\.168|ECONNREFUSED/);
  } finally {
    await server.stop();
  }
});

test('serveur local : un corps tronqué (client coupé avant la fin) n’est pas dispatché et le serveur reste debout', async () => {
  let dispatched = 0;
  const registry = { healthcheck: async () => ({}), listCommands: () => ['demo.run'], dispatch: async () => { dispatched += 1; return {}; } };
  const server = createLocalServer({ host: '127.0.0.1', port: 0, localToken: '' }, registry);
  server.start();
  const port = await listening(server);
  try {
    await new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1', () => {
        socket.write([
          'POST /commands/demo.run HTTP/1.1',
          'Host: 127.0.0.1',
          'Content-Type: application/json',
          'Content-Length: 100',
          '',
          '{"durationMs":'
        ].join('\r\n'));
        setTimeout(() => socket.destroy(), 50);
      });
      socket.on('close', resolve);
      socket.on('error', reject);
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(dispatched, 0);
    assert.equal((await get(port, '/live')).status, 200);
    // Une requête complète passe toujours après la coupure.
    assert.equal((await post(port, '/commands/demo.run', '{}')).status, 200);
    assert.equal(dispatched, 1);
  } finally {
    await server.stop();
  }
});

test('lien cloud : l’ACK d’une commande en échec ne contient pas l’erreur interne', { timeout: 5000 }, async () => {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((resolve) => wss.once('listening', resolve));
  const acks = new Promise((resolve) => {
    const received = [];
    wss.on('connection', (socket) => {
      socket.send(JSON.stringify({ type: 'connected', features: {} }));
      socket.send(JSON.stringify({ type: 'command', id: 'c1', name: 'demo.internal', payload: {} }));
      socket.send(JSON.stringify({ type: 'command', id: 'c2', name: 'demo.user', payload: {} }));
      socket.on('message', (raw) => {
        const msg = JSON.parse(raw);
        if (msg.type !== 'ack') return;
        received.push(msg);
        if (received.length === 2) resolve(received);
      });
    });
  });
  const registry = {
    listCommands: () => ['demo.internal', 'demo.user'],
    dispatch: async (name) => {
      if (name === 'demo.internal') throw systemError();
      throw userError('Streamer.bot non connecté');
    }
  };
  const link = createCloudLink({
    url: `ws://127.0.0.1:${wss.address().port}`,
    token: 'test',
    tenantId: '',
    heartbeatMs: 60000,
    reconnect: { minDelayMs: 1000, maxDelayMs: 1000 }
  }, registry);
  try {
    link.start();
    const [internal, user] = (await acks).sort((a, b) => a.id.localeCompare(b.id));
    assert.equal(internal.ok, false);
    assert.equal(internal.code, 'INTERNAL_ERROR');
    assert.doesNotMatch(internal.error, /192\.168|ECONNREFUSED/);
    assert.equal(user.error, 'Streamer.bot non connecté');
  } finally {
    await link.stop();
    await new Promise((resolve) => wss.close(resolve));
  }
});

test('bornes : boundedInt, portOr et positiveOr', () => {
  assert.equal(boundedInt('abc', 7, 1, 10), 7);
  assert.equal(boundedInt('0', 7, 1, 10), 1);
  assert.equal(boundedInt('99', 7, 1, 10), 10);
  assert.equal(boundedInt('5', 7, 1, 10), 5);
  assert.equal(portOr(0, 80), 80);
  assert.equal(portOr(70000, 80), 80);
  assert.equal(portOr(8080, 80), 8080);
  assert.equal(positiveOr(0, 5), 5);
  assert.equal(positiveOr(-1, 5), 5);
  assert.equal(positiveOr(Number.NaN, 5), 5);
  assert.equal(positiveOr(20, 5), 20);
});

test('config : délais, durées et ports hors bornes sont ramenés à des valeurs sûres', () => {
  const config = createConfig({
    PORT: '0',
    CLOUD_HEARTBEAT_MS: '0',
    CLOUD_RECONNECT_MIN_MS: '-5',
    CLOUD_RECONNECT_MAX_MS: '10',
    HUE_BRIDGE_PORT: '99999',
    HUE_MAX_LIGHTS: '100000',
    HUE_CONCURRENCY: '0',
    HUE_MAX_COMMANDS_PER_SECOND: '1000',
    SB_PORT: '-1',
    CAMSKIN_PORT: 'abc',
    DEVICES_MAX: '0',
    DEVICES_COMMAND_TIMEOUT_MS: '1'
  });
  assert.equal(config.port, 8786);
  assert.equal(config.cloud.heartbeatMs, 5000);
  assert.deepEqual(config.cloud.reconnect, { minDelayMs: 250, maxDelayMs: 1000 });
  assert.equal(config.hue.bridgePort, 443);
  assert.equal(config.hue.maxLights, 200);
  assert.equal(config.hue.concurrency, 1);
  assert.equal(config.hue.maxCommandsPerSecond, 50);
  assert.equal(config.streamerbot.port, 8080);
  assert.equal(config.camskin.port, 4777);
  assert.equal(config.devices.maxDevices, 1);
  assert.equal(config.devices.commandTimeoutMs, 500);

  // Maximum sous le minimum : le maximum remonte au minimum (backoff jamais inversé).
  const inverted = createConfig({ CLOUD_RECONNECT_MIN_MS: '20000', CLOUD_RECONNECT_MAX_MS: '5000' });
  assert.deepEqual(inverted.cloud.reconnect, { minDelayMs: 20000, maxDelayMs: 20000 });

  // Valeurs par défaut inchangées.
  const defaults = createConfig({});
  assert.equal(defaults.port, 8786);
  assert.deepEqual(defaults.cloud.reconnect, { minDelayMs: 1000, maxDelayMs: 30000 });
  assert.equal(defaults.cloud.heartbeatMs, 30000);
});

test('lien cloud : un délai de reconnexion nul ne fait pas reconnecter en boucle', { timeout: 5000 }, async () => {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((resolve) => wss.once('listening', resolve));
  let connections = 0;
  wss.on('connection', (socket) => { connections += 1; socket.close(1011, 'erreur'); });
  const link = createCloudLink({
    url: `ws://127.0.0.1:${wss.address().port}`,
    token: 'test',
    tenantId: '',
    heartbeatMs: 0,
    reconnect: { minDelayMs: 0, maxDelayMs: -1 }
  }, { listCommands: () => [], dispatch: async () => ({}) });
  try {
    link.start();
    await new Promise((resolve) => setTimeout(resolve, 400));
    // Repli sur 1 s : une seule connexion en 400 ms (des dizaines avec un délai à 0).
    assert.equal(connections, 1);
  } finally {
    await link.stop();
    await new Promise((resolve) => wss.close(resolve));
  }
});
