import { create } from 'zustand';
import { desktopApi } from '../services/desktop-api.js';

export const useChatStore = create((set, get) => ({
  conversations: [],
  activeConversation: null,
  searchQuery: '',
  modelsByProvider: {},
  modelsLoading: false,
  modelsError: null,
  selectedFiles: [],
  includeActiveFile: true,
  includeGitDiff: false,
  imageAttachments: [],
  activeRunId: null,
  sending: false,
  error: null,
  lastSendPayload: null,

  loadConversations: async (workspaceId) => {
    try {
      const { searchQuery } = get();
      const query = {};
      if (workspaceId) query.workspaceId = workspaceId;
      if (searchQuery.trim()) query.search = searchQuery.trim();
      const res = await desktopApi.listConversations(query);
      const list = res?.conversations ?? [];
      set({ conversations: list, error: null });
      const current = get().activeConversation;
      if (current && list.some((c) => c.id === current.id)) {
        const full = await desktopApi.getConversation(current.id);
        set({ activeConversation: full?.conversation ?? current });
      }
    } catch (err) {
      set({ error: err?.message ?? 'Failed to load conversations.' });
    }
  },

  setSearchQuery: (searchQuery) => set({ searchQuery }),

  selectConversation: async (id) => {
    if (!id) {
      set({ activeConversation: null });
      return;
    }
    try {
      const res = await desktopApi.getConversation(id);
      set({ activeConversation: res?.conversation ?? null, error: null });
    } catch (err) {
      set({ error: err?.message ?? 'Failed to open conversation.' });
    }
  },

  createConversation: async ({ workspaceId = null, title = 'New Discussion', providerId = 'chatgpt', modelId = null } = {}) => {
    try {
      const res = await desktopApi.createConversation({ workspaceId, title, providerId, modelId });
      const created = res?.conversation;
      if (created) {
        set((state) => ({
          conversations: [created, ...state.conversations],
          activeConversation: created,
          error: null,
        }));
      }
      return created;
    } catch (err) {
      set({ error: err?.message ?? 'Failed to create conversation.' });
      return null;
    }
  },

  renameConversation: async (id, title) => {
    try {
      const res = await desktopApi.updateConversation(id, { title });
      const updated = res?.conversation;
      if (!updated) return;
      set((state) => ({
        conversations: state.conversations.map((c) => (c.id === id ? { ...c, title: updated.title, updatedAt: updated.updatedAt } : c)),
        activeConversation: state.activeConversation?.id === id ? updated : state.activeConversation,
      }));
    } catch (err) {
      set({ error: err?.message ?? 'Failed to rename conversation.' });
    }
  },

  updateConversationModel: async (id, patch) => {
    try {
      const res = await desktopApi.updateConversation(id, patch);
      const updated = res?.conversation;
      if (!updated) return;
      set((state) => ({
        conversations: state.conversations.map((c) =>
          c.id === id ? { ...c, providerId: updated.providerId, modelId: updated.modelId, updatedAt: updated.updatedAt } : c,
        ),
        activeConversation: state.activeConversation?.id === id ? updated : state.activeConversation,
        error: null,
      }));
    } catch (err) {
      set({ error: err?.message ?? 'Failed to update provider/model.' });
    }
  },

  deleteConversation: async (id) => {
    try {
      await desktopApi.deleteConversation(id);
      set((state) => ({
        conversations: state.conversations.filter((c) => c.id !== id),
        activeConversation: state.activeConversation?.id === id ? null : state.activeConversation,
      }));
    } catch (err) {
      set({ error: err?.message ?? 'Failed to delete conversation.' });
    }
  },

  loadModels: async (providerId) => {
    if (!providerId) return [];
    set({ modelsLoading: true, modelsError: null });
    try {
      const res = await desktopApi.listProviderModels(providerId);
      const models = res?.models ?? [];
      set((state) => ({
        modelsByProvider: { ...state.modelsByProvider, [providerId]: models },
        modelsLoading: false,
      }));
      return models;
    } catch (err) {
      set({
        modelsLoading: false,
        modelsError: err?.message ?? `Failed to discover models for ${providerId}.`,
      });
      return [];
    }
  },

  toggleSelectedFile: (relPath) =>
    set((state) => {
      const exists = state.selectedFiles.includes(relPath);
      return {
        selectedFiles: exists
          ? state.selectedFiles.filter((p) => p !== relPath)
          : [...state.selectedFiles, relPath],
      };
    }),

  removeSelectedFile: (relPath) =>
    set((state) => ({
      selectedFiles: state.selectedFiles.filter((p) => p !== relPath),
    })),

  setIncludeActiveFile: (includeActiveFile) => set({ includeActiveFile }),
  setIncludeGitDiff: (includeGitDiff) => set({ includeGitDiff }),

  addImageAttachment: (attachment) =>
    set((state) => ({
      imageAttachments: [...state.imageAttachments, attachment].slice(0, 4),
    })),

  removeImageAttachment: (index) =>
    set((state) => ({
      imageAttachments: state.imageAttachments.filter((_, idx) => idx !== index),
    })),

  clearAttachments: () => set({ imageAttachments: [] }),

  sendMessage: async (text, { activeTabPath = null, activeSnippet = null } = {}) => {
    const conv = get().activeConversation;
    if (!conv || !text.trim() || get().sending) return null;

    const { selectedFiles, includeActiveFile, includeGitDiff, imageAttachments } = get();
    const filesSet = new Set(selectedFiles);
    if (includeActiveFile && activeTabPath) {
      filesSet.add(activeTabPath);
    }

    const payload = {
      text: text.trim(),
      selectedFiles: [...filesSet],
      activeSnippet: activeSnippet || undefined,
      includeGitDiff,
      imageAttachments,
    };

    set({ sending: true, error: null, lastSendPayload: payload });
    try {
      const res = await desktopApi.sendChatMessage(conv.id, payload);
      set((state) => {
        const current = state.activeConversation;
        if (!current || current.id !== conv.id) return { sending: false };
        return {
          activeRunId: res.runId,
          imageAttachments: [],
          activeConversation: {
            ...current,
            status: 'streaming',
            messages: [...current.messages, res.userMessage, res.assistantMessage],
          },
        };
      });
      return res;
    } catch (err) {
      set({
        sending: false,
        activeRunId: null,
        error: err?.message ?? 'Failed to send message.',
      });
      return null;
    }
  },

  cancelActiveRun: async () => {
    const runId = get().activeRunId;
    if (!runId) return;
    try {
      await desktopApi.cancelChatRun(runId);
    } catch (err) {
      set({ error: err?.message ?? 'Failed to cancel active response.' });
    }
  },

  handleSseEvent: (evt) => {
    if (!evt?.type || !evt?.payload) return;
    const { type, payload } = evt;

    if (type === 'CHAT_RUN_STARTED') {
      set({ activeRunId: payload.runId, sending: true });
      return;
    }

    if (type === 'CHAT_MESSAGE_DELTA') {
      set((state) => {
        const conv = state.activeConversation;
        if (!conv || conv.id !== payload.conversationId) return {};
        return {
          activeConversation: {
            ...conv,
            messages: conv.messages.map((m) =>
              m.id === payload.messageId
                ? { ...m, content: `${m.content || ''}${payload.delta || ''}`, status: 'streaming' }
                : m,
            ),
          },
        };
      });
      return;
    }

    if (type === 'CHAT_MESSAGE_COMPLETED') {
      set((state) => {
        const conv = state.activeConversation;
        if (!conv || conv.id !== payload.conversationId) {
          return { sending: false, activeRunId: null };
        }
        return {
          sending: false,
          activeRunId: null,
          activeConversation: {
            ...conv,
            status: 'idle',
            messages: conv.messages.map((m) =>
              m.id === payload.messageId
                ? { ...m, content: payload.content ?? m.content, status: 'completed' }
                : m,
            ),
          },
        };
      });
      return;
    }

    if (type === 'CHAT_RUN_CANCELED') {
      set((state) => {
        const conv = state.activeConversation;
        if (!conv || conv.id !== payload.conversationId) {
          return { sending: false, activeRunId: null };
        }
        return {
          sending: false,
          activeRunId: null,
          activeConversation: {
            ...conv,
            status: 'idle',
            messages: conv.messages.map((m) =>
              m.id === payload.messageId ? { ...m, status: 'canceled' } : m,
            ),
          },
        };
      });
      return;
    }

    if (type === 'CHAT_RUN_FAILED') {
      set((state) => {
        const conv = state.activeConversation;
        const errMsg = payload.error || 'Provider request failed.';
        if (!conv || conv.id !== payload.conversationId) {
          return { sending: false, activeRunId: null, error: errMsg };
        }
        return {
          sending: false,
          activeRunId: null,
          error: errMsg,
          activeConversation: {
            ...conv,
            status: 'idle',
            messages: conv.messages.map((m) =>
              m.id === payload.messageId ? { ...m, status: 'failed', error: errMsg } : m,
            ),
          },
        };
      });
    }
  },
}));
