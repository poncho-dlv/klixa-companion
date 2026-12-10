import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { WebSocketServer } from 'ws';
import { createCloudLink, createCommandDeduplicator, createWebSocketHeartbeat } from '../src/cloud-link.js';

test('le déduplicateur exécute une commande simultanée une seule fois', async () => {
  const deduplicator = createCommandDeduplicator();
  let calls = 0;
  let release;
  const blocked = new Promise((resolve) => { release = resolve; });
  const task = async () => {
    calls++;
    await blocked;
    return { ok: true };
  };

  const first = deduplicator.execute('cmd-1', task);
  const duplicate = deduplicator.execute('cmd-1', task);
  release();

  assert.strictEqual(first, duplicate);
  assert.deepEqual(await first, { ok: true });
  assert.equal(calls, 1);
});

test('le déduplicateur réexécute une commande après expiration', async () => {
  let time = 1000;
  const deduplicator = createCommandDeduplicator({ ttlMs: 100, now: () => time });
  let calls = 0;
  const task = async () => ++calls;

  assert.equal(await deduplicator.execute('cmd-1', task), 1);
  time += 101;
  assert.equal(await deduplicator.execute('cmd-1', task), 2);
});

test('le déduplicateur borne le nombre de commandes mémorisées', async () => {
  const deduplicator = createCommandDeduplicator({ maxEntries: 2 });
  let calls = 0;
  const task = async () => ++calls;

  await deduplicator.execute('cmd-1', task);
  await deduplicator.execute('cmd-2', task);
  await deduplicator.execute('cmd-3', task);
  assert.equal(await deduplicator.execute('cmd-1', task), 4);
});

test('le heartbeat envoie un ping et accepte un pong', () => {
  const socket = new EventEmitter();
  let ticks;
  let pings = 0;
  let timedOut = false;
  socket.ping = () => { pings++; };
  const stop = createWebSocketHeartbeat(socket, {
    setIntervalFn: (callback) => { ticks = callback; return { unref() {} }; },
    clearIntervalFn: () => {},
    onTimeout: () => { timedOut = true; }
  });

  ticks();
  socket.emit('pong');
  ticks();
  assert.equal(pings, 2);
  assert.equal(timedOut, false);
  stop();
  assert.equal(socket.listenerCount('pong'), 0);
});

test('le heartbeat expire après un ping sans pong', () => {
  const socket = new EventEmitter();
  let ticks;
  let timedOut = false;
  socket.ping = () => {};
  createWebSocketHeartbeat(socket, {
    setIntervalFn: (callback) => { ticks = callback; return { unref() {} }; },
    clearIntervalFn: () => {},
    onTimeout: () => { timedOut = true; }
  });

  ticks();
  ticks();
  assert.equal(timedOut, true);
});

test('un message JSON non objet du cloud (null, nombre, tableau) est ignoré sans exception', { timeout: 5000 }, async () => {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((resolve) => wss.once('listening', resolve));
  wss.on('connection', (socket) => {
    for (const raw of ['null', '42', '[]']) socket.send(raw);
    socket.send(JSON.stringify({ type: 'connected', features: { smoke: true } }));
  });
  const registry = { listCommands: () => [], dispatch: async () => ({}) };
  let link;
  try {
    const status = await new Promise((resolve) => {
      link = createCloudLink({
        url: `ws://127.0.0.1:${wss.address().port}`,
        token: 'test',
        tenantId: '',
        heartbeatMs: 60000,
        reconnect: { minDelayMs: 1000, maxDelayMs: 1000 }
      }, registry, { onCloudStatus: (next) => { if (next.connected) resolve(next); } });
      link.start();
    });
    assert.deepEqual(status, { connected: true, features: { smoke: true } });
  } finally {
    await link?.stop();
    await new Promise((resolve) => wss.close(resolve));
  }
});

async function countConnections({ onConnection, reconnect, durationMs }) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((resolve) => wss.once('listening', resolve));
  let connections = 0;
  wss.on('connection', (socket) => { connections++; onConnection(socket); });
  const statuses = [];
  const link = createCloudLink({
    url: `ws://127.0.0.1:${wss.address().port}`,
    token: 'test',
    tenantId: '',
    heartbeatMs: 60000,
    reconnect
  }, { listCommands: () => [], dispatch: async () => ({}) }, { onCloudStatus: (next) => statuses.push(next) });
  try {
    link.start();
    await new Promise((resolve) => setTimeout(resolve, durationMs));
    return { connections, statuses };
  } finally {
    await link.stop();
    await new Promise((resolve) => wss.close(resolve));
  }
}

test('token refusé (4401 après le handshake) : statut authError immédiat et plus de reconnexion en rafale', { timeout: 5000 }, async () => {
  const { connections, statuses } = await countConnections({
    onConnection: (socket) => socket.close(4401, 'Token compagnon invalide ou manquant'),
    reconnect: { minDelayMs: 20, maxDelayMs: 40, authRetryMs: 60000 },
    durationMs: 400
  });
  assert.equal(connections, 1);
  assert.deepEqual(statuses, [{ connected: false, features: {}, authError: true }]);
});

test('une liaison ouverte puis fermée sans `connected` du cloud ne remet pas le backoff à zéro', { timeout: 5000 }, async () => {
  const { connections } = await countConnections({
    onConnection: (socket) => socket.close(1011, 'erreur'),
    reconnect: { minDelayMs: 50, maxDelayMs: 10000 },
    durationMs: 500
  });
  // Délais 50, 100, 200, 400 ms : au plus 4 connexions en 500 ms (12 environ si chaque
  // `open` remettait le compteur à zéro).
  assert.ok(connections <= 4, `${connections} connexions`);
});

test('un lien arrêté ne publie plus « déconnecté » après coup (redémarrage du runtime)', { timeout: 5000 }, async () => {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((resolve) => wss.once('listening', resolve));
  wss.on('connection', (socket) => socket.send(JSON.stringify({ type: 'connected', features: {} })));
  const statuses = [];
  const link = createCloudLink({
    url: `ws://127.0.0.1:${wss.address().port}`,
    token: 'test',
    tenantId: '',
    heartbeatMs: 60000,
    reconnect: { minDelayMs: 50, maxDelayMs: 50 }
  }, { listCommands: () => [], dispatch: async () => ({}) }, { onCloudStatus: (next) => statuses.push(next) });
  try {
    link.start();
    while (!statuses.some((status) => status.connected)) await new Promise((resolve) => setTimeout(resolve, 10));
    await link.stop();
    // Au-delà du délai anti-clignotement (minDelayMs) : l'ancien code publiait ici
    // `{ connected: false }`, qui écrasait le « connecté » du lien suivant.
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(statuses, [{ connected: true, features: {} }]);
  } finally {
    await link.stop();
    await new Promise((resolve) => wss.close(resolve));
  }
});
