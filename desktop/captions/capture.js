// Fenêtre de capture du micro des sous-titres (cachée) : liste les micros, ouvre celui demandé en
// 16 kHz mono et passe le son au processus principal, qui le donne au moteur. Le son ne va nulle
// part ailleurs.
const SAMPLE_RATE = 16000;
const bridge = window.captionsCapture;

let capture = null;

async function listMicrophones() {
  const audioInputs = async () => (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === 'audioinput');
  let devices = await audioInputs();
  // Les noms ne sont lisibles qu'une fois le micro ouvert au moins une fois.
  if (devices.some((device) => !device.label)) {
    const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
    probe.getTracks().forEach((track) => track.stop());
    devices = await audioInputs();
  }
  return devices.map((device) => ({ deviceId: device.deviceId, label: device.label }));
}

async function stopCapture() {
  const current = capture;
  capture = null;
  if (!current) return;
  current.source.disconnect();
  current.stream.getTracks().forEach((track) => track.stop());
  await current.context.close();
}

async function startCapture(deviceId) {
  await stopCapture();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      channelCount: 1,
      // Traitements du navigateur coupés : le modèle veut la voix telle quelle.
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false
    }
  });
  // Le navigateur rééchantillonne lui-même vers la fréquence du contexte.
  const context = new AudioContext({ sampleRate: SAMPLE_RATE });
  await context.audioWorklet.addModule('worklet.js');
  const source = context.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(context, 'capture', { numberOfInputs: 1, numberOfOutputs: 0 });
  node.port.onmessage = (event) => bridge.sendAudio(event.data);
  source.connect(node);
  capture = { stream, context, source };
  return stream.getAudioTracks()[0]?.label || '';
}

bridge.onCommand(async (command) => {
  try {
    if (command.type === 'list') bridge.sendDevices(await listMicrophones());
    else if (command.type === 'start') bridge.sendStarted(await startCapture(command.deviceId));
    else if (command.type === 'stop') await stopCapture();
  } catch (error) {
    bridge.sendError(error?.message || String(error));
  }
});

navigator.mediaDevices.addEventListener('devicechange', async () => {
  try {
    bridge.sendDevices(await listMicrophones());
  } catch { /* liste relue à la prochaine demande */ }
});

bridge.ready();
