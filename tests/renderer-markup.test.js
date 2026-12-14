// Cohérence de la fenêtre desktop : index.html, renderer.js et les dictionnaires se
// répondent par des chaînes (clés, ids), qu'aucun import ne vérifie.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import fr from '../src/i18n/fr.js';
import en from '../src/i18n/en.js';

const html = readFileSync(new URL('../desktop/renderer/index.html', import.meta.url), 'utf8');
const script = readFileSync(new URL('../desktop/renderer/renderer.js', import.meta.url), 'utf8');

const matches = (text, pattern) => [...text.matchAll(pattern)].map((match) => match[1]);
const lookup = (dictionary, key) => key.split('.').reduce((node, part) => node?.[part], dictionary);

test('chaque data-i18n existe en français et en anglais', () => {
  const keys = matches(html, /data-i18n="([^"]+)"/g);
  assert.ok(keys.length > 0);
  for (const key of keys) {
    assert.equal(typeof lookup(fr, key), 'string', `fr : ${key}`);
    assert.equal(typeof lookup(en, key), 'string', `en : ${key}`);
  }
});

test('chaque icône utilisée est dans le sprite', () => {
  const symbols = new Set(matches(html, /<symbol id="i-([^"]+)"/g));
  const used = [...matches(html, /<use href="#i-([\w-]+)"/g), ...matches(script, /createTile\('([^']+)'/g)];
  for (const icon of used) assert.ok(symbols.has(icon), icon);
});

test('chaque id cherché par le renderer est dans la page', () => {
  for (const id of matches(script, /querySelector\('#([\w-]+)'\)/g)) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
});
