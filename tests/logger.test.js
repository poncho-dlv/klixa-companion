import test from 'node:test';
import assert from 'node:assert/strict';
import { createLogger, setLogFormat } from '../src/logger.js';

function capture(fn) {
  const lines = [];
  const original = { log: console.log, warn: console.warn, error: console.error };
  for (const method of Object.keys(original)) console[method] = (line) => lines.push(line);
  try {
    fn();
  } finally {
    Object.assign(console, original);
  }
  return lines;
}

test('logger : format texte par défaut, JSON une ligne par entrée avec LOG_FORMAT=json', () => {
  const log = createLogger('test');
  try {
    const [text] = capture(() => log.info('Démarré', { port: 8786 }));
    assert.match(text, /^\[.+\] INFO \[test\] Démarré \{"port":8786\}$/);

    setLogFormat('json');
    const lines = capture(() => {
      log.warn('Connexion perdue');
      log.error('Échec', { id: 'c1' });
      const circular = {};
      circular.self = circular;
      log.info('Circulaire', circular);
    });
    const [warn, error, circularEntry] = lines.map((line) => JSON.parse(line));
    assert.equal(warn.level, 'warn');
    assert.equal(warn.scope, 'test');
    assert.equal(warn.msg, 'Connexion perdue');
    assert.ok(!Number.isNaN(Date.parse(warn.ts)));
    assert.equal(warn.extra, undefined);
    assert.deepEqual(error.extra, { id: 'c1' });
    assert.equal(error.level, 'error');
    assert.equal(typeof circularEntry.extra, 'string');
  } finally {
    setLogFormat(null);
  }
});
