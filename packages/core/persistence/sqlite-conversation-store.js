import crypto from 'node:crypto';
import { redactSensitiveText } from '../../shared/security/redaction.js';

/**
 * Authoritative SQLite-backed conversation & message repository implementing
 * the same interface as legacy ConversationStore.
 */
export class SqliteConversationStore {
  /**
   * @param {import('./database.js').NexusDatabase} db
   */
  constructor(db) {
    this.db = db;
    // Reconcile interrupted streams on startup
    this.db.transaction(() => {
      this.db
        .prepare("UPDATE conversations SET status = 'idle' WHERE status = 'streaming'")
        .run();
      this.db
        .prepare("UPDATE messages SET status = 'interrupted' WHERE status = 'streaming'")
        .run();
    });
  }

  listConversations({ workspaceId, search } = {}) {
    let rows = this.db
      .prepare(
        `SELECT c.*, (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.conversation_id) AS message_count
         FROM conversations c ORDER BY c.updated_at DESC`,
      )
      .all();

    if (workspaceId !== undefined) {
      rows = rows.filter((r) => r.workspace_id === workspaceId);
    }
    if (search) {
      const q = search.toLowerCase();
      rows = rows.filter((r) => r.title.toLowerCase().includes(q));
    }

    return rows.map((r) => ({
      id: r.conversation_id,
      workspaceId: r.workspace_id,
      title: r.title,
      providerId: r.provider_id,
      modelId: r.model_id,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      status: r.status,
      messageCount: r.message_count,
    }));
  }

  getConversation(id) {
    const r = this.db
      .prepare('SELECT * FROM conversations WHERE conversation_id = ?')
      .get(id);
    if (!r) return null;
    const msgs = this.db
      .prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY timestamp ASC')
      .all(id)
      .map((m) => ({
        id: m.message_id,
        conversationId: m.conversation_id,
        role: m.role,
        content: m.content,
        attachments: JSON.parse(m.attachments_json || '[]'),
        timestamp: m.timestamp,
        status: m.status,
        runId: m.run_id,
        error: m.error,
      }));
    return {
      id: r.conversation_id,
      workspaceId: r.workspace_id,
      title: r.title,
      providerId: r.provider_id,
      modelId: r.model_id,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      status: r.status,
      messages: msgs,
    };
  }

  createConversation({ workspaceId = null, title = 'New Project Discussion', providerId = 'chatgpt', modelId = null } = {}) {
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const cleanTitle = String(title || 'New Project Discussion').trim() || 'New Project Discussion';
    this.db
      .prepare(
        `INSERT INTO conversations
         (conversation_id, workspace_id, title, provider_id, model_id, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'idle', ?, ?)`,
      )
      .run(id, workspaceId, cleanTitle, providerId, modelId, now, now);
    return this.getConversation(id);
  }

  updateConversation(id, patch) {
    const existing = this.getConversation(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const title =
      typeof patch.title === 'string' && patch.title.trim()
        ? patch.title.trim().slice(0, 140)
        : existing.title;
    const providerId = patch.providerId ?? existing.providerId;
    const modelId = patch.modelId !== undefined ? patch.modelId : existing.modelId;
    const status = patch.status ?? existing.status;

    this.db
      .prepare(
        `UPDATE conversations
         SET title = ?, provider_id = ?, model_id = ?, status = ?, updated_at = ?
         WHERE conversation_id = ?`,
      )
      .run(title, providerId, modelId, status, now, id);
    return this.getConversation(id);
  }

  deleteConversation(id) {
    const res = this.db
      .prepare('DELETE FROM conversations WHERE conversation_id = ?')
      .run(id);
    return res.changes > 0;
  }

  addMessage(conversationId, msgFields) {
    const conv = this.db
      .prepare('SELECT conversation_id FROM conversations WHERE conversation_id = ?')
      .get(conversationId);
    if (!conv) return null;
    const id = msgFields.id ?? crypto.randomUUID();
    const now = msgFields.timestamp ?? new Date().toISOString();
    const content = redactSensitiveText(String(msgFields.content ?? ''));
    const error = msgFields.error ? redactSensitiveText(String(msgFields.error)) : null;

    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO messages
           (message_id, conversation_id, role, content, attachments_json, status, run_id, error, timestamp)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          conversationId,
          msgFields.role,
          content,
          JSON.stringify(msgFields.attachments ?? []),
          msgFields.status ?? 'completed',
          msgFields.runId ?? null,
          error,
          now,
        );
      this.db
        .prepare('UPDATE conversations SET updated_at = ? WHERE conversation_id = ?')
        .run(now, conversationId);
    });

    return {
      id,
      conversationId,
      role: msgFields.role,
      content,
      attachments: msgFields.attachments ?? [],
      timestamp: now,
      status: msgFields.status ?? 'completed',
      runId: msgFields.runId ?? null,
      error,
    };
  }

  updateMessage(conversationId, messageId, patch) {
    const row = this.db
      .prepare('SELECT * FROM messages WHERE message_id = ? AND conversation_id = ?')
      .get(messageId, conversationId);
    if (!row) return null;
    const content =
      patch.content !== undefined ? redactSensitiveText(String(patch.content)) : row.content;
    const status = patch.status ?? row.status;
    const error =
      patch.error !== undefined
        ? patch.error
          ? redactSensitiveText(String(patch.error))
          : null
        : row.error;
    const now = new Date().toISOString();

    this.db.transaction(() => {
      this.db
        .prepare(
          'UPDATE messages SET content = ?, status = ?, error = ? WHERE message_id = ? AND conversation_id = ?',
        )
        .run(content, status, error, messageId, conversationId);
      this.db
        .prepare('UPDATE conversations SET updated_at = ? WHERE conversation_id = ?')
        .run(now, conversationId);
    });
    return {
      id: messageId,
      conversationId,
      role: row.role,
      content,
      attachments: JSON.parse(row.attachments_json || '[]'),
      timestamp: row.timestamp,
      status,
      runId: row.run_id,
      error,
    };
  }
}
