import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ProviderManager } from '../../packages/providers/manager.js';
import { ConversationStore } from '../../packages/core/chat/conversation-store.js';
import { buildDiscussionContext } from '../../packages/core/chat/context-builder.js';
import { ChatService } from '../../packages/core/chat/chat-service.js';
import { SseEventHub } from '../../packages/server/services/event-hub.js';
import { MockProviderAdapter } from '../../packages/providers/mock/index.js';

function createFakeChatGptAdapter({ connected = true, failNext = false, delayMs = 20 } = {}) {
  return {
    id: 'chatgpt',
    capabilities() {
      return {
        discussion: true,
        streamingText: true,
        codeImplementation: false,
        imageInput: true,
      };
    },
    async getConnectionStatus() {
      return connected ? 'connected' : 'disconnected';
    },
    async listModels() {
      return [
        { id: 'gpt-5.2-codex', name: 'GPT-5.2 Codex' },
        { id: 'gpt-5', name: 'GPT-5' },
      ];
    },
    async connect() {
      return { status: 'connected' };
    },
    async disconnect() {
      return { status: 'disconnected' };
    },
    async sendTurn(req, onEvent, abortSignal) {
      if (failNext) {
        throw new Error('simulated provider failure');
      }
      await new Promise((r) => setTimeout(r, delayMs));
      if (abortSignal?.aborted) {
        return { runId: req.runId, status: 'canceled', text: '' };
      }
      onEvent?.({ type: 'message_delta', payload: { delta: 'Hello ' } });
      await new Promise((r) => setTimeout(r, delayMs));
      if (abortSignal?.aborted) {
        return { runId: req.runId, status: 'canceled', text: 'Hello ' };
      }
      const tail = `world (${String(req.input?.at(-1)?.content ?? '').slice(0, 12)})`;
      onEvent?.({ type: 'message_delta', payload: { delta: tail } });
      return {
        runId: req.runId,
        status: 'completed',
        text: `Hello ${tail}`,
        usage: { outputTokens: 12 },
      };
    },
  };
}

describe('Phase 5: ProviderManager, ConversationStore, ContextBuilder & ChatService', () => {
  it('ProviderManager reports capabilities accurately and marks Gemini/Claude unavailable', async () => {
    const manager = new ProviderManager({
      chatgpt: createFakeChatGptAdapter({ connected: true }),
      antigravity: {
        exePath: 'C:\\mock\\agy.exe',
        version: '1.6.4',
        capabilities() {
          return { codeImplementation: true, discussion: false };
        },
        async getConnectionStatus() {
          return 'connected';
        },
        async getUsage() {
          return { rawSummary: 'Quota OK' };
        },
      },
      mock: new MockProviderAdapter({ provider: 'mock', roles: ['supervisor'] }),
    });

    const statuses = await manager.getAllProviderStatuses({ includeAgyUsage: true });
    const byId = Object.fromEntries(statuses.map((s) => [s.id, s]));

    expect(byId.chatgpt.connectionStatus).toBe('connected');
    expect(byId.chatgpt.capabilities.discussion).toBe(true);
    expect(byId.chatgpt.capabilities.streamingText).toBe(true);
    expect(byId.chatgpt.capabilities.codeImplementation).toBe(false);

    expect(byId.antigravity.connectionStatus).toBe('connected');
    expect(byId.antigravity.role).toBe('fixed_developer');
    expect(byId.antigravity.usage.rawSummary).toBe('Quota OK');

    expect(byId.gemini.connectionStatus).toBe('unavailable');
    expect(byId.claude.connectionStatus).toBe('unavailable');

    const models = await manager.listModels('chatgpt');
    expect(models.map((m) => m.id)).toContain('gpt-5.2-codex');

    await expect(manager.listModels('gemini')).rejects.toThrow(/not yet validated/i);
  });

  it('ConversationStore persists CRUD operations and marks interrupted streaming messages on reload', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-conv-test-'));
    try {
      const store1 = new ConversationStore(tempDir);

      const conv = store1.createConversation({
        title: 'Architecture Review',
        providerId: 'chatgpt',
        modelId: 'gpt-5',
      });
      store1.addMessage(conv.id, { role: 'user', content: 'Hi', status: 'completed' });
      const assistant = store1.addMessage(conv.id, {
        role: 'assistant',
        content: 'Partial...',
        status: 'streaming',
      });
      store1.updateConversation(conv.id, { status: 'streaming' });

      // Reload from disk simulating restart after unexpected shutdown
      const store2 = new ConversationStore(tempDir);
      const recovered = store2.getConversation(conv.id);
      expect(recovered.status).toBe('idle');
      const recoveredMsg = recovered.messages.find((m) => m.id === assistant.id);
      expect(recoveredMsg.status).toBe('interrupted');

      store2.updateConversation(conv.id, { title: 'Renamed Review' });
      expect(store2.getConversation(conv.id).title).toBe('Renamed Review');

      expect(store2.deleteConversation(conv.id)).toBe(true);
      expect(store2.getConversation(conv.id)).toBeNull();
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('buildDiscussionContext rejects sensitive files, binaries, traversal, and unsupported image types', async () => {
    const wsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-ctx-test-'));
    try {
      await fs.writeFile(path.join(wsDir, 'app.js'), 'export const x = 1;\n', 'utf8');
      await fs.writeFile(path.join(wsDir, '.env'), 'SECRET=12345\n', 'utf8');
      await fs.writeFile(path.join(wsDir, 'bin.dat'), Buffer.from([0x00, 0x01, 0x02, 0x00]));

      const okCtx = buildDiscussionContext({
        workspaceRoot: wsDir,
        selectedFiles: ['app.js'],
      });
      expect(okCtx.attachmentRefs).toHaveLength(1);
      expect(okCtx.contextText).toContain('export const x = 1;');

      expect(() =>
        buildDiscussionContext({ workspaceRoot: wsDir, selectedFiles: ['.env'] }),
      ).toThrow(/restricted|sensitive/i);

      expect(() =>
        buildDiscussionContext({ workspaceRoot: wsDir, selectedFiles: ['../outside.txt'] }),
      ).toThrow(/outside|traversal/i);

      expect(() =>
        buildDiscussionContext({ workspaceRoot: wsDir, selectedFiles: ['bin.dat'] }),
      ).toThrow(/binary/i);

      expect(() =>
        buildDiscussionContext({
          workspaceRoot: null,
          imageAttachments: [{ name: 'bad.svg', mimeType: 'image/svg+xml', dataUrl: 'data:image/svg+xml;base64,AA==' }],
          providerCapabilities: { imageInput: true },
        }),
      ).toThrow(/unsupported image/i);

      expect(() =>
        buildDiscussionContext({
          workspaceRoot: null,
          imageAttachments: [{ name: 'ok.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AA==' }],
          providerCapabilities: { imageInput: false },
        }),
      ).toThrow(/does not support image/i);
    } finally {
      await fs.rm(wsDir, { recursive: true, force: true });
    }
  });

  it('ChatService streams deltas, prevents duplicate concurrent runs, and supports cancellation', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-chat-svc-'));
    const store = new ConversationStore(tempDir);
    try {
      const events = [];
      const eventHub = {
        publish(type, payload) {
          events.push({ type, payload });
        },
      };

      const manager = new ProviderManager({
        chatgpt: createFakeChatGptAdapter({ connected: true, delayMs: 30 }),
      });

      const chatService = new ChatService({
        providerManager: manager,
        conversationStore: store,
        eventHub,
      });

      const conv = store.createConversation({ title: 'Test Stream', providerId: 'chatgpt' });
      const started = await chatService.sendMessage({
        conversationId: conv.id,
        text: 'Explain architecture',
      });
      expect(started.runId).toBeTruthy();

      // Duplicate concurrent stream on same conversation returns 409 conflict
      await expect(
        chatService.sendMessage({ conversationId: conv.id, text: 'Second prompt' }),
      ).rejects.toThrow(/already streaming/i);

      // Wait for completion
      await new Promise((r) => setTimeout(r, 150));
      const updated = store.getConversation(conv.id);
      const lastMsg = updated.messages.at(-1);
      expect(lastMsg.status).toBe('completed');
      expect(lastMsg.content).toContain('Hello world');
      expect(events.some((e) => e.type === 'CHAT_MESSAGE_DELTA')).toBe(true);
      expect(events.some((e) => e.type === 'CHAT_MESSAGE_COMPLETED')).toBe(true);

      // Test cancellation
      const started2 = await chatService.sendMessage({
        conversationId: conv.id,
        text: 'Cancel me',
      });
      const canceled = await chatService.cancelRun(started2.runId);
      expect(canceled.canceled).toBe(true);
      await new Promise((r) => setTimeout(r, 80));
      const afterCancel = store.getConversation(conv.id).messages.at(-1);
      expect(afterCancel.status).toBe('canceled');
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
});
