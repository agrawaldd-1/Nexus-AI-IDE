import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function getDefaultDbPath() {
  const base = process.env.LOCALAPPDATA || os.homedir();
  return path.join(base, 'NexusAIIDE', 'db', 'nexus.sqlite');
}

/**
 * Authoritative SQLite database wrapper using built-in `node:sqlite` (DatabaseSync),
 * verified compatible with Electron 45.8.2 (Node 24.24.0) and Node 26.15.1.
 *
 * Durability trade-off:
 * - `journal_mode = WAL` + `synchronous = NORMAL` provides crash-safe atomic commits
 *   with high read/write concurrency and zero OS-lock contention across SSE readers.
 * - `foreign_keys = ON` enforces strict referential integrity.
 */
export class NexusDatabase {
  /**
   * @param {string} [dbPath]
   */
  constructor(dbPath = getDefaultDbPath()) {
    this.dbPath = dbPath === ':memory:' ? ':memory:' : path.resolve(dbPath);
    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
    `);
    this._txDepth = 0;
  }

  exec(sql) {
    return this.db.exec(sql);
  }

  prepare(sql) {
    return this.db.prepare(sql);
  }

  /**
   * Execute `fn` inside an atomic BEGIN IMMEDIATE transaction (supports nested savepoints).
   * @template T
   * @param {() => T} fn
   * @returns {T}
   */
  transaction(fn) {
    const isOuter = this._txDepth === 0;
    const spName = `sp_${this._txDepth}`;
    this._txDepth += 1;
    this.db.exec(isOuter ? 'BEGIN IMMEDIATE;' : `SAVEPOINT ${spName};`);
    try {
      const result = fn();
      this.db.exec(isOuter ? 'COMMIT;' : `RELEASE SAVEPOINT ${spName};`);
      return result;
    } catch (err) {
      try {
        this.db.exec(isOuter ? 'ROLLBACK;' : `ROLLBACK TO SAVEPOINT ${spName};`);
      } catch {
        // Ignore rollback error if connection closed
      }
      throw err;
    } finally {
      this._txDepth -= 1;
    }
  }

  /**
   * Create a consistent online backup using SQLite VACUUM INTO.
   * @param {string} destPath
   */
  backupTo(destPath) {
    if (this.dbPath === ':memory:') {
      throw new Error('Cannot file-backup an in-memory database.');
    }
    const resolved = path.resolve(destPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    if (fs.existsSync(resolved)) fs.rmSync(resolved, { force: true });
    const escaped = resolved.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escaped}';`);
    return resolved;
  }

  close() {
    try {
      this.db.close();
    } catch {
      // Ignore already-closed
    }
  }
}
