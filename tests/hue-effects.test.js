import test from 'node:test';
import assert from 'node:assert/strict';
import { createHueIntegration, hexToXy } from '../src/integrations/hue.js';
import { mapWithConcurrency } from '../src/integrations/light-utils.js';

const INITIAL = { on: true, bri: 40, xy: { x: 0.45, y: 0.41 } };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Faux bridge Hue (API CLIP v2) en mémoire, avec une latence par requête et des pannes
// programmables par lampe : `missing` (404 permanent), `failGets` (n lectures en 503),
// `failPut(id, body)` (écriture refusée en 503 quand il renvoie vrai).
function createFakeBridge(ids, { latency = () => 5, missing = [], failGets = {}, failPut = () => false } = {}) {
  const lights = Object.fromEntries(ids.map((id) => [id, structuredClone(INITIAL)]));
  const gets = { ...failGets };
  const puts = [];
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
      const data = { on: { on: light.on }, dimming: { brightness: light.bri }, color: { xy: light.xy } };
      // Comme le vrai bridge : une lampe en blanc réglable renvoie aussi un xy approché.
      if (light.mirek != null) data.color_temperature = { mirek: light.mirek, mirek_valid: true };
      else data.color_temperature = { mirek: null, mirek_valid: false };
      return { data: [data] };
    }
    if (failPut(id, body)) throw new Error('Erreur HTTP 503');
    const light = lights[id];
    if (body.on) light.on = body.on.on;
    if (body.dimming) light.bri = body.dimming.brightness;
    if (body.color) {
      light.xy = body.color.xy;
      if (light.mirek !== undefined) light.mirek = null; // xy repasse la lampe en mode couleur
    }
    if (body.color_temperature) light.mirek = body.color_temperature.mirek;
    puts.push({ id, at: Date.now(), body });
    return { data: [] };
  };
  return { lights, request, puts };
}

function createHue(bridge, config = {}) {
  return createHueIntegration(
    { bridgeIp: '192.168.1.2', appKey: 'cle', concurrency: 3, ...config },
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
    // Débit relevé : ce test porte sur la tolérance aux pannes, pas sur le limiteur.
    const hue = createHue(bridge, { maxCommandsPerSecond: 50 });
    // 600 ms : la lecture ratée de l3 est retentée après 250 ms, et les écritures arrivées
    // après l'échéance ne partent plus.
    const result = await hue.commands['hue.color']({ lightIds: ids, color: '#FF0000', mode: 'simple', durationMs: 600, transitionMs: 0 });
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

test('Hue : les écritures vers le bridge respectent le débit configuré, même pour deux commandes simultanées', async () => {
  const ids = Array.from({ length: 6 }, (_, index) => `l${index}`);
  const bridge = createFakeBridge(ids, { latency: () => 1 });
  const hue = createHue(bridge, { maxCommandsPerSecond: 10 });
  const color = hue.commands['hue.color'];
  await Promise.all([
    color({ lightIds: ids, color: '#FF0000', mode: 'simple', durationMs: 1500, transitionMs: 0 }),
    color({ lightIds: ids, color: '#0000FF', brightness: 70, holdMs: 200, transitionMs: 0 })
  ]);
  await sleep(1600); // restauration du maintien, au débit du limiteur
  const times = bridge.puts.map((put) => put.at);
  // Seau de 10 jetons, 10/s : sur toute fenêtre glissante d'1 s, au plus 10 + 10 écritures
  // (réserve pleine + recharge), et la cadence moyenne au-delà de la réserve reste ~10/s.
  const span = (times.at(-1) - times[0]) / 1000;
  assert.ok(times.length - 10 <= Math.ceil(span * 10) + 1, `${times.length} écritures en ${span.toFixed(2)} s`);
  for (const id of ids) assert.deepEqual(bridge.lights[id], INITIAL, id);
  await hue.stop();
});

test('Hue : un clignotement ne déborde pas de sa durée quand le limiteur ne peut pas suivre (beaucoup de lampes)', async () => {
  const ids = Array.from({ length: 30 }, (_, index) => `l${index}`);
  const bridge = createFakeBridge(ids, { latency: () => 1 });
  const hue = createHue(bridge, { maxCommandsPerSecond: 10, concurrency: 5 });
  const started = Date.now();
  await hue.commands['hue.color']({ lightIds: ids, color: '#FF0000', mode: 'simple', durationMs: 500, transitionMs: 0 });
  const colorPuts = bridge.puts.filter((put) => put.body.color?.xy?.x === RED.x);
  assert.ok(colorPuts.every((put) => put.at - started <= 560), 'aucune écriture de clignotement après l’échéance');
  for (const id of ids) assert.deepEqual(bridge.lights[id], INITIAL, id);
  await hue.stop();
});

test('Hue : arrêter l’intégration pendant un maintien restaure les lampes tout de suite', async () => {
  const bridge = createFakeBridge(['l1', 'l2']);
  const hue = createHue(bridge);
  await hue.commands['hue.color']({ lightIds: ['l1', 'l2'], color: '#0000FF', brightness: 70, holdMs: 600000, transitionMs: 0 });
  assert.deepEqual(bridge.lights.l1.xy, BLUE);
  await hue.stop();
  assert.deepEqual(bridge.lights.l1, INITIAL);
  assert.deepEqual(bridge.lights.l2, INITIAL);
});

test('Hue : une lampe en blanc réglable est restaurée en température, sans xy', async () => {
  const bridge = createFakeBridge(['l1']);
  bridge.lights.l1.mirek = 370;
  const hue = createHue(bridge);
  await hue.commands['hue.color']({ lightIds: ['l1'], color: '#FF0000', mode: 'simple', durationMs: 200, transitionMs: 0 });
  const restore = bridge.puts.at(-1).body;
  assert.deepEqual(restore.color_temperature, { mirek: 370 });
  assert.equal(restore.color, undefined);
  assert.equal(bridge.lights.l1.mirek, 370);
  await hue.stop();
});

test('Hue : un identifiant de lampe qui sortirait du chemin /resource/light est refusé', async () => {
  const bridge = createFakeBridge(['l1']);
  let requests = 0;
  const request = bridge.request;
  bridge.request = (...args) => { requests += 1; return request(...args); };
  const hue = createHue(bridge);
  for (const id of ['..', 'a/b', '%2e%2e', 'x.y']) {
    await assert.rejects(hue.commands['hue.color']({ lightIds: [id], color: '#FF0000' }), /invalide|invalid/i);
  }
  assert.equal(requests, 0);
  await hue.stop();
});

test('Hue : une restauration en échec sur une lampe n’empêche pas celle des autres ni les effets suivants', async () => {
  let restoreBroken = true;
  // La restauration réécrit la couleur d'origine : seule celle de `b` est refusée par le bridge.
  const isRestore = (body) => body.color?.xy?.x === INITIAL.xy.x;
  const bridge = createFakeBridge(['a', 'b', 'c'], { failPut: (id, body) => restoreBroken && id === 'b' && isRestore(body) });
  const hue = createHue(bridge);
  try {
    const result = await hue.commands['hue.color']({ lightIds: ['a', 'b', 'c'], color: '#FF0000', mode: 'simple', durationMs: 200, transitionMs: 0 });
    assert.deepEqual(result.failed ?? [], [], 'le clignotement lui-même a réussi');
    assert.deepEqual(bridge.lights.a, INITIAL);
    assert.deepEqual(bridge.lights.c, INITIAL);
    assert.notDeepEqual(bridge.lights.b, INITIAL, 'b : restauration refusée par le bridge');

    // Le bridge répond de nouveau : b n'est pas bloquée, un effet suivant la ramène à son état lu.
    restoreBroken = false;
    const before = structuredClone(bridge.lights.b);
    await hue.commands['hue.color']({ lightIds: ['b'], color: '#0000FF', mode: 'simple', durationMs: 200, transitionMs: 0 });
    assert.deepEqual(bridge.lights.b, before, 'b restaurée à l’état lu avant le second effet');
  } finally {
    hue.stop();
  }
});
