import test from 'node:test';
import assert from 'node:assert/strict';
import { createHueIntegration, hexToXy } from '../src/integrations/hue.js';
import { mapWithConcurrency } from '../src/integrations/light-utils.js';

const INITIAL = { on: true, bri: 40, xy: { x: 0.45, y: 0.41 } };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Faux bridge Hue (API CLIP v2) en mémoire, avec une latence par requête et des pannes
// programmables par lampe : `missing` (404 permanent), `failGets` (n lectures en 503).
function createFakeBridge(ids, { latency = () => 5, missing = [], failGets = {} } = {}) {
  const lights = Object.fromEntries(ids.map((id) => [id, structuredClone(INITIAL)]));
  const gets = { ...failGets };
  const request = async (_ip, _port, _key, method, path, body) => {
    await sleep(latency());
    const id = decodeURIComponent(path.split('/').pop());
    if (missing.includes(id) || !lights[id]) throw new Error('Erreur HTTP 404');
    if (method === 'GET') {
      if (gets[id] > 0) {
        gets[id] -= 1;
        throw new Error('Erreur HTTP 503');
      }
      const light = lights[id];
      return { data: [{ on: { on: light.on }, dimming: { brightness: light.bri }, color: { xy: light.xy } }] };
    }
    const light = lights[id];
    if (body.on) light.on = body.on.on;
    if (body.dimming) light.bri = body.dimming.brightness;
    if (body.color) light.xy = body.color.xy;
    return { data: [] };
  };
  return { lights, request };
}

function createHue(bridge) {
  return createHueIntegration(
    { bridgeIp: '192.168.1.2', appKey: 'cle', concurrency: 3 },
    { request: bridge.request }
  );
}

const RED = hexToXy('#FF0000');
const BLUE = hexToXy('#0000FF');
const GREEN = hexToXy('#00FF00');

test('Hue : deux clignotements qui se chevauchent restaurent l’état d’origine (plus de lampe figée en rouge)', async () => {
  const ids = ['l1', 'l2', 'l3', 'l4'];
  const bridge = createFakeBridge(ids, { latency: () => 2 + Math.random() * 12 });
  const hue = createHue(bridge);
  const color = hue.commands['hue.color'];
  const first = color({ lightIds: ids, color: '#FF0000', mode: 'simple', durationMs: 300, transitionMs: 0 });
  await sleep(140);
  const second = color({ lightIds: ids, color: '#00FF00', mode: 'simple', durationMs: 300, transitionMs: 0 });
  await Promise.all([first, second]);
  for (const id of ids) assert.deepEqual(bridge.lights[id], INITIAL, id);
  hue.stop();
});

test('Hue : un état permanent demandé pendant un clignotement est celui qui reste à la fin', async () => {
  const bridge = createFakeBridge(['l1', 'l2']);
  const hue = createHue(bridge);
  const color = hue.commands['hue.color'];
  const blink = color({ lightIds: ['l1', 'l2'], color: '#FF0000', mode: 'simple', durationMs: 300, transitionMs: 0 });
  await sleep(100);
  await color({ lightIds: ['l1', 'l2'], color: '#0000FF', brightness: 70, transitionMs: 0 });
  await blink;
  for (const id of ['l1', 'l2']) assert.deepEqual(bridge.lights[id], { on: true, bri: 70, xy: BLUE }, id);
  hue.stop();
});

test('Hue : un maintien posé pendant un clignotement reprend après lui, puis revient à l’origine', async () => {
  const bridge = createFakeBridge(['l1']);
  const hue = createHue(bridge);
  const color = hue.commands['hue.color'];
  const blink = color({ lightIds: ['l1'], color: '#FF0000', mode: 'simple', durationMs: 300, transitionMs: 0 });
  await sleep(80);
  await color({ lightIds: ['l1'], color: '#00FF00', brightness: 60, holdMs: 500, transitionMs: 0 });
  await blink;
  assert.deepEqual(bridge.lights.l1, { on: true, bri: 60, xy: GREEN }, 'fin du clignotement : état maintenu');
  await sleep(500);
  assert.deepEqual(bridge.lights.l1, INITIAL, 'fin du maintien : état d’origine');
  hue.stop();
});

test('Hue : un maintien qui expire pendant un clignotement ne laisse pas la couleur maintenue', async () => {
  const bridge = createFakeBridge(['l1', 'l2']);
  const hue = createHue(bridge);
  const color = hue.commands['hue.color'];
  await color({ lightIds: ['l1', 'l2'], color: '#0000FF', holdMs: 150, transitionMs: 0 });
  await sleep(40);
  await color({ lightIds: ['l1', 'l2'], color: '#FF0000', mode: 'simple', durationMs: 400, transitionMs: 0 });
  await sleep(50);
  for (const id of ['l1', 'l2']) assert.deepEqual(bridge.lights[id], INITIAL, id);
  hue.stop();
});

test('Hue : une lampe absente du bridge n’empêche pas les autres de clignoter et d’être restaurées', async () => {
  const ids = Array.from({ length: 12 }, (_, index) => `l${index}`);
  for (let run = 0; run < 3; run += 1) {
    const bridge = createFakeBridge(ids, { latency: () => 1 + Math.random() * 15, missing: ['l3'] });
    let colored = 0;
    const request = bridge.request;
    bridge.request = async (...args) => {
      if (args[3] === 'PUT' && args[5]?.color?.xy?.x === RED.x) colored += 1;
      return request(...args);
    };
    const hue = createHue(bridge);
    const result = await hue.commands['hue.color']({ lightIds: ids, color: '#FF0000', mode: 'simple', durationMs: 300, transitionMs: 0 });
    assert.deepEqual(result.failed, ['l3']);
    assert.ok(colored >= 11, `${colored} allumages rouges`);
    for (const id of ids.filter((id) => id !== 'l3')) assert.deepEqual(bridge.lights[id], INITIAL, `${id} (essai ${run})`);
    hue.stop();
  }
});

test('Hue : une lecture d’état en échec est retentée, et une lampe sans origine n’est pas laissée éteinte', async () => {
  const bridge = createFakeBridge(['a', 'b', 'c'], { failGets: { a: 1, b: 5 } });
  const hue = createHue(bridge);
  const result = await hue.commands['hue.color']({ lightIds: ['a', 'b', 'c'], color: '#FF0000', mode: 'simple', durationMs: 200, transitionMs: 0 });
  assert.deepEqual(result.failed, ['b']);
  assert.deepEqual(bridge.lights.a, INITIAL, 'a : lecture réussie au 2e essai, restaurée');
  assert.deepEqual(bridge.lights.b, INITIAL, 'b : exclue du clignotement, jamais éteinte');
  assert.deepEqual(bridge.lights.c, INITIAL);
  hue.stop();
});

test('Hue : un état permanent arrivé pendant la lecture d’origine d’un maintien n’est pas perdu', async () => {
  let slowGet = true;
  const bridge = createFakeBridge(['l1']);
  const request = bridge.request;
  const hue = createHueIntegration({ bridgeIp: '192.168.1.2', appKey: 'cle' }, {
    request: async (...args) => {
      if (args[3] === 'GET' && slowGet) {
        slowGet = false;
        await sleep(80);
      }
      return request(...args);
    }
  });
  const color = hue.commands['hue.color'];
  const held = color({ lightIds: ['l1'], color: '#FF0000', holdMs: 150, transitionMs: 0 });
  await sleep(20);
  await color({ lightIds: ['l1'], color: '#0000FF', brightness: 70, transitionMs: 0 });
  await held;
  await sleep(250);
  assert.deepEqual(bridge.lights.l1, { on: true, bri: 70, xy: BLUE });
  hue.stop();
});

test('Hue : une commande steady dont seules certaines lampes échouent réussit en signalant lesquelles', async () => {
  const bridge = createFakeBridge(['l1', 'l2'], { missing: ['l2'] });
  const hue = createHue(bridge);
  const result = await hue.commands['hue.color']({ lightIds: ['l1', 'l2'], color: '#0000FF', transitionMs: 0 });
  assert.deepEqual(result.failed, ['l2']);
  assert.deepEqual(bridge.lights.l1.xy, BLUE);
  await assert.rejects(hue.commands['hue.color']({ lightIds: ['l2'], color: '#0000FF', transitionMs: 0 }), /404/);
  hue.stop();
});

test('mapWithConcurrency : ne rejette qu’une fois les opérations en vol terminées, sans en lancer de nouvelles', async () => {
  const finished = [];
  const started = [];
  await assert.rejects(mapWithConcurrency([0, 1, 2, 3, 4, 5], 3, async (item) => {
    started.push(item);
    if (item === 0) throw new Error('boum');
    await sleep(30);
    finished.push(item);
  }), /boum/);
  assert.deepEqual(started.sort(), [0, 1, 2]);
  assert.deepEqual(finished.sort(), [1, 2]);
});
