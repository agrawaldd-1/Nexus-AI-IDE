import { create } from 'zustand';
import { desktopApi } from '../services/desktop-api.js';

export const useAppStore = create((set, get) => ({
  activeNav: 'home',
  loading: true,
  error: null,
  appInfo: null,
  backendStatus: null,
  providers: [],
  architecture: null,
  runs: [],
  events: [],
  settings: {
    theme: 'dark',
    defaultSupervisor: 'chatgpt',
    fontSize: 13,
    compactMode: false,
    showRightPanel: false,
  },
  isMaximized: false,

  setActiveNav: (activeNav) => set({ activeNav }),

  async bootstrap() {
    if (!desktopApi.isAvailable()) {
      set({
        loading: false,
        error: 'Electron preload bridge not detected. Launch via `npm.cmd run desktop:start`.',
      });
      return;
    }

    set({ loading: true, error: null });
    try {
      const [appInfo, backendStatus, providerData, architecture, runsData, settingsData] =
        await Promise.all([
          desktopApi.getAppInfo(),
          desktopApi.getBackendStatus(),
          desktopApi.getProvidersStatus(),
          desktopApi.getArchitecture(),
          desktopApi.getRuns(),
          desktopApi.getSettings(),
        ]);

      set({
        loading: false,
        appInfo,
        backendStatus,
        providers: providerData.providers ?? [],
        architecture,
        runs: runsData.runs ?? [],
        settings: settingsData.settings ?? get().settings,
      });
    } catch (err) {
      set({ loading: false, error: err?.message ?? 'Failed to load desktop state.' });
    }
  },

  pushEvent(evt) {
    set((state) => ({
      events: [evt, ...state.events].slice(0, 60),
    }));
  },

  async refreshProviders(includeUsage = false) {
    const providerData = await desktopApi.getProvidersStatus(includeUsage);
    set({ providers: providerData.providers ?? [] });
    return providerData.providers ?? [];
  },

  async updateSettings(patch) {
    const res = await desktopApi.updateSettings(patch);
    set({ settings: res.settings });
    return res.settings;
  },

  async triggerMockDemoRun() {
    const created = await desktopApi.triggerMockRun();
    const runsData = await desktopApi.getRuns();
    set({ runs: runsData.runs ?? [] });
    return created;
  },

  async toggleMaximize() {
    const res = await desktopApi.windowControl('toggle-maximize');
    set({ isMaximized: Boolean(res?.isMaximized) });
  },
}));
