import test from 'node:test';
import assert from 'node:assert/strict';
import { createIntegrationRegistry } from '../src/integration-registry.js';
import { registerOrStop } from '../src/integrations/index.js';
import { createSerialQueue } from '../src/serial-queue.js';

test('registry.stop ferme toutes les intégrations qui exposent stop', async () => {
  const registry = createIntegrationRegistry();
  const stopped = [];
  registry.register({ id: 'one', stop: async () => stopped.push('one') });
  registry.register({ id: 'two', stop: () => stopped.push('two') });
  registry.register({ id: 'three' });

  await registry.stop();
  assert.deepEqual(stopped.sort(), ['one', 'two']);
});

test('registry.stop tente les autres arrêts lorsqu’une intégration échoue', async () => {
  const registry = createIntegrationRegistry();
  let secondStopped = false;
  registry.register({ id: 'one', stop: () => { throw new Error('échec attendu'); } });
  registry.register({ id: 'two', stop: () => { secondStopped = true; } });

  await registry.stop();
  assert.equal(secondStopped, true);
});

test('registry.healthcheck exécute les vérifications en parallèle', async () => {
  const registry = createIntegrationRegistry();
  let started = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const check = async () => { started++; await gate; return { connected: true }; };
  registry.register({ id: 'one', healthcheck: check });
  registry.register({ id: 'two', healthcheck: check });

  const pending = registry.healthcheck();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(started, 2);
  release();
  assert.deepEqual(await pending, {
    one: { ok: true, connected: true },
    two: { ok: true, connected: true }
  });
});

test('registry.healthcheck borne une vérification bloquée', async () => {
  const registry = createIntegrationRegistry({ healthcheckTimeoutMs: 5 });
  registry.register({ id: 'blocked', healthcheck: () => new Promise(() => {}) });
  const result = await registry.healthcheck();
  assert.equal(result.blocked.ok, false);
  assert.match(result.blocked.error, /expiré/);
});

test('registry masque et refuse les commandes locales depuis le cloud', async () => {
  const registry = createIntegrationRegistry();
  registry.register({
    id: 'scoped',
    commands: {
      'scoped.control': async () => 'cloud-ok',
      'scoped.pair': async () => 'local-ok'
    },
    commandScopes: { 'scoped.pair': 'local' }
  });

  assert.deepEqual(registry.listCommands({ source: 'cloud' }), ['scoped.control']);
  assert.deepEqual(registry.listCommands(), ['scoped.control', 'scoped.pair']);
  assert.equal(await registry.dispatch('scoped.pair', {}, { source: 'local' }), 'local-ok');
  await assert.rejects(
    registry.dispatch('scoped.pair', {}, { source: 'cloud' }),
    (error) => error.code === 'COMMAND_NOT_ALLOWED'
  );
});

test('registry refuse une portée de commande inconnue', () => {
  const registry = createIntegrationRegistry();
  assert.throws(() => registry.register({
    id: 'invalid-scope',
    commands: { 'invalid.command': async () => {} },
    commandScopes: { 'invalid.command': 'internet' }
  }), /Portée invalide/);
});

test('registry échoue fermé pour une source de dispatch inconnue', async () => {
  const registry = createIntegrationRegistry();
  registry.register({ id: 'safe', commands: { 'safe.local': async () => true } });

  await assert.rejects(registry.dispatch('safe.local', {}, { source: 'remote' }), /Source de commande invalide/);
  assert.throws(() => registry.listCommands({ source: 'remote' }), /Source de commande invalide/);
});

test('registry arrêté : un nouvel enregistrement est refusé', async () => {
  const registry = createIntegrationRegistry();
  await registry.stop();
  assert.throws(() => registry.register({ id: 'late' }), /arrêté/);
});

test('registerOrStop arrête une intégration refusée par le registre (pas de client fantôme)', async () => {
  const registry = createIntegrationRegistry();
  registry.register({ id: 'obs' });
  let stopped = 0;
  const duplicate = { id: 'obs', stop: () => { stopped++; } };
  assert.equal(registerOrStop(registry, duplicate, 'OBS'), false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(stopped, 1);
  assert.equal(registerOrStop(createIntegrationRegistry(), { id: 'obs' }, 'OBS'), true);
});

test('deux reconfigurations sérialisées ne laissent aucune instance orpheline', async () => {
  const registry = createIntegrationRegistry();
  const queue = createSerialQueue();
  const live = new Set();
  let created = 0;
  const make = () => {
    const instance = { id: 'obs', n: ++created, stop: async () => { await new Promise((resolve) => setTimeout(resolve, 5)); live.delete(instance); } };
    live.add(instance);
    return instance;
  };
  registerOrStop(registry, make(), 'OBS');
  const reconfigure = () => queue.run(async () => {
    await registry.unregister('obs');
    registerOrStop(registry, make(), 'OBS');
  });
  await Promise.all([reconfigure(), reconfigure()]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(created, 3);
  assert.deepEqual([...live].map((instance) => instance.n), [3]);
});

test('register démarre une intégration acceptée, jamais une intégration refusée', async () => {
  const registry = createIntegrationRegistry();
  const started = [];
  registry.register({ id: 'obs', commands: { 'obs.a': async () => ({}) }, start: () => { started.push('obs-1'); } });
  assert.deepEqual(started, ['obs-1']);
  // Id déjà pris, puis commande en double : refusées avant tout démarrage.
  assert.throws(() => registry.register({ id: 'obs', start: () => { started.push('obs-2'); } }), /déjà enregistrée/);
  assert.throws(
    () => registry.register({ id: 'autre', commands: { 'autre.b': async () => ({}), 'obs.a': async () => ({}) }, start: () => { started.push('autre'); } }),
    /Commande en double/
  );
  assert.deepEqual(started, ['obs-1']);
  // Le refus n'a rien laissé à moitié enregistré : ni l'intégration, ni sa première commande.
  assert.deepEqual(registry.listCommands(), ['obs.a']);
  assert.doesNotThrow(() => registry.register({ id: 'autre', commands: { 'autre.b': async () => ({}) } }));
});

test('un démarrage en échec (exception ou promesse rejetée) laisse l’intégration enregistrée', async () => {
  const registry = createIntegrationRegistry();
  assert.doesNotThrow(() => registry.register({ id: 'a', commands: { 'a.x': async () => 1 }, start: () => { throw new Error('port pris'); } }));
  assert.doesNotThrow(() => registry.register({ id: 'b', commands: { 'b.x': async () => 2 }, start: async () => { throw new Error('OBS absent'); } }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await registry.dispatch('a.x', {}), 1);
  assert.equal(await registry.dispatch('b.x', {}), 2);
});
