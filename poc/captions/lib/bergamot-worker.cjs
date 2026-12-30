// Fil d'exécution du moteur Bergamot sous Node.
//
// Le paquet npm @browsermt/bergamot-translator 0.4.9 ne démarre plus tel quel : son fichier
// worker/translator-worker.js appelle `require` alors que le paquet est déclaré en modules ES, et
// il bâtit une adresse `file://` que Windows ne sait pas relire. Ce fichier-ci fournit donc
// l'environnement « web worker » que le script attend, puis le charge comme du CommonJS.
// À remplacer au lot 1 par notre propre enveloppe autour du binaire WASM.
const fs = require('node:fs');
const NodeModule = require('node:module');
const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { parentPort } = require('node:worker_threads');

const workerFile = require.resolve('@browsermt/bergamot-translator/worker/translator-worker.js');
const workerDir = path.dirname(workerFile);

// Le code de liaison d'Emscripten est évalué dans la portée globale : il y cherche ces noms.
global.require = require;
global.__dirname = workerDir;
global.__filename = workerFile;

global.self = {
  addEventListener: (name, callback) => parentPort.on(name, (data) => callback({ data })),
  postMessage: (message) => parentPort.postMessage(message),
  importScripts(...scripts) {
    for (const script of scripts) {
      // Évaluation indirecte : portée globale, comme `importScripts` dans un navigateur. Le fichier
      // évalué est le code de liaison livré dans le paquet, à côté du binaire WASM.
      (0, eval)(fs.readFileSync(path.join(workerDir, script), 'utf8'));
    }
  },
  async fetch(url) {
    const buffer = await fs.promises.readFile(fileURLToPath(url));
    return new Response(buffer, { status: 200, headers: { 'Content-Type': 'application/wasm' } });
  },
  location: pathToFileURL(workerFile),
  get Module() {
    return global.Module;
  },
  set Module(value) {
    global.Module = value;
  }
};

const worker = new NodeModule(workerFile, module);
worker.filename = workerFile;
worker.paths = NodeModule._nodeModulePaths(workerDir);
worker._compile(fs.readFileSync(workerFile, 'utf8'), workerFile);
