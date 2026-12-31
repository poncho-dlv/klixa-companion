/** Cameras utilisables comme image de depart : « Klixa Camera », la sortie des skins, se filmerait elle-meme. */
export function sourceCameras(devices) {
  return devices.filter(({ kind, label }) => kind === 'videoinput' && !/^Klixa Camera\b/.test(label));
}
