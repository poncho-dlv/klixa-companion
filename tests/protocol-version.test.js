// Contrat du protocole compagnon ↔ cloud : les fixtures de protocol/fixtures/ sont copiées
// dans le dépôt Klixa (tests/fixtures/companion-protocol/) et testées des deux côtés. Toute
// modification d'un message se fait dans les deux dépôts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WebSocketServer } from 'ws';
import { createCloudLink } from '../src/cloud-link.js';
import {
  APP_VERSION,
  COMPANION_PROTOCOL_VERSION,
  OUTDATED_CLOSE_CODE,
  isServerTooOld,
  protocolHeaders,
} from '../src/protocol-version.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../protocol/fixtures/v1/${name}.json`, import.meta.url), 'utf8'));

async function runLink({ onConnection, reconnect = { minDelayMs: 20, maxDelayMs: 40, versionRetryMs: 60000 }, durationMs = 300 }) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((resolve) => wss.once('listening', resolve));
  const handshakes = [];
  const received = [];
  wss.on('connection', (socket, req) => {
    handshakes.push(req.headers);
    socket.on('message', (data) => received.push(JSON.parse(data.toString())));
    onConnection(socket);
  });
  const statuses = [];
  const link = createCloudLink({
    url: `ws://127.0.0.1:${wss.address().port}`,
    token: 'test',
    tenantId: '',
    heartbeatMs: 60000,
    reconnect,
  }, { listCommands: () => ['obs.get-scenes'], dispatch: async () => ({ scenes: [] }) }, { onCloudStatus: (next) => statuses.push(next) });
  try {
    link.start();
    await new Promise((resolve) => setTimeout(resolve, durationMs));
    return { handshakes, received, statuses };
  } finally {
    await link.stop();
    await new Promise((resolve) => wss.close(resolve));
  }
}

test('la version d\'application vient de package.json', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(APP_VERSION, pkg.version);
});

test('serveur sans fenêtre annoncée (d\'avant le versionnement) = protocole 1, compatible', () => {
  assert.equal(isServerTooOld(undefined), false);
  assert.equal(isServerTooOld({ min: 1, max: COMPANION_PROTOCOL_VERSION }), false);
  assert.equal(isServerTooOld({ min: 0, max: 0 }), true);
});

test('handshake, hello et ack ont la forme des fixtures', { timeout: 5000 }, async () => {
  const { handshakes, received, statuses } = await runLink({
    onConnection: (socket) => {
      socket.send(JSON.stringify(fixture('connected')));
      socket.send(JSON.stringify(fixture('command')));
    },
  });
  const expectedHeaders = fixture('handshake-headers');
  for (const name of Object.keys(expectedHeaders)) assert.ok(name in handshakes[0], `en-tête ${name} absent`);
  assert.equal(handshakes[0]['x-klixa-companion-protocol'], String(COMPANION_PROTOCOL_VERSION));
  assert.deepEqual(protocolHeaders('1.2.3')['x-klixa-companion-version'], '1.2.3');

  const hello = received.find((message) => message.type === 'hello');
  assert.deepEqual(Object.keys(hello).sort(), Object.keys(fixture('hello')).sort());
  assert.equal(hello.protocolVersion, COMPANION_PROTOCOL_VERSION);

  const ack = received.find((message) => message.type === 'ack');
  assert.deepEqual(Object.keys(ack).sort(), Object.keys(fixture('ack-ok')).sort());
  assert.equal(ack.id, fixture('command').id);
  assert.deepEqual(statuses.at(-1), { connected: true, features: fixture('connected').features });
});

test('fermeture 4426 : compagnonOutdated signalé, pas de reconnexion en rafale', { timeout: 5000 }, async () => {
  const { handshakes, statuses } = await runLink({
    onConnection: (socket) => socket.close(OUTDATED_CLOSE_CODE, 'Compagnon trop ancien'),
  });
  assert.equal(handshakes.length, 1);
  assert.deepEqual(statuses, [{ connected: false, features: {}, companionOutdated: true }]);
});

test('serveur trop ancien : liaison fermée par le compagnon, serverOutdated signalé', { timeout: 5000 }, async () => {
  const { handshakes, statuses } = await runLink({
    onConnection: (socket) => socket.send(JSON.stringify({ ...fixture('connected'), serverProtocol: { min: 0, max: 0 } })),
  });
  assert.equal(handshakes.length, 1);
  assert.deepEqual(statuses, [{ connected: false, features: {}, serverOutdated: true }]);
});
