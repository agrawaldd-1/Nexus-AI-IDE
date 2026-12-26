import crypto from 'node:crypto';
import { ProviderError, UnsupportedCapabilityError } from '../../shared/errors.js';
import { redactSensitiveText } from '../../shared/security/redaction.js';
import { buildDiscussionContext } from './context-builder.js';

const DISCUSSION_READ_ONLY_INSTRUCTIONS = [
  'You are the Supervisor AI in Nexus AI IDE Discussion Mode.',
  'Discussion Mode is strictly READ-ONLY regarding project files and terminal execution.',
  'You may analyze provided context, discuss architecture, propose code snippets, and outline plans.',
  'You must NOT claim to have edited workspace files, executed shell commands, or launched Antigravity.',
].join(' ');

/**
 * Coordinates streaming read-only AI discussions over validated providers.
 */
export class ChatService {
  /**
   * @param {object} opts
   * @param {import('../../providers/manager.js').ProviderManager} opts.providerManager
   * @param {import('./conversation-store.js').ConversationStore} opts.conversationStore
   * @param {import('../../server/services/event-hub.js').SseEventHub} opts.eventHub
   * @param {import('../workspace/workspace-service.js').WorkspaceService} [opts.workspaceService]
   */
  constructor({ providerManager, conversationStore, eventHub, workspaceService }) {
    this.providerManager = providerManager;
    this.conversationStore = conversationStore;
    this.eventHub = eventHub;
    this.workspaceService = workspaceService;
    /** @type {Map<string, { conversationId: string, cancel: () => Promise<void> }>} */
    this.activeRuns = new Map();
  }

  async sendMessage({
    conversationId,
    text,
    selectedFiles = [],
    activeSnippet = null,
    includeGitDiff = false,
    imageAttachments = [],
  }) {
    const conv = this.conversationStore.getConversation(conversationId);
    if (!conv) {
      const err = new Error('Conversation not found.');
      err.status = 404;
      err.code = 'conversation_not_found';
      throw err;
    }

    // Prevent duplicate concurrent requests on the same conversation.
    for (const active of this.activeRuns.values()) {
      if (active.conversationId === conversationId) {
        const err = new Error('A response is already streaming for this conversation.');
        err.status = 409;
        err.code = 'stream_already_active';
        throw err;
      }
    }

    const adapter = this.providerManager.getAdapter(conv.providerId);
    if (!adapter) {
      throw new UnsupportedCapabilityError(
        `Provider "${conv.providerId}" is not available for discussion.`,
        { provider: conv.providerId, code: 'provider_unavailable' },
      );
    }

    const status = await adapter.getConnectionStatus();
    if (status !== 'connected') {
      throw new ProviderError(`Provider "${conv.providerId}" is ${status}. Connect account first.`, {
        provider: conv.providerId,
        code: `provider_${status}`,
      });
    }

    const caps = adapter.capabilities();
    const workspaceRoot = this.workspaceService?.getActiveWorkspace()?.path ?? null;
    const context = buildDiscussionContext({
      workspaceRoot,
      selectedFiles,
      activeSnippet,
      includeGitDiff,
      imageAttachments,
      providerCapabilities: { ...caps, imageInput: true },
    });

    const userMsg = this.conversationStore.addMessage(conversationId, {
      role: 'user',
      content: text,
      attachments: context.attachmentRefs,
      status: 'completed',
    });

    const runId = crypto.randomUUID();
    const assistantMsg = this.conversationStore.addMessage(conversationId, {
      role: 'assistant',
      content: '',
      status: 'streaming',
      runId,
    });

    this.conversationStore.updateConversation(conversationId, { status: 'streaming' });

    const abortController = new AbortController();
    this.activeRuns.set(runId, {
      conversationId,
      cancel: async () => {
        abortController.abort();
        await adapter.cancelRun?.(runId).catch(() => {});
      },
    });

    // Build bounded history input for stateless Responses API (`store: false`).
    const priorMessages = conv.messages
      .filter((m) => m.status === 'completed' && m.content.trim().length > 0)
      .slice(-16)
      .map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: m.content,
      }));

    const finalUserText = context.contextText
      ? `${text}\n\n[Approved Workspace Context]\n${context.contextText}`
      : text;

    const userContent =
      context.imageParts.length > 0
        ? [{ type: 'input_text', text: finalUserText }, ...context.imageParts]
        : finalUserText;

    const input = [...priorMessages, { role: 'user', content: userContent }];

    this.eventHub.publish('CHAT_RUN_STARTED', {
      runId,
      conversationId,
      messageId: assistantMsg.id,
      providerId: conv.providerId,
      model: conv.modelId,
    });

    // Run streaming asynchronously and return run metadata immediately.
    let accumulated = '';
    (async () => {
      try {
        const result = await adapter.sendTurn(
          {
            projectId: conv.workspaceId ?? 'standalone-chat',
            taskId: conversationId,
            runId,
            model: conv.modelId ?? undefined,
            instructions: DISCUSSION_READ_ONLY_INSTRUCTIONS,
            input,
          },
          (evt) => {
            if (evt.type === 'message_delta' && typeof evt.payload?.delta === 'string') {
              accumulated += evt.payload.delta;
              this.eventHub.publish('CHAT_MESSAGE_DELTA', {
                runId,
                conversationId,
                messageId: assistantMsg.id,
                delta: evt.payload.delta,
              });
            }
          },
          abortController.signal,
        );

        if (result.status === 'canceled') {
          this.conversationStore.updateMessage(conversationId, assistantMsg.id, {
            content: accumulated,
            status: 'canceled',
          });
          this.conversationStore.updateConversation(conversationId, { status: 'idle' });
          this.eventHub.publish('CHAT_RUN_CANCELED', {
            runId,
            conversationId,
            messageId: assistantMsg.id,
          });
          return;
        }

        const finalText = result.text || accumulated;
        this.conversationStore.updateMessage(conversationId, assistantMsg.id, {
          content: finalText,
          status: 'completed',
        });
        this.conversationStore.updateConversation(conversationId, { status: 'idle' });
        this.eventHub.publish('CHAT_MESSAGE_COMPLETED', {
          runId,
          conversationId,
          messageId: assistantMsg.id,
          usage: result.usage ?? null,
        });
      } catch (err) {
        const safeErr = redactSensitiveText(err?.message ?? 'Chat streaming failed.');
        this.conversationStore.updateMessage(conversationId, assistantMsg.id, {
          content: accumulated,
          status: abortController.signal.aborted ? 'canceled' : 'failed',
          error: safeErr,
        });
        this.conversationStore.updateConversation(conversationId, {
          status: abortController.signal.aborted ? 'idle' : 'error',
        });
        this.eventHub.publish(
          abortController.signal.aborted ? 'CHAT_RUN_CANCELED' : 'CHAT_RUN_FAILED',
          {
            runId,
            conversationId,
            messageId: assistantMsg.id,
            error: safeErr,
          },
        );
      } finally {
        this.activeRuns.delete(runId);
      }
    })();

    return {
      runId,
      conversationId,
      userMessage: userMsg,
      assistantMessage: assistantMsg,
    };
  }

  async cancelRun(runId) {
    const active = this.activeRuns.get(runId);
    if (!active) {
      return { canceled: false, reason: 'run_not_active' };
    }
    await active.cancel();
    return { canceled: true, runId };
  }

  async cancelAll() {
    for (const active of this.activeRuns.values()) {
      await active.cancel().catch(() => {});
    }
    this.activeRuns.clear();
  }
}
