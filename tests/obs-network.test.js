// Chemins réseau de l'intégration OBS contre un faux serveur obs-websocket 5 (msgpack, comme le vrai
// client Node d'obs-websocket-js) : handshake Hello/Identify, requêtes, events, coupures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer } from 'ws';
import { encode, decode } from '@msgpack/msgpack';
import { createObsIntegration, composeSceneItemTransform } from '../src/integrations/obs.js';
import { toPublicError } from '../src/public-error.js';

const BASE = 'https://overlays.klixa.live';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 3000) {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > timeoutMs) throw new Error('condition non atteinte');
    await sleep(10);
  }
}

// `handlers[requestType]` : objet (responseData), fonction (data, ws) → responseData, `'hang'` (jamais
// de réponse : OBS figé) ou `'close'` (OBS quitte à la réception de la requête).
async function createFakeObs(handlers = {}) {
  const wss = new WebSocketServer({ port: 0, handleProtocols: (protocols) => [...protocols][0] });
  await new Promise((resolve) => wss.on('listening', resolve));
  const requests = [];
  const sockets = new Set();
  wss.on('connection', (ws) => {
    sockets.add(ws);
    ws.on('close', () => sockets.delete(ws));
    ws.send(encode({ op: 0, d: { obsWebSocketVersion: '5.5.0', rpcVersion: 1 } }));
    ws.on('message', async (raw) => {
      const { op, d } = decode(raw);
      if (op === 1) { ws.send(encode({ op: 2, d: { negotiatedRpcVersion: 1 } })); return; }
      if (op !== 6) return;
      requests.push({ type: d.requestType, data: d.requestData });
      const handler = handlers[d.requestType];
      if (handler === 'hang') return;
      if (handler === 'close') { ws.terminate(); return; }
      if (handler === undefined) {
        ws.send(encode({ op: 7, d: { requestType: d.requestType, requestId: d.requestId, requestStatus: { result: false, code: 600, comment: 'inconnu' } } }));
        return;
      }
      const responseData = typeof handler === 'function' ? await handler(d.requestData || {}) : handler;
      ws.send(encode({ op: 7, d: { requestType: d.requestType, requestId: d.requestId, requestStatus: { result: true, code: 100 }, responseData } }));
    });
  });
  return {
    url: `ws://127.0.0.1:${wss.address().port}`,
    requests,
    emit(eventType, eventData) {
      for (const ws of sockets) ws.send(encode({ op: 5, d: { eventType, eventIntent: 1, eventData } }));
    },
    connections: () => sockets.size,
    async close() {
      for (const ws of sockets) ws.terminate();
      await new Promise((resolve) => wss.close(resolve));
    }
  };
}

async function connectedObs(fake, config = {}, deps = {}) {
  const obs = createObsIntegration({ url: fake.url, ...config }, deps);
  obs.start();
  await waitFor(() => obs.healthcheck().then(() => true, () => false));
  return obs;
}

test('OBS : obs.sync-overlay-token réécrit seulement les sources navigateur de l’origine overlay', async () => {
  const settings = {
    Alertes: { url: `${BASE}/Alerts/?wsToken=ancien` },
    Chat: { url: `${BASE}/Chat/?wsToken=bon` },
    Autre: { url: 'https://autre.site/?wsToken=ancien' }
  };
  const fake = await createFakeObs({
    GetInputList: { inputs: [
      { inputName: 'Alertes', inputKind: 'browser_source' },
      { inputName: 'Chat', inputKind: 'browser_source' },
      { inputName: 'Autre', inputKind: 'browser_source' },
      { inputName: 'Cam', inputKind: 'dshow_input' }
    ] },
    GetInputSettings: ({ inputName }) => ({ inputSettings: settings[inputName] }),
    SetInputSettings: ({ inputName, inputSettings }) => { settings[inputName] = inputSettings; return {}; }
  });
  const obs = await connectedObs(fake);
  try {
    const result = await obs.commands['obs.sync-overlay-token']({ overlayToken: 'bon', overlayBase: BASE });
    assert.deepEqual(result, { updated: 1, alreadyOk: 1, sources: 3 });
    assert.equal(settings.Alertes.url, `${BASE}/Alerts/?wsToken=bon`);
    assert.equal(settings.Autre.url, 'https://autre.site/?wsToken=ancien');
    assert.deepEqual(fake.requests.filter((r) => r.type === 'SetInputSettings').map((r) => r.data.inputName), ['Alertes']);
  } finally {
    obs.stop();
    await fake.close();
  }
});

test('OBS : une requête sans réponse (OBS figé) échoue au bout du délai au lieu de rester en suspens', async () => {
  const fake = await createFakeObs({ GetInputList: 'hang' });
  const obs = await connectedObs(fake, { requestTimeoutMs: 150 });
  try {
    const started = Date.now();
    await assert.rejects(
      obs.commands['obs.sync-overlay-token']({ overlayToken: 't', overlayBase: BASE }),
      /OBS n’a pas répondu à GetInputList/
    );
    assert.ok(Date.now() - started < 2000);
  } finally {
    obs.stop();
    await fake.close();
  }
});

test('OBS : OBS qui se ferme pendant la requête fait échouer la commande aussitôt, puis l’intégration se reconnecte', async () => {
  const fake = await createFakeObs({ GetSceneList: 'close' });
  const obs = await connectedObs(fake, { requestTimeoutMs: 10000, reconnectDelayMs: 50 });
  try {
    const started = Date.now();
    await assert.rejects(obs.commands['obs.get-scenes'](), /Connexion OBS perdue pendant GetSceneList/);
    assert.ok(Date.now() - started < 2000, 'rejet à la fermeture, sans attendre le délai');
    await waitFor(() => obs.healthcheck().then(() => true, () => false));
  } finally {
    obs.stop();
    await fake.close();
  }
});

test('OBS : erreur renvoyée par OBS propagée, commandes de scène et de filtres relayées', async () => {
  const fake = await createFakeObs({
    GetSceneList: { currentProgramSceneName: 'Live', scenes: [{ sceneName: 'Bas', sceneIndex: 0 }, { sceneName: 'Live', sceneIndex: 1 }] },
    SetCurrentProgramScene: {},
    GetSourceFilterList: { filters: [{ filterName: 'Flou', filterEnabled: false, filterKind: 'blur' }] },
    SetSourceFilterEnabled: {}
  });
  const obs = await connectedObs(fake);
  try {
    assert.deepEqual(await obs.commands['obs.get-scenes'](), { scenes: ['Live', 'Bas'], currentScene: 'Live' });
    assert.deepEqual(await obs.commands['obs.set-scene']({ sceneName: 'Bas' }), { sceneName: 'Bas' });
    assert.deepEqual(await obs.commands['obs.get-source-filters']({ sourceName: 'Cam' }), {
      filters: [{ name: 'Flou', enabled: false, kind: 'blur' }]
    });
    assert.deepEqual(
      await obs.commands['obs.set-source-filter-enabled']({ sourceName: 'Cam', filterName: 'Flou', enabled: true }),
      { sourceName: 'Cam', filterName: 'Flou', enabled: true }
    );
    assert.deepEqual(fake.requests.find((r) => r.type === 'SetSourceFilterEnabled').data, { sourceName: 'Cam', filterName: 'Flou', filterEnabled: true });
    // GetInputList n'a pas de handler : OBS répond requestStatus.result = false.
    await assert.rejects(obs.commands['obs.get-sources'](), /inconnu/);
  } finally {
    obs.stop();
    await fake.close();
  }
});

test('OBS : events de scène et de stream relayés au cloud', async () => {
  const fake = await createFakeObs();
  const events = [];
  const obs = await connectedObs(fake, {}, { emitEvent: (event) => events.push(event) });
  try {
    fake.emit('CurrentProgramSceneChanged', { sceneName: 'Pause' });
    fake.emit('StreamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' });
    await waitFor(() => events.length === 2);
    assert.deepEqual(events[0], { event: { source: 'Obs', type: 'SceneChanged' }, data: { scene: { sceneName: 'Pause' } } });
    assert.deepEqual(events[1].event, { source: 'Obs', type: 'StreamingStarted' });
  } finally {
    obs.stop();
    await fake.close();
  }
});

test('OBS : commandes de la Régie (état, relevé, source, son), révision qui suit OBS', async () => {
  const enabledById = { 1: true, 2: true, 3: false };
  const fake = await createFakeObs({
    GetCurrentProgramScene: { sceneName: 'Jeu' },
    GetSpecialInputs: { desktop1: 'Son du bureau', mic1: 'Micro' },
    GetInputList: { inputs: [
      { inputName: 'Micro', inputKind: 'wasapi_input_capture' }, { inputName: 'Son du bureau', inputKind: 'wasapi_output_capture' },
      { inputName: 'Alertes', inputKind: 'browser_source' }, { inputName: 'Musique', inputKind: 'browser_source' },
      { inputName: 'Clip', inputKind: 'ffmpeg_source' }, { inputName: 'Webcam', inputKind: 'dshow_input' }, { inputName: 'Logo', inputKind: 'image_source' }
    ] },
    GetSceneItemList: { sceneItems: [
      { sourceName: 'Webcam', sceneItemId: 1, sceneItemIndex: 0, sceneItemEnabled: enabledById[1], inputKind: 'dshow_input', isGroup: false },
      { sourceName: 'Habillage', sceneItemId: 2, sceneItemIndex: 1, sceneItemEnabled: true, inputKind: null, isGroup: true },
      { sourceName: 'Alertes', sceneItemId: 5, sceneItemIndex: 2, sceneItemEnabled: true, inputKind: 'browser_source', isGroup: false },
      { sourceName: 'Musique', sceneItemId: 6, sceneItemIndex: 3, sceneItemEnabled: false, inputKind: 'browser_source', isGroup: false },
      { sourceName: 'Clip', sceneItemId: 7, sceneItemIndex: 4, sceneItemEnabled: true, inputKind: 'ffmpeg_source', isGroup: false }
    ] },
    GetGroupSceneItemList: { sceneItems: [{ sourceName: 'Logo', sceneItemId: 3, sceneItemIndex: 0, sceneItemEnabled: false, inputKind: 'image_source' }] },
    // Alertes : son géré hors d'OBS (case décochée, absente des réglages) ; Musique : son géré par OBS.
    GetInputSettings: ({ inputName }) => ({ inputSettings: inputName === 'Alertes'
      ? { url: `${BASE}/Alerts/?wsToken=secret` }
      : { url: 'https://musique.example/', reroute_audio: true } }),
    // Actives à l'antenne : les sources affichées (Musique est masquée, Logo est dans un groupe masqué).
    GetSourceActive: ({ sourceName }) => ({ videoActive: ['Webcam', 'Alertes', 'Clip'].includes(sourceName), videoShowing: false }),
    GetSourceFilterList: ({ sourceName }) => ({ filters: sourceName === 'Webcam' ? [{ filterName: 'Chroma', filterEnabled: true }] : [] }),
    // Le logo (image) n'a pas de son : une réponse vide fait échouer la lecture.
    GetInputMute: ({ inputName }) => (inputName === 'Logo' ? undefined : { inputMuted: inputName === 'Micro' }),
    GetInputVolume: ({ inputName }) => ({ inputVolumeDb: inputName === 'Micro' ? -8.2 : -14 }),
    GetStreamStatus: { outputActive: true, outputBytes: 1000, outputDuration: 5000, outputTotalFrames: 100, outputSkippedFrames: 0 },
    GetStats: { cpuUsage: 12, activeFps: 60 },
    SetSceneItemEnabled: ({ sceneItemId, sceneItemEnabled }) => { enabledById[sceneItemId] = sceneItemEnabled; return {}; },
    SetInputMute: {},
    SetInputVolume: {}
  });
  const obs = await connectedObs(fake);
  try {
    const state = await obs.commands['obs.get-regie-state']({ overlayBase: BASE });
    assert.equal(state.currentScene, 'Jeu');
    assert.deepEqual(state.items.map((item) => [item.sourceName, item.depth, item.kind]), [
      ['Clip', 0, 'ffmpeg_source'], ['Musique', 0, 'browser_source'], ['Alertes', 0, 'overlay'],
      ['Habillage', 0, 'group'], ['Logo', 1, 'image_source'], ['Webcam', 0, 'dshow_input']
    ]);
    // Comme le mixeur d'OBS : ni source masquée (Musique, Logo), ni navigateur au son hors d'OBS (Alertes).
    assert.deepEqual(state.audio.map((input) => input.inputName), ['Son du bureau', 'Micro', 'Clip', 'Webcam']);
    assert.deepEqual(state.items.find((item) => item.sourceName === 'Webcam').filters, [{ name: 'Chroma', enabled: true }]);
    assert.deepEqual(state.audio.slice(0, 2), [
      { inputName: 'Son du bureau', kind: 'wasapi_output_capture', global: true, muted: false, volumeDb: -14 },
      { inputName: 'Micro', kind: 'wasapi_input_capture', global: true, muted: true, volumeDb: -8.2 }
    ]);
    assert.ok(!JSON.stringify(state).includes('secret'), 'jamais l’URL ni le token');

    const status = await obs.commands['obs.get-regie-status']();
    assert.equal(status.currentScene, 'Jeu');
    assert.equal(status.health.active, true);
    assert.equal(status.health.cpuPct, 12);
    assert.equal(status.revision, state.revision);

    // Source rangée dans un groupe : la requête vise le groupe.
    await obs.commands['obs.set-scene-item-enabled']({ sceneName: 'Jeu', sourceName: 'Logo', enabled: true });
    assert.deepEqual(fake.requests.find((r) => r.type === 'SetSceneItemEnabled').data, { sceneName: 'Habillage', sceneItemId: 3, sceneItemEnabled: true });
    await assert.rejects(obs.commands['obs.set-scene-item-enabled']({ sceneName: 'Jeu', sourceName: 'Absente', enabled: true }), /Absente/);

    await obs.commands['obs.set-input-mute']({ inputName: 'Micro', muted: false });
    assert.deepEqual(fake.requests.find((r) => r.type === 'SetInputMute').data, { inputName: 'Micro', inputMuted: false });
    await obs.commands['obs.set-input-volume']({ inputName: 'Micro', volumeDb: 99 });
    assert.deepEqual(fake.requests.find((r) => r.type === 'SetInputVolume').data, { inputName: 'Micro', inputVolumeDb: 26 });

    fake.emit('InputMuteStateChanged', { inputName: 'Micro', inputMuted: false });
    await waitFor(async () => (await obs.commands['obs.get-regie-status']()).revision !== state.revision);
  } finally {
    obs.stop();
    await fake.close();
  }
});

const transform = (overrides = {}) => ({
  positionX: 0, positionY: 0, scaleX: 1, scaleY: 1, rotation: 0, alignment: 5,
  cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0, sourceWidth: 0, sourceHeight: 0,
  width: 0, height: 0, boundsType: 'OBS_BOUNDS_NONE', ...overrides
});

test('OBS : obs.get-scene-items descend dans les groupes et les scènes imbriquées', async () => {
  const fake = await createFakeObs({
    GetCurrentProgramScene: { sceneName: 'Live' },
    GetVideoSettings: { baseWidth: 1920, baseHeight: 1080 },
    GetSceneItemList: ({ sceneName }) => ({
      Live: { sceneItems: [
        { sourceName: 'Cam', sceneItemId: 1, sceneItemEnabled: true, inputKind: 'dshow_input', sourceType: 'OBS_SOURCE_TYPE_INPUT', isGroup: false,
          sceneItemTransform: transform({ sourceWidth: 1280, sourceHeight: 720 }) },
        // Groupe déplacé et réduit de moitié.
        { sourceName: 'Overlays', sceneItemId: 2, sceneItemEnabled: true, inputKind: null, sourceType: 'OBS_SOURCE_TYPE_SCENE', isGroup: true,
          sceneItemTransform: transform({ positionX: 100, positionY: 50, scaleX: 0.5, scaleY: 0.5, sourceWidth: 1920, sourceHeight: 1080 }) },
        // Scène imbriquée masquée.
        { sourceName: 'Sous-scène', sceneItemId: 3, sceneItemEnabled: false, inputKind: null, sourceType: 'OBS_SOURCE_TYPE_SCENE', isGroup: false,
          sceneItemTransform: transform({ sourceWidth: 1920, sourceHeight: 1080 }) }
      ] },
      'Sous-scène': { sceneItems: [
        { sourceName: 'Chat', sceneItemId: 1, sceneItemEnabled: true, inputKind: 'browser_source', sourceType: 'OBS_SOURCE_TYPE_INPUT', isGroup: false,
          sceneItemTransform: transform({ positionX: 10, positionY: 20, sourceWidth: 400, sourceHeight: 600 }) }
      ] }
    })[sceneName],
    GetGroupSceneItemList: ({ sceneName }) => (sceneName === 'Overlays' ? { sceneItems: [
      { sourceName: 'Mascotte', sceneItemId: 4, sceneItemEnabled: true, inputKind: 'browser_source', sourceType: 'OBS_SOURCE_TYPE_INPUT', isGroup: false,
        sceneItemTransform: transform({ positionX: 200, positionY: 300, scaleX: 2, scaleY: 2, sourceWidth: 1920, sourceHeight: 1080 }) }
    ] } : null),
    GetInputSettings: ({ inputName }) => ({ inputSettings: {
      Mascotte: { url: `${BASE}/Mascot/?wsToken=secret` },
      Chat: { url: `${BASE}/Chat/?wsToken=secret` }
    }[inputName] })
  });
  const obs = await connectedObs(fake);
  try {
    const out = await obs.commands['obs.get-scene-items']({ overlayBase: BASE });
    assert.deepEqual(out.items.map((i) => i.sourceName), ['Cam', 'Overlays', 'Mascotte', 'Sous-scène', 'Chat']);
    const mascot = out.items.find((i) => i.sourceName === 'Mascotte');
    assert.equal(mascot.kind, 'overlay');
    assert.equal(mascot.overlay, 'mascot');
    assert.equal(mascot.enabled, true);
    // 100 + 200 × 0,5 = 200 ; 50 + 300 × 0,5 = 200 ; échelle 2 × 0,5 = 1.
    assert.deepEqual([mascot.transform.positionX, mascot.transform.positionY, mascot.transform.scaleX], [200, 200, 1]);
    const chat = out.items.find((i) => i.sourceName === 'Chat');
    assert.equal(chat.overlay, 'chat');
    assert.equal(chat.enabled, false, 'masqué avec la scène imbriquée');
    assert.ok(!JSON.stringify(out).includes('secret'));
  } finally {
    obs.stop();
    await fake.close();
  }
});

test('composeSceneItemTransform : ancrage centré et rognage du parent, parent tourné écarté', () => {
  // Parent centré en (960, 540), 1000 × 500 rogné de 100 à gauche, échelle 1 : coin visible (510, 290).
  const parent = transform({ positionX: 960, positionY: 540, alignment: 0, sourceWidth: 1000, sourceHeight: 500, cropLeft: 100 });
  const child = transform({ positionX: 150, positionY: 10, alignment: 5, cropTop: 4 });
  const out = composeSceneItemTransform(parent, child);
  assert.equal(out.positionX, 510 + (150 - 100));
  assert.equal(out.positionY, 290 + 10);
  assert.equal(out.cropTop, 4);
  assert.equal(out.alignment, 5);

  const rotated = composeSceneItemTransform(transform({ rotation: 90 }), child);
  assert.equal(rotated.rotation, 90);
  const bounded = composeSceneItemTransform(transform({ boundsType: 'OBS_BOUNDS_SCALE_INNER' }), child);
  assert.equal(bounded.boundsType, 'OBS_BOUNDS_SCALE_INNER');
  // Rotations qui s'annulent : l'enfant reste écarté (rotation non nulle).
  assert.notEqual(composeSceneItemTransform(transform({ rotation: 90 }), transform({ rotation: -90 })).rotation, 0);
});

test('OBS : une requête refusée par OBS garde son commentaire pour le streamer (erreur exposée)', async () => {
  const fake = await createFakeObs({});
  const obs = await connectedObs(fake);
  try {
    const error = await obs.commands['obs.sync-overlay-token']({ overlayToken: 'bon', overlayBase: BASE }).then(() => null, (err) => err);
    assert.ok(error, 'la commande doit échouer');
    assert.deepEqual(toPublicError(error), { error: 'inconnu', code: 'OBS_REQUEST_FAILED' });
  } finally {
    obs.stop();
    await fake.close();
  }
});

test('OBS : la construction n’ouvre aucune connexion, start() la lance', async () => {
  const fake = await createFakeObs({});
  const obs = createObsIntegration({ url: fake.url });
  try {
    await sleep(150);
    assert.equal(fake.connections(), 0, 'aucune connexion avant start()');
    obs.start();
    await waitFor(() => obs.healthcheck().then(() => true, () => false));
    assert.equal(fake.connections(), 1);
  } finally {
    obs.stop();
    await fake.close();
  }
});

test('OBS : obs.get-microphone rend le périphérique du premier micro, pour le compagnon seulement', async () => {
  const fake = await createFakeObs({
    GetSpecialInputs: { desktop1: 'Audio du bureau', mic1: 'Mic/Aux', mic2: null },
    GetInputList: { inputs: [{ inputName: 'Mic/Aux', inputKind: 'wasapi_input_capture' }] },
    GetInputSettings: ({ inputName }) => ({ inputSettings: inputName === 'Mic/Aux' ? { device_id: '{0.0.1}.{abc}' } : {} }),
    GetInputMute: { inputMuted: true },
    GetInputPropertiesListPropertyItems: { propertyItems: [
      { itemName: 'Par défaut', itemValue: 'default' },
      { itemName: 'Microphone (RODE NT-USB)', itemValue: '{0.0.1}.{abc}' }
    ] }
  });
  const obs = await connectedObs(fake);
  try {
    assert.deepEqual(await obs.commands['obs.get-microphone']({}), { inputName: 'Mic/Aux', deviceName: 'Microphone (RODE NT-USB)', isDefault: false, muted: true });
    assert.deepEqual(fake.requests.find((request) => request.type === 'GetInputPropertiesListPropertyItems').data, { inputName: 'Mic/Aux', propertyName: 'device_id' });
    // Le nom d'un périphérique du PC ne part pas dans le cloud.
    assert.equal(obs.commandScopes['obs.get-microphone'], 'local');
  } finally {
    obs.stop();
    await fake.close();
  }
});

test('OBS : obs.get-microphone sans aucun micro dans OBS', async () => {
  const fake = await createFakeObs({ GetSpecialInputs: {}, GetInputList: { inputs: [{ inputName: 'Jeu', inputKind: 'game_capture' }] } });
  const obs = await connectedObs(fake);
  try {
    assert.deepEqual(await obs.commands['obs.get-microphone']({}), { inputName: '', deviceName: '', isDefault: false, muted: false });
  } finally {
    obs.stop();
    await fake.close();
  }
});

test('OBS : le micro coupé, rouvert ou perdu est annoncé à l’hôte, jamais à Klixa', async () => {
  const states = [];
  const events = [];
  let muted = false;
  const fake = await createFakeObs({
    GetSpecialInputs: { mic1: 'Mic/Aux' },
    GetInputList: { inputs: [{ inputName: 'Mic/Aux', inputKind: 'wasapi_input_capture' }] },
    GetInputMute: () => ({ inputMuted: muted })
  });
  const obs = await connectedObs(fake, { onMicrophoneState: (state) => states.push(state) }, { emitEvent: (payload) => events.push(payload) });
  try {
    await waitFor(() => states.length === 1);
    assert.deepEqual(states[0], { connected: true, inputName: 'Mic/Aux', muted: false });

    fake.emit('InputMuteStateChanged', { inputName: 'Autre micro', inputMuted: true });
    fake.emit('InputMuteStateChanged', { inputName: 'Mic/Aux', inputMuted: true });
    await waitFor(() => states.length === 2);
    assert.deepEqual(states[1], { connected: true, inputName: 'Mic/Aux', muted: true });
    // Même état relu (source ajoutée dans OBS) : rien de neuf à dire.
    muted = true;
    fake.emit('InputCreated', { inputName: 'Navigateur' });
    await sleep(100);
    assert.equal(states.length, 2);

    await fake.close();
    await waitFor(() => states.length === 3);
    assert.deepEqual(states[2], { connected: false, inputName: '', muted: false });
    assert.deepEqual(events, []);
  } finally {
    obs.stop();
    await fake.close().catch(() => {});
  }
});

test('OBS : obs.send-caption envoie un sous-titre natif, pour le compagnon seulement', async () => {
  const fake = await createFakeObs({ GetSpecialInputs: {}, GetInputList: { inputs: [] }, SendStreamCaption: {} });
  const obs = await connectedObs(fake);
  try {
    assert.deepEqual(await obs.commands['obs.send-caption']({ text: 'Bonjour à tous.' }), { sent: true });
    assert.deepEqual(fake.requests.find((request) => request.type === 'SendStreamCaption').data, { captionText: 'Bonjour à tous.' });
    await assert.rejects(obs.commands['obs.send-caption']({}), /Texte du sous-titre manquant/);
    assert.equal(obs.commandScopes['obs.send-caption'], 'local');
  } finally {
    obs.stop();
    await fake.close();
  }
});
