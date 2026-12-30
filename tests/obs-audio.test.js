import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { EventSubscription } from 'obs-websocket-js';
import { AUDIO_BATCH_SECONDS, createAudioMeter, isMicKind, levelOf } from '../src/integrations/obs-audio.js';

test('isMicKind : captures d’entrée audio seulement', () => {
  for (const kind of ['wasapi_input_capture', 'coreaudio_input_capture', 'pulse_input_capture', 'alsa_input_capture']) assert.equal(isMicKind(kind), true);
  for (const kind of ['wasapi_output_capture', 'browser_source', 'dshow_input', '', undefined]) assert.equal(isMicKind(kind), false);
});

test('levelOf : canal le plus fort, en dB au-dessus de −60, borné de 0 à 60', () => {
  assert.equal(levelOf([[1, 1, 1]]), 60);
  assert.equal(levelOf([[0.1, 0.5, 0.5], [0.01, 0.9, 0.9]]), 40);
  assert.equal(levelOf([[0.001, 0, 0]]), 0);
  assert.equal(levelOf([[0.0001, 0, 0]]), 0);
  assert.equal(levelOf([[4, 4, 4]]), 60);
  assert.equal(levelOf([[0, 0, 0]]), 0);
  assert.equal(levelOf([]), 0);
  assert.equal(levelOf(null), 0);
  assert.equal(levelOf([['x'], null]), 0);
});

const BASE = EventSubscription.All;
const settle = () => new Promise((resolve) => setImmediate(resolve));

function setup({ streaming = false, muted = {} } = {}) {
  const obs = new EventEmitter();
  const subscriptions = [];
  obs.reidentify = async ({ eventSubscriptions }) => { subscriptions.push(eventSubscriptions); };
  const events = [];
  let connected = true;
  let tick = null;
  const call = async (type, data) => {
    if (type === 'GetStreamStatus') return { outputActive: streaming };
    if (type === 'GetInputList') {
      return { inputs: [
        { inputName: 'Micro', inputKind: 'wasapi_input_capture' },
        { inputName: 'Micro 2', inputKind: 'wasapi_input_capture' },
        { inputName: 'Bureau', inputKind: 'wasapi_output_capture' }
      ] };
    }
    if (type === 'GetInputMute') return { inputMuted: muted[data.inputName] === true };
    throw new Error(`requête inattendue ${type}`);
  };
  const meter = createAudioMeter({
    obs, call, baseSubscriptions: BASE,
    isConnected: () => connected,
    emitEvent: (payload) => events.push(payload),
    setIntervalFn: (fn) => { tick = fn; return { unref() {} }; },
    clearIntervalFn: () => { tick = null; }
  });
  return {
    obs, meter, events, subscriptions,
    seconds(count) { for (let index = 0; index < count; index += 1) tick(); },
    isTicking: () => Boolean(tick),
    setConnected(value) { connected = value; },
    loud(inputName, value) { obs.emit('InputVolumeMeters', { inputs: [{ inputName, inputLevelsMul: [[value, value, value]] }] }); }
  };
}

test('rien n’est mesuré sans demande de Klixa, même en diffusion', async () => {
  const kit = setup({ streaming: true });
  kit.meter.connected();
  await settle();
  kit.obs.emit('StreamStateChanged', { outputActive: true });
  await settle();
  assert.equal(kit.isTicking(), false);
  assert.deepEqual(kit.subscriptions, []);
});

test('rien n’est mesuré hors diffusion ; la mesure part quand OBS diffuse', async () => {
  const kit = setup();
  assert.deepEqual(await kit.meter.commands['obs.set-audio-meter']({ enabled: true }), { enabled: true });
  await settle();
  assert.equal(kit.isTicking(), false);
  kit.obs.emit('StreamStateChanged', { outputActive: true });
  await settle();
  assert.equal(kit.isTicking(), true);
  assert.deepEqual(kit.subscriptions, [BASE | EventSubscription.InputVolumeMeters]);
});

test('un lot de dix secondes : le niveau le plus fort de chaque seconde, micros ouverts seulement', async () => {
  const kit = setup({ streaming: true, muted: { 'Micro 2': true } });
  kit.meter.connected();
  await kit.meter.commands['obs.set-audio-meter']({ enabled: true });
  await settle();
  kit.loud('Micro', 0.01);
  kit.loud('Micro', 0.1);
  kit.loud('Bureau', 1);
  kit.loud('Micro 2', 1);
  kit.seconds(1);
  kit.seconds(AUDIO_BATCH_SECONDS - 2);
  assert.deepEqual(kit.events, []);
  kit.loud('Micro', 1);
  kit.seconds(1);
  assert.deepEqual(kit.events, [{ event: { source: 'Obs', type: 'AudioLevels' }, data: { levels: [40, 0, 0, 0, 0, 0, 0, 0, 0, 60] } }]);
});

test('un micro coupé pendant la mesure ne compte plus, rouvert il recompte', async () => {
  const kit = setup({ streaming: true });
  kit.meter.connected();
  await kit.meter.commands['obs.set-audio-meter']({ enabled: true });
  await settle();
  kit.obs.emit('InputMuteStateChanged', { inputName: 'Micro', inputMuted: true });
  kit.loud('Micro', 1);
  kit.seconds(1);
  kit.obs.emit('InputMuteStateChanged', { inputName: 'Micro', inputMuted: false });
  kit.loud('Micro', 1);
  kit.seconds(AUDIO_BATCH_SECONDS - 1);
  assert.deepEqual(kit.events[0].data.levels.slice(0, 2), [0, 60]);
});

test('fin de diffusion ou arrêt demandé : le lot en cours part, OBS n’envoie plus les niveaux', async () => {
  const kit = setup({ streaming: true });
  kit.meter.connected();
  await kit.meter.commands['obs.set-audio-meter']({ enabled: true });
  await settle();
  kit.loud('Micro', 1);
  kit.seconds(3);
  kit.obs.emit('StreamStateChanged', { outputActive: false });
  await settle();
  assert.equal(kit.isTicking(), false);
  assert.deepEqual(kit.events.map((event) => event.data.levels), [[60, 0, 0]]);
  assert.equal(kit.subscriptions.at(-1), BASE);

  kit.obs.emit('StreamStateChanged', { outputActive: true });
  await settle();
  assert.equal(kit.isTicking(), true);
  assert.deepEqual(await kit.meter.commands['obs.set-audio-meter']({ enabled: false }), { enabled: false });
  await settle();
  assert.equal(kit.isTicking(), false);
  kit.loud('Micro', 1);
  assert.equal(kit.events.length, 1);
});

test('OBS fermé pendant la mesure : arrêt sans rien demander à OBS, reprise à la reconnexion', async () => {
  const kit = setup({ streaming: true });
  kit.meter.connected();
  await kit.meter.commands['obs.set-audio-meter']({ enabled: true });
  await settle();
  kit.setConnected(false);
  await kit.meter.disconnected();
  assert.equal(kit.isTicking(), false);
  assert.equal(kit.subscriptions.length, 1);
  kit.setConnected(true);
  kit.meter.connected();
  await settle();
  await settle();
  assert.equal(kit.isTicking(), true);
});
