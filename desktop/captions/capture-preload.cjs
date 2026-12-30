// Pont de la fenêtre de capture du micro (cachée) : elle liste les micros et envoie le son au
// processus principal, rien d'autre.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('captionsCapture', {
  onCommand: (callback) => ipcRenderer.on('captions-capture:command', (_event, command) => callback(command)),
  sendDevices: (devices) => ipcRenderer.send('captions-capture:devices', devices),
  sendStarted: (label) => ipcRenderer.send('captions-capture:started', label),
  sendError: (message) => ipcRenderer.send('captions-capture:error', message),
  sendAudio: (samples) => ipcRenderer.send('captions-capture:audio', samples),
  ready: () => ipcRenderer.send('captions-capture:ready')
});
