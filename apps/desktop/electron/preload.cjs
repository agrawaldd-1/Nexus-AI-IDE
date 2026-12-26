const { contextBridge, ipcRenderer } = require('electron');

/**
 * Hardened preload bridge: exposes only explicit, bounded named operations.
 * Never exposes ipcRenderer, Node APIs, or backend auth tokens.
 */
contextBridge.exposeInMainWorld('nexus', {
  getAppInfo: () => ipcRenderer.invoke('nexus:app-info'),
  getBackendStatus: () => ipcRenderer.invoke('nexus:backend-status'),
  apiRequest: (method, path, body) =>
    ipcRenderer.invoke('nexus:api-request', { method, path, body }),
  getSettings: () => ipcRenderer.invoke('nexus:settings-get'),
  updateSettings: (patch) => ipcRenderer.invoke('nexus:settings-patch', patch),
  openDirectoryDialog: () => ipcRenderer.invoke('nexus:dialog-open-dir'),
  windowControl: (action) => ipcRenderer.invoke('nexus:window-control', { action }),
  subscribeEvents: (callback) => {
    if (typeof callback !== 'function') {
      throw new TypeError('subscribeEvents requires a callback function.');
    }
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('nexus:event', listener);
    return () => ipcRenderer.removeListener('nexus:event', listener);
  },
});
