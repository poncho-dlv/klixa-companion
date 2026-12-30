import test from 'node:test';
import assert from 'node:assert/strict';
import { createCaptionsIntegration, publicCaptionsState } from '../src/integrations/captions.js';
import { createIntegrationRegistry } from '../src/integration-registry.js';
import { registerIntegrations } from '../src/integrations/index.js';
import { createConfig } from '../src/config.js';

function fakeBackend(state = { phase: 'idle', language: 'fr' }) {
  const backend = {
    state,
    listeners: null,
    getState: () => backend.state,
    subscribe(listeners) {
      backend.listeners = listeners;
      return () => { backend.listeners = null; };
    }
  };
  return backend;
}

test('l’état annoncé à Klixa ne porte ni micro ni chemin', () => {
  assert.deepEqual(
    publicCaptionsState({ phase: 'listening', language: 'fr', error: 'ancienne', microphone: { label: 'Micro' }, sessionFile: 'C:/x' }),
    { phase: 'listening', language: 'fr', paused: false, nativeCaptions: false, clipsData: false, error: '' }
  );
  assert.deepEqual(publicCaptionsState({ phase: 'listening', language: 'fr', paused: true }), { phase: 'listening', language: 'fr', paused: true, nativeCaptions: false, clipsData: false, error: '' });
  assert.deepEqual(publicCaptionsState({ phase: 'error', language: 'en', paused: true, nativeCaptions: false, clipsData: false, error: 'Micro inaccessible' }), { phase: 'error', language: 'en', paused: false, nativeCaptions: false, clipsData: false, error: 'Micro inaccessible' });
  assert.equal(publicCaptionsState({ phase: 'idle', nativeCaptions: true }).nativeCaptions, true);
  assert.deepEqual(publicCaptionsState(null), { phase: 'idle', language: '', paused: false, nativeCaptions: false, clipsData: false, error: '' });
});

test('le texte et les changements d’état remontent à Klixa', async () => {
  const backend = fakeBackend();
  const events = [];
  const integration = createCaptionsIntegration({ backend }, { emitEvent: (payload) => events.push(payload) });
  integration.start();

  backend.listeners.onEvent({ type: 'Captions.Partial', segmentId: 3, language: 'fr', text: 'Bonjour' });
  backend.listeners.onEvent({ type: 'Captions.Final', segmentId: 3, language: 'fr', text: 'Bonjour à tous.', translations: {} });
  backend.listeners.onEvent({ type: 'Captions.Final', segmentId: 4, language: 'fr', text: '' });
  backend.listeners.onEvent({ type: 'Autre', text: 'x' });
  assert.deepEqual(events, [
    { event: { source: 'Captions', type: 'Partial' }, data: { segmentId: 3, language: 'fr', text: 'Bonjour' } },
    { event: { source: 'Captions', type: 'Final' }, data: { segmentId: 3, language: 'fr', text: 'Bonjour à tous.' } }
  ]);

  // L'état arrive chaque seconde avec les mesures : seul un changement part.
  events.length = 0;
  backend.listeners.onState({ phase: 'listening', language: 'fr', stats: { segments: 1 } });
  backend.listeners.onState({ phase: 'listening', language: 'fr', stats: { segments: 2 } });
  // Micro coupé dans OBS : la pause part aussi.
  backend.listeners.onState({ phase: 'listening', language: 'fr', paused: true });
  backend.listeners.onState({ phase: 'idle', language: 'fr' });
  assert.deepEqual(events.map((payload) => [payload.event.type, payload.data.phase, payload.data.paused]), [['State', 'listening', false], ['State', 'listening', true], ['State', 'idle', false]]);

  backend.state = { phase: 'listening', language: 'fr' };
  assert.deepEqual(await integration.commands['captions.status']({}), { phase: 'listening', language: 'fr', paused: false, nativeCaptions: false, clipsData: false, error: '' });
  assert.deepEqual(await integration.healthcheck(), { phase: 'listening' });

  integration.stop();
  assert.equal(backend.listeners, null);
});

test('phrase datée et niveau de la voix ne partent que si le compagnon les fournit', () => {
  const backend = fakeBackend();
  const events = [];
  const integration = createCaptionsIntegration({ backend }, { emitEvent: (payload) => events.push(payload) });
  integration.start();

  // Sans autorisation, le moteur ne date rien : le texte part seul.
  backend.listeners.onEvent({ type: 'Captions.Final', segmentId: 1, language: 'fr', text: 'Bonjour.' });
  // Avec : heure de chaque mot, âge de la phrase, place dans la diffusion.
  backend.listeners.onEvent({ type: 'Captions.Final', segmentId: 2, language: 'fr', text: 'Salut toi.', words: [['Salut', 0, 320], ['toi.', 400, 640]], at: 1_700_000_000_000, ageMs: 900, streamMs: 61_000 });
  backend.listeners.onEvent({ type: 'Captions.Final', segmentId: 3, language: 'fr', text: 'Hors live.', words: [], ageMs: 500, streamMs: null });
  // Un partiel n'est jamais daté.
  backend.listeners.onEvent({ type: 'Captions.Partial', segmentId: 4, language: 'fr', text: 'En', words: [['En', 0, 80]] });
  backend.listeners.onLevels([0, 12, 40]);
  assert.deepEqual(events.map((payload) => [payload.event.type, payload.data]), [
    ['Final', { segmentId: 1, language: 'fr', text: 'Bonjour.' }],
    ['Final', { segmentId: 2, language: 'fr', text: 'Salut toi.', words: [['Salut', 0, 320], ['toi.', 400, 640]], ageMs: 900, streamMs: 61_000 }],
    ['Final', { segmentId: 3, language: 'fr', text: 'Hors live.', words: [], ageMs: 500, streamMs: null }],
    ['Partial', { segmentId: 4, language: 'fr', text: 'En' }],
    ['Levels', { levels: [0, 12, 40] }]
  ]);
  assert.equal(publicCaptionsState({ phase: 'idle', clipsData: true }).clipsData, true);
  integration.stop();
});

test('l’intégration n’existe que si l’application fournit le micro', () => {
  const base = createConfig({ HUE_ENABLED: 'false', OBS_ENABLED: 'false', SB_ENABLED: 'false', CAMSKIN_ENABLED: 'false' });
  const without = createIntegrationRegistry();
  registerIntegrations(without, base, {});
  assert.deepEqual(without.listCommands({ source: 'cloud' }), []);

  const withBackend = createIntegrationRegistry();
  registerIntegrations(withBackend, { ...base, captions: { backend: fakeBackend() } }, {});
  // Klixa peut lire l'état, jamais ouvrir le micro.
  assert.deepEqual(withBackend.listCommands({ source: 'cloud' }), ['captions.status']);
  return withBackend.stop();
});
