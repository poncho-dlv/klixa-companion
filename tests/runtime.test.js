// Processus complet : startCompanion() avec un faux serveur Klixa (WebSocket cloud) et un
// faux appareil LAN branché sur /devices/ws. Couvre une commande en cours pendant une
// coupure du cloud, son rejeu après reconnexion (une seule exécution physique), puis
// l'arrêt du runtime avec une commande encore en suspens.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { createConfig } from '../src/config.js';
import { startCompanion } from '../src/runtime.js';
import { createDeviceTokenStore } from '../src/device-token-store.js';
import { DEVICES_WS_PATH } from '../src/device-hub.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 3000) {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > timeoutMs) throw new Error('condition non atteinte');
    await sleep(10);
  }
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// Faux serveur Klixa : garde chaque connexion du compagnon et les messages reçus.
async function createFakeCloud() {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((resolve) => wss.once('listening', resolve));
  const connections = [];
  wss.on('connection', (socket) => {
    const connection = { socket, messages: [] };
    connections.push(connection);
    socket.on('message', (raw) => connection.messages.push(JSON.parse(raw)));
    socket.send(JSON.stringify({ type: 'connected', features: {} }));
  });
  return {
    url: `ws://127.0.0.1:${wss.address().port}`,
    connections,
    close: () => new Promise((resolve) => {
      for (const { socket } of connections) socket.terminate();
      wss.close(resolve);
    })
  };
}

// Faux appareil : s'annonce, note chaque commande reçue et ne répond que sur demande.
async function connectDevice(port, token) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${DEVICES_WS_PATH}`, { headers: { authorization: `Bearer ${token}` } });
  const commands = [];
  let registered = false;
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw);
    if (msg.type === 'registered') registered = msg.ok;
    if (msg.type === 'command') commands.push(msg);
  });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.send(JSON.stringify({
    type: 'hello',
    protocolVersion: 1,
    deviceId: 'smoke-machine',
    name: 'Machine à fumée',
    elements: [{ id: 'relay', type: 'switch', name: 'Relais', actions: ['trigger'] }]
  }));
  await waitFor(() => registered);
  return {
    ws,
    commands,
    ack: (id, result) => ws.send(JSON.stringify({ type: 'ack', id, ok: true, result }))
  };
}

const trigger = (id) => ({
  type: 'command',
  id,
  name: 'devices.trigger',
  payload: { deviceId: 'smoke-machine', elementId: 'relay', action: 'trigger', payload: { durationMs: 300 } }
});

test('runtime complet : commande en cours pendant une coupure cloud, rejouée sans double exécution, puis arrêt propre', { timeout: 15000 }, async () => {
  const cloud = await createFakeCloud();
  let tokensJson = '';
  const store = createDeviceTokenStore({ onChange: (json) => { tokensJson = json; } });
  const { token } = await store.generate('smoke-machine', 'Machine à fumée');

  const config = createConfig({
    CLOUD_WS_URL: cloud.url,
    COMPANION_TOKEN: 'token-test',
    COMPANION_HOST: '127.0.0.1',
    HUE_ENABLED: 'false',
    OBS_ENABLED: 'false',
    SB_ENABLED: 'false',
    CAMSKIN_ENABLED: 'false',
    DEVICES_ENABLED: 'true',
    DEVICES_TOKENS_JSON: tokensJson,
    DEVICES_COMMAND_TIMEOUT_MS: '10000'
  });
  config.port = await freePort();
  // Reconnexion rapide pour le test (la config bornée impose au moins 250 ms).
  config.cloud.reconnect = { minDelayMs: 50, maxDelayMs: 50 };

  const runtime = startCompanion(config);
  let device;
  try {
    await waitFor(() => cloud.connections.length === 1);
    device = await connectDevice(config.port, token);

    // 1. Le cloud envoie une commande ; l'appareil la reçoit et tarde à répondre.
    cloud.connections[0].socket.send(JSON.stringify(trigger('cmd-1')));
    await waitFor(() => device.commands.length === 1);

    // 2. Coupure réseau du cloud pendant la commande : le compagnon se reconnecte.
    cloud.connections[0].socket.terminate();
    await waitFor(() => cloud.connections.length === 2);

    // 3. Le serveur rejoue la commande sans réponse sur la nouvelle liaison : elle n'est
    // pas réexécutée sur l'appareil.
    cloud.connections[1].socket.send(JSON.stringify(trigger('cmd-1')));
    await sleep(100);
    assert.equal(device.commands.length, 1, 'une seule exécution physique');

    // 4. L'appareil répond : l'ACK arrive sur la liaison en cours.
    device.ack(device.commands[0].id, { triggered: true });
    await waitFor(() => cloud.connections[1].messages.some((msg) => msg.type === 'ack' && msg.id === 'cmd-1'));
    const acks = cloud.connections[1].messages.filter((msg) => msg.type === 'ack' && msg.id === 'cmd-1');
    for (const ack of acks) assert.deepEqual(ack, { type: 'ack', id: 'cmd-1', ok: true, result: { triggered: true } });

    // 5. Une nouvelle commande reste sans réponse de l'appareil, puis le runtime est arrêté.
    cloud.connections[1].socket.send(JSON.stringify(trigger('cmd-2')));
    await waitFor(() => device.commands.length === 2);
    const deviceClosed = new Promise((resolve) => device.ws.once('close', resolve));
    const started = Date.now();
    await runtime.stop();
    assert.ok(Date.now() - started < 5000, 'arrêt sous le délai maximal');
    await deviceClosed;
    await waitFor(() => cloud.connections[1].socket.readyState === WebSocket.CLOSED);

    // Plus de reconnexion après l'arrêt, et le port local est libéré.
    await sleep(200);
    assert.equal(cloud.connections.length, 2);
    const probe = net.createServer();
    await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(config.port, '127.0.0.1', resolve); });
    await new Promise((resolve) => probe.close(resolve));
  } finally {
    device?.ws.terminate();
    await runtime.stop();
    await cloud.close();
  }
});
