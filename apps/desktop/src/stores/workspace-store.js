import { create } from 'zustand';
import { desktopApi } from '../services/desktop-api.js';

export const useWorkspaceStore = create((set, get) => ({
  activeWorkspace: null,
  recentWorkspaces: [],
  openTabs: [],
  activeTabPath: null,
  diffView: null,
  sidebarMode: 'explorer',
  gitStatus: { isGitRepo: false, branch: null, changes: [] },
  cursorPos: { lineNumber: 1, column: 1 },
  pendingClosePrompt: null,
  workspaceError: null,
  treeRefreshTick: 0,

  setSidebarMode: (sidebarMode) => set({ sidebarMode }),
  setCursorPos: (cursorPos) => set({ cursorPos }),
  clearError: () => set({ workspaceError: null }),

  async loadWorkspaceState() {
    if (!desktopApi.isAvailable()) return;
    const state = await desktopApi.workspaceGetState();
    set({
      activeWorkspace: state.activeWorkspace,
      recentWorkspaces: state.recentWorkspaces ?? [],
    });
    if (state.activeWorkspace) {
      await get().refreshGitStatus();
      const tabs = state.tabLayout?.openTabs ?? [];
      for (const relPath of tabs) {
        await get().openFile(relPath, { skipPersist: true }).catch(() => {});
      }
      if (state.tabLayout?.activeTab) {
        set({ activeTabPath: state.tabLayout.activeTab });
      }
    }
  },

  async openWorkspaceDialog() {
    set({ workspaceError: null });
    const res = await desktopApi.workspaceOpenDialog();
    if (res.canceled) return false;
    set({
      activeWorkspace: res.activeWorkspace,
      recentWorkspaces: res.recentWorkspaces ?? [],
      openTabs: [],
      activeTabPath: null,
      diffView: null,
      treeRefreshTick: get().treeRefreshTick + 1,
    });
    await get().refreshGitStatus();
    const tabs = res.tabLayout?.openTabs ?? [];
    for (const relPath of tabs) {
      await get().openFile(relPath, { skipPersist: true }).catch(() => {});
    }
    if (res.tabLayout?.activeTab) {
      set({ activeTabPath: res.tabLayout.activeTab });
    }
    return true;
  },

  async openWorkspaceByPath(dirPath) {
    set({ workspaceError: null });
    try {
      const res = await desktopApi.workspaceOpenPath(dirPath);
      set({
        activeWorkspace: res.activeWorkspace,
        recentWorkspaces: res.recentWorkspaces ?? [],
        openTabs: [],
        activeTabPath: null,
        diffView: null,
        treeRefreshTick: get().treeRefreshTick + 1,
      });
      await get().refreshGitStatus();
      return true;
    } catch (err) {
      set({ workspaceError: err?.message ?? 'Failed to open workspace.' });
      return false;
    }
  },

  async createEmptyProject(folderName) {
    set({ workspaceError: null });
    try {
      const res = await desktopApi.workspaceCreateProject(folderName);
      if (res.canceled) return false;
      set({
        activeWorkspace: res.activeWorkspace,
        recentWorkspaces: res.recentWorkspaces ?? [],
        openTabs: [],
        activeTabPath: null,
        diffView: null,
        treeRefreshTick: get().treeRefreshTick + 1,
      });
      await get().refreshGitStatus();
      return true;
    } catch (err) {
      set({ workspaceError: err?.message ?? 'Failed to create project.' });
      return false;
    }
  },

  async closeWorkspace() {
    await desktopApi.workspaceClose();
    set({
      activeWorkspace: null,
      openTabs: [],
      activeTabPath: null,
      diffView: null,
      gitStatus: { isGitRepo: false, branch: null, changes: [] },
    });
  },

  async persistTabs() {
    const { openTabs, activeTabPath, activeWorkspace } = get();
    if (!activeWorkspace) return;
    await desktopApi.workspaceSaveTabs({
      openTabs: openTabs.map((t) => t.path),
      activeTab: activeTabPath,
    });
  },

  async refreshGitStatus() {
    if (!get().activeWorkspace) return;
    try {
      const gitStatus = await desktopApi.gitGetStatus();
      set({ gitStatus });
    } catch {
      set({ gitStatus: { isGitRepo: false, branch: null, changes: [] } });
    }
  },

  async openFile(relPath, opts = {}) {
    set({ workspaceError: null, diffView: null });
    const existing = get().openTabs.find((t) => t.path === relPath);
    if (existing) {
      set({ activeTabPath: relPath });
      if (!opts.skipPersist) await get().persistTabs();
      return;
    }
    try {
      const file = await desktopApi.fsReadTextFile(relPath);
      const tab = {
        path: file.path,
        name: file.path.split('/').pop(),
        content: file.content,
        savedContent: file.content,
        mtimeMs: file.mtimeMs,
        language: file.language,
        dirty: false,
        conflict: null,
      };
      set((state) => ({
        openTabs: [...state.openTabs, tab],
        activeTabPath: tab.path,
      }));
      if (!opts.skipPersist) await get().persistTabs();
    } catch (err) {
      set({ workspaceError: err?.message ?? `Cannot open ${relPath}` });
    }
  },

  setActiveTab(relPath) {
    set({ activeTabPath: relPath, diffView: null });
    get().persistTabs();
  },

  updateTabContent(relPath, content) {
    set((state) => ({
      openTabs: state.openTabs.map((t) =>
        t.path === relPath
          ? { ...t, content, dirty: content !== t.savedContent }
          : t,
      ),
    }));
  },

  async saveTab(relPath, { force = false } = {}) {
    const tab = get().openTabs.find((t) => t.path === relPath);
    if (!tab) return false;
    try {
      const res = await desktopApi.fsSaveTextFile(tab.path, tab.content, {
        expectedMtimeMs: tab.mtimeMs,
        force,
      });
      if (res.conflict) {
        set((state) => ({
          openTabs: state.openTabs.map((t) =>
            t.path === relPath
              ? {
                  ...t,
                  conflict: {
                    actualMtimeMs: res.actualMtimeMs,
                    diskContent: res.diskContent,
                  },
                }
              : t,
          ),
        }));
        return false;
      }
      set((state) => ({
        openTabs: state.openTabs.map((t) =>
          t.path === relPath
            ? {
                ...t,
                savedContent: t.content,
                mtimeMs: res.mtimeMs,
                dirty: false,
                conflict: null,
              }
            : t,
        ),
      }));
      await get().refreshGitStatus();
      return true;
    } catch (err) {
      set({ workspaceError: err?.message ?? `Failed to save ${relPath}` });
      return false;
    }
  },

  async saveAllTabs() {
    for (const tab of get().openTabs) {
      if (tab.dirty) {
        await get().saveTab(tab.path);
      }
    }
  },

  async reloadTabFromDisk(relPath) {
    try {
      const file = await desktopApi.fsReadTextFile(relPath);
      set((state) => ({
        openTabs: state.openTabs.map((t) =>
          t.path === relPath
            ? {
                ...t,
                content: file.content,
                savedContent: file.content,
                mtimeMs: file.mtimeMs,
                dirty: false,
                conflict: null,
              }
            : t,
        ),
      }));
    } catch (err) {
      set({ workspaceError: err?.message ?? `Failed to reload ${relPath}` });
    }
  },

  requestCloseTab(relPath) {
    const tab = get().openTabs.find((t) => t.path === relPath);
    if (!tab) return;
    if (tab.dirty) {
      set({ pendingClosePrompt: { mode: 'single', targetPath: relPath } });
      return;
    }
    get()._forceCloseTabs([relPath]);
  },

  requestCloseOtherTabs(keepPath) {
    const dirtyOthers = get().openTabs.filter((t) => t.path !== keepPath && t.dirty);
    if (dirtyOthers.length > 0) {
      set({ pendingClosePrompt: { mode: 'others', targetPath: keepPath } });
      return;
    }
    const toClose = get().openTabs.filter((t) => t.path !== keepPath).map((t) => t.path);
    get()._forceCloseTabs(toClose);
  },

  requestCloseAllTabs() {
    const dirtyAny = get().openTabs.some((t) => t.dirty);
    if (dirtyAny) {
      set({ pendingClosePrompt: { mode: 'all', targetPath: null } });
      return;
    }
    get()._forceCloseTabs(get().openTabs.map((t) => t.path));
  },

  _forceCloseTabs(pathsToClose) {
    const closeSet = new Set(pathsToClose);
    set((state) => {
      const remaining = state.openTabs.filter((t) => !closeSet.has(t.path));
      let nextActive = state.activeTabPath;
      if (closeSet.has(nextActive)) {
        nextActive = remaining.length > 0 ? remaining[remaining.length - 1].path : null;
      }
      return { openTabs: remaining, activeTabPath: nextActive, pendingClosePrompt: null };
    });
    get().persistTabs();
  },

  async resolvePendingClose(action) {
    const prompt = get().pendingClosePrompt;
    if (!prompt) return;
    if (action === 'cancel') {
      set({ pendingClosePrompt: null });
      return;
    }
    const targetPaths =
      prompt.mode === 'single'
        ? [prompt.targetPath]
        : prompt.mode === 'others'
          ? get().openTabs.filter((t) => t.path !== prompt.targetPath).map((t) => t.path)
          : get().openTabs.map((t) => t.path);

    if (action === 'save') {
      for (const p of targetPaths) {
        const tab = get().openTabs.find((t) => t.path === p);
        if (tab?.dirty) {
          const ok = await get().saveTab(p);
          if (!ok) {
            set({ pendingClosePrompt: null });
            return;
          }
        }
      }
    }
    get()._forceCloseTabs(targetPaths);
  },

  async openDiff(relPath) {
    try {
      const diff = await desktopApi.gitGetFileDiff(relPath);
      set({ diffView: diff });
    } catch (err) {
      set({ workspaceError: err?.message ?? `Cannot diff ${relPath}` });
    }
  },

  closeDiff: () => set({ diffView: null }),

  async handleWatcherChanges(changes) {
    if (!Array.isArray(changes) || changes.length === 0) return;
    set((state) => ({ treeRefreshTick: state.treeRefreshTick + 1 }));
    await get().refreshGitStatus();

    for (const ch of changes) {
      const openTab = get().openTabs.find((t) => t.path === ch.path);
      if (!openTab) continue;
      if (ch.kind === 'unlink') {
        if (!openTab.dirty) {
          get()._forceCloseTabs([ch.path]);
        } else {
          set((state) => ({
            workspaceError: `File "${ch.path}" was deleted externally while you have unsaved edits.`,
            openTabs: state.openTabs.map((t) =>
              t.path === ch.path
                ? { ...t, conflict: { actualMtimeMs: 0, diskContent: '', deletedExternally: true } }
                : t,
            ),
          }));
        }
      } else if (ch.kind === 'change') {
        if (!openTab.dirty) {
          await get().reloadTabFromDisk(ch.path);
        } else {
          try {
            const disk = await desktopApi.fsReadTextFile(ch.path);
            set((state) => ({
              openTabs: state.openTabs.map((t) =>
                t.path === ch.path
                  ? {
                      ...t,
                      conflict: { actualMtimeMs: disk.mtimeMs, diskContent: disk.content },
                    }
                  : t,
              ),
            }));
          } catch {
            // Ignore read failure during transient write.
          }
        }
      }
    }
  },
}));
