import test from 'node:test';
import assert from 'node:assert/strict';
import { obsMicrophoneDevice, pickObsMicrophoneInput, realMicrophones, resolveMicrophone } from '../src/captions/microphone.js';

const DEVICES = [
  { deviceId: 'default', label: 'Par défaut - Microphone (RODE NT-USB) (19f7:0003)' },
  { deviceId: 'communications', label: 'Communications - Casque (Arctis 7)' },
  { deviceId: 'rode', label: 'Microphone (RODE NT-USB) (19f7:0003)' },
  { deviceId: 'arctis', label: 'Casque (Arctis 7)' }
];

test('le premier micro d’OBS est le Micro/Aux des réglages audio', () => {
  assert.equal(pickObsMicrophoneInput({ desktop1: 'Audio du bureau', mic1: null, mic2: 'Micro 2' }, [{ inputName: 'Autre', inputKind: 'wasapi_input_capture' }]), 'Micro 2');
  assert.equal(pickObsMicrophoneInput({ mic1: 'Mic/Aux', mic2: 'Micro 2' }, []), 'Mic/Aux');
});

test('sans Micro/Aux, la première source de capture d’entrée audio', () => {
  const inputs = [
    { inputName: 'Navigateur', inputKind: 'browser_source' },
    { inputName: 'Sortie', inputKind: 'wasapi_output_capture' },
    { inputName: 'Voix', inputKind: 'wasapi_input_capture' },
    { inputName: 'Voix 2', inputKind: 'wasapi_input_capture' }
  ];
  assert.equal(pickObsMicrophoneInput({}, inputs), 'Voix');
  assert.equal(pickObsMicrophoneInput(undefined, undefined), '');
  assert.equal(pickObsMicrophoneInput(null, 'pas une liste'), '');
});

test('le périphérique d’une source OBS se lit dans ses réglages', () => {
  const items = [{ itemName: 'Par défaut', itemValue: 'default' }, { itemName: 'Microphone (RODE NT-USB)', itemValue: '{0.0.1}.{abc}' }];
  assert.deepEqual(obsMicrophoneDevice({ device_id: '{0.0.1}.{abc}' }, items), { deviceName: 'Microphone (RODE NT-USB)', isDefault: false });
  // Réglage absent : OBS ne renvoie pas les valeurs par défaut.
  assert.deepEqual(obsMicrophoneDevice({}, items), { deviceName: '', isDefault: true });
  assert.deepEqual(obsMicrophoneDevice({ device_id: 'default' }, items), { deviceName: '', isDefault: true });
  assert.deepEqual(obsMicrophoneDevice({ device_id: 'inconnu' }, null), { deviceName: '', isDefault: false });
});

test('la liste des micros écarte les doublons du navigateur', () => {
  assert.deepEqual(realMicrophones(DEVICES).map((device) => device.deviceId), ['rode', 'arctis']);
  assert.deepEqual(realMicrophones(null), []);
});

test('le choix du streamer passe avant OBS, par identifiant puis par nom', () => {
  const obs = { deviceName: 'Microphone (RODE NT-USB)', isDefault: false };
  assert.deepEqual(resolveMicrophone({ devices: DEVICES, chosen: { deviceId: 'arctis', label: 'x' }, obs }), { deviceId: 'arctis', label: 'Casque (Arctis 7)', source: 'chosen' });
  // Identifiant changé (profil réinitialisé) : le nom suffit.
  assert.equal(resolveMicrophone({ devices: DEVICES, chosen: { deviceId: 'ancien', label: 'Casque (Arctis 7)' }, obs }).deviceId, 'arctis');
});

test('sans choix, le micro d’OBS est retrouvé malgré l’identifiant USB du navigateur', () => {
  assert.deepEqual(
    resolveMicrophone({ devices: DEVICES, obs: { deviceName: 'Microphone (RODE NT-USB)', isDefault: false } }),
    { deviceId: 'rode', label: 'Microphone (RODE NT-USB) (19f7:0003)', source: 'obs' }
  );
});

test('micro choisi débranché, OBS sur un autre PC ou sur le micro par défaut : micro du système', () => {
  const system = { deviceId: '', label: '', source: 'system' };
  assert.deepEqual(resolveMicrophone({ devices: DEVICES, chosen: { deviceId: 'parti', label: 'Micro parti' } }), system);
  assert.deepEqual(resolveMicrophone({ devices: DEVICES, obs: { deviceName: 'Micro du PC de stream', isDefault: false } }), system);
  assert.deepEqual(resolveMicrophone({ devices: DEVICES, obs: { deviceName: '', isDefault: true } }), system);
  assert.deepEqual(resolveMicrophone({ devices: DEVICES, obs: { deviceName: '', isDefault: false } }), system);
  assert.deepEqual(resolveMicrophone({ devices: [], obs: null }), system);
});
