import globals from 'globals';
import sonarjs from 'eslint-plugin-sonarjs';
import noUnsanitized from 'eslint-plugin-no-unsanitized';

// Sous-ensemble à fort signal de sonarjs/recommended (même approche que Klixa) :
// on ne prend que les règles qui pointent presque toujours un vrai bug, pas un
// choix de style, pour éviter le bruit du préset complet sur ce codebase.
const bugRiskRules = {
  'sonarjs/no-identical-functions': 'error',
  'sonarjs/no-invariant-returns': 'error',
  'sonarjs/no-extra-arguments': 'error',
  'sonarjs/slow-regex': 'error', // ReDoS
  'sonarjs/cognitive-complexity': ['warn', 35], // refactor hors scope d'un lint-fix
  'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
  'no-undef': 'error',
};

// XSS statique : bloque toute assignation innerHTML/outerHTML/insertAdjacentHTML
// avec une valeur non littérale, sauf via un helper d'échappement explicite.
const noUnsanitizedRules = {
  'no-unsanitized/property': ['error', { escape: { methods: ['escapeHtml', 'EscapeHTML'] } }],
  'no-unsanitized/method': ['error', { escape: { methods: ['escapeHtml', 'EscapeHTML'] } }],
};

export default [
  {
    ignores: [
      'node_modules/**',
      'build/**',
      'release/**',
      'coverage/**',
      '.jscpd/**',
      'protocol/**',
    ],
  },
  {
    // src/**, scripts/*.mjs, desktop/main.js, desktop/config-store.js : vrais
    // modules ES Node (type: module dans package.json), imports explicites,
    // no-undef est fiable ici.
    files: ['src/**/*.js', 'scripts/**/*.mjs', 'desktop/main.js', 'desktop/config-store.js', 'desktop/captions-controller.js', 'desktop/camskin/*.js', 'tests/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    plugins: { sonarjs },
    rules: bugRiskRules,
  },
  {
    // preload.cjs : contexte Electron isolé, forcé en CommonJS (extension .cjs).
    files: ['desktop/preload.cjs', 'desktop/captions/capture-preload.cjs', 'desktop/camskin/*.cjs'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'commonjs',
      // `window` : le préchargement de la fenêtre de suivi s'abonne à la fermeture de la page.
      globals: { ...globals.node, window: 'readonly' },
    },
    plugins: { sonarjs },
    rules: bugRiskRules,
  },
  {
    // renderer.js : chargé en <script type="module"> (pas de bundler) dans la
    // fenêtre Electron, contexte navigateur. window.klixa est le pont exposé
    // par preload.cjs via contextBridge. Module ES pour pouvoir importer les
    // dictionnaires i18n partagés (src/i18n/*.js, mêmes fichiers que le process
    // main et les intégrations).
    files: ['desktop/renderer/renderer.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.browser },
    },
    plugins: { sonarjs, 'no-unsanitized': noUnsanitized },
    rules: { ...bugRiskRules, ...noUnsanitizedRules },
  },
  {
    // theme.js : script classique du <head> (thème posé avant le premier rendu).
    files: ['desktop/renderer/theme.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'script',
      globals: { ...globals.browser },
    },
    plugins: { sonarjs },
    rules: bugRiskRules,
  },
  {
    // Page des skins camera : servie par l'integration camskin et chargee dans une Source
    // navigateur OBS (contexte navigateur, modules ES charges directement, pas de bundler).
    files: ['src/integrations/camskin/web/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.browser },
    },
  },
  {
    // Fenêtre cachée de capture du micro des sous-titres : page et worklet audio, sans bundler.
    files: ['desktop/captions/capture.js', 'desktop/captions/worklet.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.browser, ...globals.audioWorklet },
    },
    plugins: { sonarjs, 'no-unsanitized': noUnsanitized },
    rules: { ...bugRiskRules, ...noUnsanitizedRules },
  },
  {
    // POC des sous-titres (poc/captions) : paquet à part, non livré.
    files: ['poc/**/*.js', 'poc/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    plugins: { sonarjs },
    rules: bugRiskRules,
  },
  {
    files: ['poc/**/*.cjs'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
    plugins: { sonarjs },
    rules: bugRiskRules,
  },
];
