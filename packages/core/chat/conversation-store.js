import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { redactSensitiveText } from '../../shared/security/redaction.js';

export const CONVERSATION_SCHEMA_VERSION = 1;

export const ChatAttachmentRefSchema = z.object({
  kind: z.enum(['file', 'snippet', 'diff', 'image']),
  name: z.string().min(1),
  path: z.string().optional(),
  sizeBytes: z.number().nonnegative().optional(),
});

export const ChatMessageSchema = z.object({
  id: z.string().min(1),
  conversationId: z.string().min(1),
  role: z.enum(['user', 'assistant', 'system']),
  content: z.string(),
  attachments: z.array(ChatAttachmentRefSchema).default([]),
  timestamp: z.string().min(1),
  status: z.enum(['streaming', 'completed', 'canceled', 'interrupted', 'failed']),
  runId: z.string().nullable().default(null),
  error: z.string().nullable().default(null),
});

export const ConversationSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().nullable().default(null),
  title: z.string().min(1),
  providerId: z.enum(['chatgpt', 'gemini', 'claude', 'mock']),
  modelId: z.string().nullable().default(null),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  status: z.enum(['idle', 'streaming', 'error']).default('idle'),
  messages: z.array(ChatMessageSchema).default([]),
});

const StoreFileSchema = z.object({
  schemaVersion: z.literal(CONVERSATION_SCHEMA_VERSION),
  conversations: z.array(ConversationSchema).default([]),
});

export function getDefaultConversationsDir() {
  if (process.env.LOCALAPPDATA) {
    return path.join(process.env.LOCALAPPDATA, 'NexusAIIDE', 'conversations');
  }
  return path.join(os.homedir(), '.nexus-ai-ide', 'conversations');
}

/**
 * Local versioned conversation persistence (separate from auth storage).
 * Designed for clean SQLite migration in Phase 7.
 */
export class ConversationStore {
  /**
   * @param {string} [storeDir]
   */
  constructor(storeDir = getDefaultConversationsDir()) {
    this.storeDir = path.resolve(storeDir);
    fs.mkdirSync(this.storeDir, { recursive: true });
    this.filePath = path.join(this.storeDir, 'conversations.json');
    this.conversations = this._loadAndReconcile();
  }

  _loadAndReconcile() {
    if (!fs.existsSync(this.filePath)) {
      this._persist([]);
      return [];
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      const parsed = StoreFileSchema.parse(raw);
      let modified = false;
      for (const conv of parsed.conversations) {
        if (conv.status === 'streaming') {
          conv.status = 'idle';
          modified = true;
        }
        for (const msg of conv.messages) {
          if (msg.status === 'streaming') {
            msg.status = 'interrupted';
            modified = true;
          }
        }
      }
      if (modified) {
        this._persist(parsed.conversations);
      }
      return parsed.conversations;
    } catch {
      const backup = `${this.filePath}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(this.filePath, backup);
      } catch {
        // Ignore.
      }
      this._persist([]);
      return [];
    }
  }

  _persist(list = this.conversations) {
    const payload = StoreFileSchema.parse({
      schemaVersion: CONVERSATION_SCHEMA_VERSION,
      conversations: list,
    });
    const tmp = `${this.filePath}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  listConversations({ workspaceId, search } = {}) {
    return this.conversations
      .filter((c) => (workspaceId !== undefined ? c.workspaceId === workspaceId : true))
      .filter((c) => (search ? c.title.toLowerCase().includes(search.toLowerCase()) : true))
      .map((c) => ({
        id: c.id,
        workspaceId: c.workspaceId,
        title: c.title,
        providerId: c.providerId,
        modelId: c.modelId,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        status: c.status,
        messageCount: c.messages.length,
      }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getConversation(id) {
    const found = this.conversations.find((c) => c.id === id);
    return found ? structuredClone(found) : null;
  }

  createConversation({ workspaceId = null, title = 'New Project Discussion', providerId = 'chatgpt', modelId = null } = {}) {
    const now = new Date().toISOString();
    const conv = ConversationSchema.parse({
      id: crypto.randomUUID(),
      workspaceId,
      title: title.trim() || 'New Project Discussion',
      providerId,
      modelId,
      createdAt: now,
      updatedAt: now,
      status: 'idle',
      messages: [],
    });
    this.conversations.unshift(conv);
    this._persist();
    return structuredClone(conv);
  }

  updateConversation(id, patch) {
    const conv = this.conversations.find((c) => c.id === id);
    if (!conv) return null;
    if (typeof patch.title === 'string' && patch.title.trim()) {
      conv.title = patch.title.trim().slice(0, 140);
    }
    if (patch.providerId) conv.providerId = patch.providerId;
    if (patch.modelId !== undefined) conv.modelId = patch.modelId;
    if (patch.status) conv.status = patch.status;
    conv.updatedAt = new Date().toISOString();
    this._persist();
    return structuredClone(conv);
  }

  deleteConversation(id) {
    const before = this.conversations.length;
    this.conversations = this.conversations.filter((c) => c.id !== id);
    if (this.conversations.length === before) return false;
    this._persist();
    return true;
  }

  addMessage(conversationId, msgFields) {
    const conv = this.conversations.find((c) => c.id === conversationId);
    if (!conv) return null;
    const msg = ChatMessageSchema.parse({
      id: msgFields.id ?? crypto.randomUUID(),
      conversationId,
      role: msgFields.role,
      content: redactSensitiveText(String(msgFields.content ?? '')),
      attachments: msgFields.attachments ?? [],
      timestamp: msgFields.timestamp ?? new Date().toISOString(),
      status: msgFields.status ?? 'completed',
      runId: msgFields.runId ?? null,
      error: msgFields.error ? redactSensitiveText(String(msgFields.error)) : null,
    });
    conv.messages.push(msg);
    conv.updatedAt = new Date().toISOString();
    this._persist();
    return structuredClone(msg);
  }

  updateMessage(conversationId, messageId, patch) {
    const conv = this.conversations.find((c) => c.id === conversationId);
    if (!conv) return null;
    const msg = conv.messages.find((m) => m.id === messageId);
    if (!msg) return null;
    if (patch.content !== undefined) msg.content = redactSensitiveText(String(patch.content));
    if (patch.status !== undefined) msg.status = patch.status;
    if (patch.error !== undefined) {
      msg.error = patch.error ? redactSensitiveText(String(patch.error)) : null;
    }
    conv.updatedAt = new Date().toISOString();
    this._persist();
    return structuredClone(msg);
  }
}
