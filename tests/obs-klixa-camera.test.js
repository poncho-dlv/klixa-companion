import test from 'node:test';
import assert from 'node:assert/strict';
import { createKlixaCameraSwitch, isKlixaCameraInput } from '../src/integrations/obs-klixa-camera.js';

// Faux OBS : deux caméras, la caméra virtuelle placée dans une scène et dans un groupe.
function fakeObs({ settings = {} } = {}) {
  const devices = { Webcam: 'Ma webcam:usb#1', Skin: 'Klixa Camera:', ...settings };
  const items = {
    Jeu: [{ sourceName: 'Webcam', sceneItemId: 1, sceneItemEnabled: true }, { sourceName: 'Skin', sceneItemId: 2, sceneItemEnabled: false }],
    Pause: [{ sourceName: 'Webcam', sceneItemId: 1, sceneItemEnabled: true }],
    Cadre: [{ sourceName: 'Skin', sceneItemId: 7, sceneItemEnabled: false }]
  };
  const requests = [];
  const answers = {
    GetInputList: () => ({ inputs: Object.keys(devices).map((inputName) => ({ inputName })) }),
    GetInputSettings: ({ inputName }) => ({ inputSettings: { video_device_id: devices[inputName] } }),
    GetSceneList: () => ({ scenes: [{ sceneName: 'Jeu' }, { sceneName: 'Pause' }] }),
    GetGroupList: () => ({ groups: ['Cadre'] }),
    GetSceneItemList: ({ sceneName }) => ({ sceneItems: items[sceneName].map((item) => ({ ...item })) }),
    GetGroupSceneItemList: ({ sceneName }) => ({ sceneItems: items[sceneName].map((item) => ({ ...item })) }),
    SetInputSettings: () => ({}),
    SetSceneItemEnabled: ({ sceneName, sceneItemId, sceneItemEnabled }) => {
      items[sceneName].find((item) => item.sceneItemId === sceneItemId).sceneItemEnabled = sceneItemEnabled;
    }
  };
  return {
    requests,
    visible: () => [items.Jeu[1].sceneItemEnabled, items.Cadre[0].sceneItemEnabled],
    webcam: () => items.Jeu[0].sceneItemEnabled,
    call: async (type, data = {}) => {
      requests.push([type, data]);
      return answers[type](data);
    }
  };
}

test('source Klixa Camera reconnue à son périphérique, jamais à son nom dans OBS', () => {
  assert.equal(isKlixaCameraInput({ video_device_id: 'Klixa Camera:' }), true);
  assert.equal(isKlixaCameraInput({ video_device_id: 'Klixa Camera Pro:usb' }), false);
  assert.equal(isKlixaCameraInput({}), false);
  assert.equal(isKlixaCameraInput(undefined), false);
});

test('bascule OBS : affiche la caméra virtuelle partout où elle est placée, puis la masque', async () => {
  const obs = fakeObs();
  const camera = createKlixaCameraSwitch({ call: obs.call, reopenMs: 0 });
  await camera.setVisible(true);
  assert.deepEqual(obs.visible(), [true, true]);
  // Le périphérique est rouvert avant d'être montré, et seule cette source est touchée.
  const reopen = obs.requests.findIndex(([type]) => type === 'SetInputSettings');
  const show = obs.requests.findIndex(([type]) => type === 'SetSceneItemEnabled');
  assert.ok(reopen >= 0 && reopen < show);
  assert.deepEqual(obs.requests[reopen][1], { inputName: 'Skin', inputSettings: {} });
  await camera.setVisible(false);
  assert.deepEqual(obs.visible(), [false, false]);
  assert.equal(obs.webcam(), true);
});

test('bascule OBS : le dernier état demandé gagne quand le skin s’arrête pendant l’affichage', async () => {
  const obs = fakeObs();
  const camera = createKlixaCameraSwitch({ call: obs.call, reopenMs: 20 });
  await Promise.all([camera.setVisible(true), camera.setVisible(false)]);
  assert.deepEqual(obs.visible(), [false, false]);
  await Promise.all([camera.setVisible(false), camera.setVisible(true)]);
  assert.deepEqual(obs.visible(), [true, true]);
});

test('bascule OBS : sans source Klixa Camera, OBS n’est pas modifié', async () => {
  const obs = fakeObs({ settings: { Skin: 'Autre:' } });
  await createKlixaCameraSwitch({ call: obs.call, reopenMs: 0 }).setVisible(true);
  assert.equal(obs.requests.some(([type]) => type.startsWith('Set')), false);
});

test('bascule OBS : l’arrêt masque ce qui était affiché sans relire les scènes', async () => {
  const obs = fakeObs();
  const camera = createKlixaCameraSwitch({ call: obs.call, reopenMs: 0 });
  await camera.setVisible(true);
  obs.requests.length = 0;
  await camera.stop();
  assert.deepEqual(obs.visible(), [false, false]);
  assert.deepEqual([...new Set(obs.requests.map(([type]) => type))], ['SetSceneItemEnabled']);
});
