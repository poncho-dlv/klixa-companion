import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sortItemsTopFirst, itemKind, buildRegieItems, audioCandidates, hasMixerAudio, computeBitrateKbps, buildStreamHealth, clampVolumeDb
} from '../src/integrations/obs-regie.js';

test('sortItemsTopFirst : élément du dessus en premier, comme dans OBS', () => {
  const out = sortItemsTopFirst([{ sourceName: 'Fond', sceneItemIndex: 0 }, { sourceName: 'Cam', sceneItemIndex: 2 }, { sourceName: 'Jeu', sceneItemIndex: 1 }, {}]);
  assert.deepEqual(out.map((item) => item.sourceName), ['Cam', 'Jeu', 'Fond']);
});

test('itemKind : overlay Klixa, groupe, scène, sinon type d’entrée', () => {
  assert.equal(itemKind({ inputKind: 'browser_source' }, 'alerts'), 'overlay');
  assert.equal(itemKind({ isGroup: true, sourceType: 'OBS_SOURCE_TYPE_SCENE' }), 'group');
  assert.equal(itemKind({ sourceType: 'OBS_SOURCE_TYPE_SCENE' }), 'scene');
  assert.equal(itemKind({ inputKind: 'dshow_input' }), 'dshow_input');
  assert.equal(itemKind({}), 'other');
});

test('buildRegieItems : groupes dépliés sous leur parent, visibilité héritée du groupe', () => {
  const items = buildRegieItems(
    [
      { sourceName: 'Fond', sceneItemIndex: 0, sceneItemEnabled: true, inputKind: 'image_source' },
      { sourceName: 'Habillage', sceneItemIndex: 1, sceneItemEnabled: false, isGroup: true },
      { sourceName: 'Alertes', sceneItemIndex: 2, sceneItemEnabled: true, inputKind: 'browser_source' }
    ],
    { Habillage: [{ sourceName: 'Logo', sceneItemIndex: 0, sceneItemEnabled: true, inputKind: 'image_source' }] },
    { Alertes: 'alerts' }
  );
  assert.deepEqual(items, [
    { sourceName: 'Alertes', parent: '', depth: 0, enabled: true, visible: true, kind: 'overlay' },
    { sourceName: 'Habillage', parent: '', depth: 0, enabled: false, visible: false, kind: 'group' },
    { sourceName: 'Logo', parent: 'Habillage', depth: 1, enabled: true, visible: false, kind: 'image_source' },
    { sourceName: 'Fond', parent: '', depth: 0, enabled: true, visible: true, kind: 'image_source' }
  ]);
});

test('audioCandidates : entrées globales puis celles de la scène, sans doublon ni groupe', () => {
  const out = audioCandidates(
    { desktop1: 'Son du bureau', desktop2: null, mic1: 'Micro' },
    [{ sourceName: 'Micro', kind: 'wasapi_input_capture' }, { sourceName: 'Groupe', kind: 'group' }, { sourceName: 'Jeu', kind: 'game_capture' }, { sourceName: 'Sous-scène', kind: 'scene' }]
  );
  assert.deepEqual(out, ['Son du bureau', 'Micro', 'Jeu']);
});

test('hasMixerAudio : navigateur et captures seulement si leur son passe par OBS', () => {
  assert.equal(hasMixerAudio('browser_source', { url: 'x' }), false);
  assert.equal(hasMixerAudio('browser_source', { reroute_audio: true }), true);
  assert.equal(hasMixerAudio('browser_source', undefined), false);
  assert.equal(hasMixerAudio('game_capture', { capture_audio: true }), true);
  assert.equal(hasMixerAudio('window_capture', {}), false);
  assert.equal(hasMixerAudio('ffmpeg_source', undefined), true);
  assert.equal(hasMixerAudio(undefined, undefined), true);
});

test('computeBitrateKbps : octets × 8 / durée, null sans relevé ou compteur revenu en arrière', () => {
  assert.equal(computeBitrateKbps(null, { bytes: 10, at: 1000 }), null);
  assert.equal(computeBitrateKbps({ bytes: 0, at: 0 }, { bytes: 750000, at: 1000 }), 6000);
  assert.equal(computeBitrateKbps({ bytes: 500, at: 0 }, { bytes: 100, at: 1000 }), null);
  assert.equal(computeBitrateKbps({ bytes: 0, at: 1000 }, { bytes: 100, at: 1000 }), null);
});

test('buildStreamHealth : images perdues en %, rien du stream quand il est arrêté', () => {
  const live = buildStreamHealth(
    { outputActive: true, outputDuration: 60000, outputTotalFrames: 1000, outputSkippedFrames: 1, outputCongestion: 0.1 },
    { cpuUsage: 18.04, activeFps: 59.94 },
    6020
  );
  assert.deepEqual(live, { active: true, durationMs: 60000, bitrateKbps: 6020, droppedFramesPct: 0.1, congestion: 0.1, cpuPct: 18, fps: 60 });
  const off = buildStreamHealth({ outputActive: false }, null, 6000);
  assert.deepEqual(off, { active: false, durationMs: 0, bitrateKbps: null, droppedFramesPct: null, congestion: null, cpuPct: null, fps: null });
});

test('clampVolumeDb : bornes d’OBS, valeur invalide refusée', () => {
  assert.equal(clampVolumeDb(-8.2), -8.2);
  assert.equal(clampVolumeDb(-500), -100);
  assert.equal(clampVolumeDb(40), 26);
  assert.throws(() => clampVolumeDb('abc'), (err) => err.code === 'INVALID_PAYLOAD' && err.expose === true);
  // Absent ou vide ne vaut pas 0 dB (plein volume) : refusé.
  for (const value of [undefined, null, '', true]) assert.throws(() => clampVolumeDb(value));
});
