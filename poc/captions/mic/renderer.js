// Fenêtre d'essai : choix du micro et des langues, capture en 16 kHz, affichage des sous-titres
// et des mesures. Le son part au moteur par le processus principal, jamais ailleurs.
const LANGUAGES = [
  { code: 'fr', label: 'Français' },
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Español' },
  { code: 'de', label: 'Deutsch' }
];
const KEPT_FINALS = 6;
const SAMPLE_RATE = 16000;

const poc = window.captionsPoc;
const selfTest = new URLSearchParams(location.search).has('selftest');
const $ = (id) => document.getElementById(id);
const micSelect = $('mic');
const spokenSelect = $('spoken');
const targetsBox = $('targets');
const toggle = $('toggle');
const status = $('status');

let capture = null;
let running = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function fillLanguages() {
  for (const { code, label } of LANGUAGES) {
    spokenSelect.append(new Option(label, code));
    const box = element('label');
    const input = element('input');
    input.type = 'checkbox';
    input.value = code;
    input.checked = code === 'en' || code === 'es';
    box.append(input, ` ${label}`);
    targetsBox.append(box);
  }
}

async function fillMics() {
  // Les noms des micros ne sont lisibles qu'une fois l'accès accordé.
  const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
  probe.getTracks().forEach((track) => track.stop());
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === 'audioinput');
  micSelect.replaceChildren(...devices.map((device, index) => new Option(device.label || `Micro ${index + 1}`, device.deviceId)));
}

async function startCapture() {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: micSelect.value ? { exact: micSelect.value } : undefined,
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
  node.port.onmessage = (event) => poc.sendAudio(event.data);
  source.connect(node);
  return {
    async stop() {
      source.disconnect();
      stream.getTracks().forEach((track) => track.stop());
      await context.close();
    }
  };
}

function selectedTargets() {
  return [...targetsBox.querySelectorAll('input:checked')].map((input) => input.value);
}

async function start() {
  toggle.disabled = true;
  status.textContent = 'Chargement des modèles';
  $('finals').replaceChildren();
  $('partial').textContent = '';
  $('report').textContent = '';
  poc.start({ spokenLanguage: spokenSelect.value, targetLanguages: selectedTargets(), threads: 2, partialIntervalMs: 400 });
}

async function stop() {
  toggle.disabled = true;
  await capture?.stop();
  capture = null;
  poc.stop();
}

function showFinal(event) {
  const item = element('li');
  const origin = element('p', undefined, 'origin');
  origin.append(element('span', event.language, 'tag'), event.text);
  item.append(origin);
  for (const [language, text] of Object.entries(event.translations || {})) {
    if (language === event.language) continue;
    const line = element('p', undefined, 'translation');
    line.append(element('span', language, 'tag'), text);
    item.append(line);
  }
  const list = $('finals');
  list.append(item);
  while (list.children.length > KEPT_FINALS) list.firstElementChild.remove();
  $('partial').textContent = '';
}

function showStats({ cpuPercentOfOneCore, cpuPercentOfMachine, memoryMb, summary }) {
  const rows = [
    ['Retard médian', `${summary.latencyMedianMs} ms`],
    ['Retard, 9 fois sur 10 sous', `${summary.latencyP90Ms} ms`],
    ['Retard le plus long', `${summary.latencyMaxMs} ms`],
    ['Calcul pour 1 s de parole', `${summary.realTimeFactor} s`],
    ['Traduction médiane', `${summary.translateMedianMs} ms`],
    ['Processeur, à l\'instant', `${cpuPercentOfMachine} % (${cpuPercentOfOneCore} % d'un cœur)`],
    ['Processeur, moyenne', `${summary.cpuPercentOfMachine} %`],
    ['Mémoire du moteur', `${memoryMb} Mo`],
    ['Phrases', String(summary.segments)],
    ['Parole', `${summary.speechSeconds} s`]
  ];
  $('measures').replaceChildren(...rows.map(([label, value]) => {
    const row = element('div');
    row.append(element('dt', label), element('dd', value));
    return row;
  }));
}

poc.onMessage(async (message) => {
  if (message.type === 'ready') {
    try {
      capture = await startCapture();
      running = true;
      toggle.textContent = 'Arrêter';
      status.textContent = `En écoute. Reconnaissance : ${message.recognizer}. Traduction : ${message.translator}.`;
    } catch (error) {
      status.textContent = `Micro inaccessible : ${error.message}`;
      poc.stop();
    }
    toggle.disabled = false;
  } else if (message.type === 'event') {
    if (message.event.type === 'Captions.Partial') $('partial').textContent = message.event.text;
    else showFinal(message.event);
  } else if (message.type === 'stats') {
    showStats(message);
  } else if (message.type === 'stopped') {
    running = false;
    toggle.textContent = 'Démarrer';
    toggle.disabled = false;
    status.textContent = 'Arrêté.';
    $('report').textContent = message.file ? `Mesures enregistrées, sans le texte : ${message.file}` : '';
  } else if (message.type === 'error') {
    status.textContent = `Erreur : ${message.message}`;
    toggle.disabled = false;
  }
});

toggle.addEventListener('click', () => (running ? stop() : start()));

fillLanguages();
try {
  await fillMics();
  status.textContent = 'Prêt.';
  if (selfTest) await start();
} catch (error) {
  status.textContent = `Micro inaccessible : ${error.message}`;
  console.log(`micro inaccessible : ${error.message}`);
}
