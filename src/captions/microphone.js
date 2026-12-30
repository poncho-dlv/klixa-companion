// Choix du micro des sous-titres (pur) : celui que le streamer a choisi, sinon le premier micro
// réglé dans OBS, sinon celui du système.

// Entrées audio d'OBS selon le système (Windows, macOS, Linux).
const OBS_MIC_KINDS = new Set(['wasapi_input_capture', 'coreaudio_input_capture', 'pulse_input_capture', 'alsa_input_capture']);
// Entrées que le navigateur ajoute en tête de liste et qui doublent un vrai périphérique.
const ALIAS_DEVICE_IDS = new Set(['default', 'communications']);

/**
 * Premier micro réglé dans OBS : « Micro/Aux » des réglages audio (puis les suivants), sinon la
 * première source de capture d'entrée audio.
 * @param {object} [special] réponse de GetSpecialInputs
 * @param {object[]} [inputs] réponse de GetInputList
 * @returns {string} nom de la source, vide s'il n'y en a pas
 */
export function pickObsMicrophoneInput(special = {}, inputs = []) {
  return listObsMicrophoneInputs(special, inputs)[0] || '';
}

/**
 * Tous les micros d'OBS, dans l'ordre : ceux des réglages audio (« Micro/Aux » et suivants), puis
 * les sources de capture d'entrée audio.
 * @param {object} [special] réponse de GetSpecialInputs
 * @param {object[]} [inputs] réponse de GetInputList
 * @returns {string[]} noms des sources, sans doublon
 */
export function listObsMicrophoneInputs(special = {}, inputs = []) {
  const names = [];
  for (const key of ['mic1', 'mic2', 'mic3', 'mic4']) {
    if (typeof special?.[key] === 'string' && special[key]) names.push(special[key]);
  }
  for (const input of Array.isArray(inputs) ? inputs : []) {
    if (OBS_MIC_KINDS.has(input?.inputKind) && input?.inputName) names.push(String(input.inputName));
  }
  return [...new Set(names)];
}

/**
 * Périphérique d'une source micro d'OBS.
 * @param {object} [settings] inputSettings de la source (réglage absent = périphérique par défaut)
 * @param {object[]} [items] valeurs possibles de sa propriété `device_id`
 * @returns {{ deviceName: string, isDefault: boolean }}
 */
export function obsMicrophoneDevice(settings = {}, items = []) {
  const deviceId = typeof settings?.device_id === 'string' ? settings.device_id : 'default';
  if (deviceId === 'default') return { deviceName: '', isDefault: true };
  const item = (Array.isArray(items) ? items : []).find((entry) => entry?.itemValue === deviceId);
  return { deviceName: item?.itemName ? String(item.itemName) : '', isDefault: false };
}

// « Microphone (RODE NT-USB) (19f7:0003) » et « Microphone (RODE NT-USB) » désignent le même micro :
// le navigateur ajoute l'identifiant USB, OBS non.
function comparableLabel(label) {
  return String(label || '').replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '').trim().toLowerCase();
}

/**
 * Micros réels vus par le navigateur, sans les doublons « par défaut » et « communications ».
 * @param {{ deviceId: string, label: string }[]} devices
 */
export function realMicrophones(devices) {
  return (Array.isArray(devices) ? devices : [])
    .filter((device) => device?.deviceId && !ALIAS_DEVICE_IDS.has(device.deviceId))
    .map((device) => ({ deviceId: String(device.deviceId), label: String(device.label || '') }));
}

function findByLabel(devices, label) {
  const wanted = comparableLabel(label);
  if (!wanted) return null;
  return devices.find((device) => comparableLabel(device.label) === wanted)
    || devices.find((device) => comparableLabel(device.label).startsWith(wanted) || wanted.startsWith(comparableLabel(device.label) || '\u0000'))
    || null;
}

/**
 * Micro à ouvrir.
 * @param {object} options
 * @param {{ deviceId: string, label: string }[]} options.devices micros vus par le navigateur
 * @param {{ deviceId?: string, label?: string }} [options.chosen] choix enregistré du streamer
 * @param {{ deviceName?: string, isDefault?: boolean }|null} [options.obs] micro d'OBS, s'il est connu
 * @returns {{ deviceId: string, label: string, source: 'chosen'|'obs'|'system' }}
 *   `deviceId` vide = micro par défaut du système
 */
export function resolveMicrophone({ devices, chosen = {}, obs = null }) {
  const real = realMicrophones(devices);
  if (chosen.deviceId || chosen.label) {
    const found = real.find((device) => device.deviceId === chosen.deviceId) || findByLabel(real, chosen.label);
    if (found) return { ...found, source: 'chosen' };
  }
  if (obs && !obs.isDefault) {
    const found = findByLabel(real, obs.deviceName);
    if (found) return { ...found, source: 'obs' };
  }
  return { deviceId: '', label: '', source: 'system' };
}

/** Choix « source OBS à suivre » : la trouver seul, ou n'en suivre aucune. */
export const OBS_SOURCE_AUTO = 'auto';
export const OBS_SOURCE_NONE = 'none';

/**
 * Source d'OBS dont la coupure met les sous-titres en pause (pur). Un micro qui n'est pas dans OBS
 * n'est jamais mis en pause : le streamer le coupe ailleurs.
 * @param {object} options
 * @param {string} [options.choice] `auto`, `none` ou le nom d'une source d'OBS
 * @param {{ label: string, source: string }} options.microphone micro ouvert par le compagnon
 * @param {{ inputName: string, deviceName?: string, isDefault?: boolean }[]} options.obsMicrophones
 * @returns {string} nom de la source suivie, vide s'il n'y en a pas
 */
export function resolveFollowedInput({ choice = OBS_SOURCE_AUTO, microphone, obsMicrophones }) {
  const list = Array.isArray(obsMicrophones) ? obsMicrophones : [];
  if (choice === OBS_SOURCE_NONE) return '';
  if (choice && choice !== OBS_SOURCE_AUTO) return list.some((entry) => entry.inputName === choice) ? choice : '';
  // Automatique : la source d'OBS branchée sur le même périphérique que le compagnon.
  if (!microphone) return '';
  if (microphone.source === 'system') return list.find((entry) => entry.isDefault)?.inputName || '';
  const wanted = comparableLabel(microphone.label);
  if (!wanted) return '';
  return list.find((entry) => !entry.isDefault && comparableLabel(entry.deviceName) === wanted)?.inputName || '';
}
