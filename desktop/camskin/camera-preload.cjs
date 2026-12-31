// Prechargement de la fenetre de suivi des skins camera : pose `window.klixaCamera`, le pont vers
// le peripherique « Klixa Camera ». Le processus principal ne passe le chemin de la DLL que si la
// sortie « camera virtuelle » est activee ; sans lui, la page garde l'overlay OBS comme sortie.
// La fenetre n'est pas en bac a sable (la DLL se charge ici, pour pousser les images sans les
// faire transiter par le processus principal), mais la page reste isolee : elle ne voit que ces
// trois fonctions.
const { contextBridge } = require('electron');
const { createCameraSink } = require('./camera-sink.cjs');

const DLL_ARGUMENT = '--klixa-camera-dll=';
const dllPath = process.argv.find((argument) => argument.startsWith(DLL_ARGUMENT))?.slice(DLL_ARGUMENT.length);

if (dllPath) {
  const sink = createCameraSink({ dllPath, onError: (message) => console.error(message) });
  contextBridge.exposeInMainWorld('klixaCamera', {
    send: (pixels, width, height) => sink.send(pixels, width, height),
    isWatched: () => sink.isWatched(),
    stop: () => sink.stop()
  });
  // Fenetre fermee ou rechargee : le peripherique est libere (un autre processus peut le reprendre).
  window.addEventListener('pagehide', () => sink.stop());
}
