// Pont entre la fenêtre d'essai et le processus principal : quatre messages, rien d'autre.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('captionsPoc', {
  start: (config) => ipcRenderer.send('captions:start', config),
  stop: () => ipcRenderer.send('captions:stop'),
  sendAudio: (samples) => ipcRenderer.send('captions:audio', samples),
  onMessage: (callback) => ipcRenderer.on('captions:message', (_event, message) => callback(message))
});
