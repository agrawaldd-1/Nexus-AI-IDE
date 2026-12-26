/**
 * Safe renderer client talking exclusively through the hardened preload bridge (`window.nexus`).
 */

function getBridge() {
  if (typeof window === 'undefined' || !window.nexus) {
    throw new Error('Nexus preload bridge is unavailable outside the Electron runtime.');
  }
  return window.nexus;
}

export const desktopApi = {
  isAvailable: () => typeof window !== 'undefined' && Boolean(window.nexus),
  getAppInfo: () => getBridge().getAppInfo(),
  getBackendStatus: () => getBridge().getBackendStatus(),
  getProvidersStatus: () => getBridge().apiRequest('GET', '/api/providers/status'),
  getArchitecture: () => getBridge().apiRequest('GET', '/api/architecture'),
  getRuns: () => getBridge().apiRequest('GET', '/api/runs'),
  triggerMockRun: () => getBridge().apiRequest('POST', '/api/runs/mock'),
  getSettings: () => getBridge().getSettings(),
  updateSettings: (patch) => getBridge().updateSettings(patch),
  openDirectoryDialog: () => getBridge().openDirectoryDialog(),
  windowControl: (action) => getBridge().windowControl(action),
  subscribeEvents: (cb) => getBridge().subscribeEvents(cb),
};
