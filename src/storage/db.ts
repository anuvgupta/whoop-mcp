import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import crypto from 'node:crypto';
import { logger } from '../lib/logger.js';

/**
 * SQLite setup, migrations, and the token + cache data-access layer.
 *
 * Tokens are stored in a single-row table (id = 1 enforced by CHECK). When a
 * TOKEN_ENCRYPTION_KEY is provided, the access/refresh tokens are encrypted at
 * rest with AES-256-GCM.
 */

export interface StoredTokens {
  access_token: string;
  refresh_token: string;
  expires_at: number; // unix seconds
  scope: string;
  updated_at: number; // unix seconds
}

export interface CacheRow {
  id: string;
  start: string;
  end: string;
  is_nap?: number;
  payload: string;
  fetched_at: number;
}

const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS whoop_tokens (
     id INTEGER PRIMARY KEY CHECK (id = 1),
     access_token TEXT NOT NULL,
     refresh_token TEXT NOT NULL,
     expires_at INTEGER NOT NULL,
     scope TEXT NOT NULL,
     updated_at INTEGER NOT NULL
   );`,
  `CREATE TABLE IF NOT EXISTS oauth_state (
     state TEXT PRIMARY KEY,
     created_at INTEGER NOT NULL
   );`,
  `CREATE TABLE IF NOT EXISTS sleep_cache (
     id TEXT PRIMARY KEY,
     start TEXT NOT NULL,
     end TEXT NOT NULL,
     is_nap INTEGER NOT NULL,
     payload TEXT NOT NULL,
     fetched_at INTEGER NOT NULL
   );`,
  `CREATE INDEX IF NOT EXISTS idx_sleep_start ON sleep_cache(start);`,
  `CREATE TABLE IF NOT EXISTS recovery_cache (
     id TEXT PRIMARY KEY,
     start TEXT NOT NULL,
     end TEXT NOT NULL,
     payload TEXT NOT NULL,
     fetched_at INTEGER NOT NULL
   );`,
  `CREATE INDEX IF NOT EXISTS idx_recovery_start ON recovery_cache(start);`,
  `CREATE TABLE IF NOT EXISTS cycle_cache (
     id TEXT PRIMARY KEY,
     start TEXT NOT NULL,
     end TEXT NOT NULL,
     payload TEXT NOT NULL,
     fetched_at INTEGER NOT NULL
   );`,
  `CREATE INDEX IF NOT EXISTS idx_cycle_start ON cycle_cache(start);`,
  `CREATE TABLE IF NOT EXISTS workout_cache (
     id TEXT PRIMARY KEY,
     start TEXT NOT NULL,
     end TEXT NOT NULL,
     payload TEXT NOT NULL,
     fetched_at INTEGER NOT NULL
   );`,
  `CREATE INDEX IF NOT EXISTS idx_workout_start ON workout_cache(start);`,
];

export class Db {
  readonly raw: Database.Database;
  private encKey: Buffer | null;

  constructor(dbPath: string, encryptionKeyBase64?: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.raw = new Database(dbPath);
    this.raw.pragma('journal_mode = WAL');
    this.raw.pragma('foreign_keys = ON');
    this.encKey = encryptionKeyBase64 ? Buffer.from(encryptionKeyBase64, 'base64') : null;
    this.migrate();
  }

  private migrate(): void {
    const tx = this.raw.transaction(() => {
      for (const stmt of MIGRATIONS) this.raw.exec(stmt);
    });
    tx();
    logger.debug('Database migrations applied');
  }

  // ─── Encryption helpers ───────────────────────────────────────────────────

  private encrypt(plaintext: string): string {
    if (!this.encKey) return plaintext;
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.encKey, iv);
    const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `enc:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
  }

  private decrypt(stored: string): string {
    if (!this.encKey || !stored.startsWith('enc:')) return stored;
    const [, ivB64, tagB64, dataB64] = stored.split(':');
    const iv = Buffer.from(ivB64, 'base64');
    const tag = Buffer.from(tagB64, 'base64');
    const data = Buffer.from(dataB64, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.encKey, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  }

  // ─── Tokens ───────────────────────────────────────────────────────────────

  getTokens(): StoredTokens | null {
    const row = this.raw
      .prepare('SELECT access_token, refresh_token, expires_at, scope, updated_at FROM whoop_tokens WHERE id = 1')
      .get() as
      | { access_token: string; refresh_token: string; expires_at: number; scope: string; updated_at: number }
      | undefined;
    if (!row) return null;
    return {
      access_token: this.decrypt(row.access_token),
      refresh_token: this.decrypt(row.refresh_token),
      expires_at: row.expires_at,
      scope: row.scope,
      updated_at: row.updated_at,
    };
  }

  /** Atomically replace the single token row. */
  saveTokens(t: StoredTokens): void {
    this.raw
      .prepare(
        `INSERT INTO whoop_tokens (id, access_token, refresh_token, expires_at, scope, updated_at)
         VALUES (1, @access_token, @refresh_token, @expires_at, @scope, @updated_at)
         ON CONFLICT(id) DO UPDATE SET
           access_token = excluded.access_token,
           refresh_token = excluded.refresh_token,
           expires_at = excluded.expires_at,
           scope = excluded.scope,
           updated_at = excluded.updated_at`,
      )
      .run({
        access_token: this.encrypt(t.access_token),
        refresh_token: this.encrypt(t.refresh_token),
        expires_at: t.expires_at,
        scope: t.scope,
        updated_at: t.updated_at,
      });
  }

  clearTokens(): void {
    this.raw.prepare('DELETE FROM whoop_tokens WHERE id = 1').run();
  }

  // ─── OAuth state ──────────────────────────────────────────────────────────

  saveState(state: string): void {
    this.raw
      .prepare('INSERT OR REPLACE INTO oauth_state (state, created_at) VALUES (?, ?)')
      .run(state, Math.floor(Date.now() / 1000));
  }

  /**
   * Verify and consume a state value. Prunes entries older than 10 minutes.
   * Returns true if the state was present and fresh.
   */
  consumeState(state: string): boolean {
    const nowSec = Math.floor(Date.now() / 1000);
    const tenMinAgo = nowSec - 600;
    this.raw.prepare('DELETE FROM oauth_state WHERE created_at < ?').run(tenMinAgo);
    const row = this.raw
      .prepare('SELECT state, created_at FROM oauth_state WHERE state = ?')
      .get(state) as { state: string; created_at: number } | undefined;
    if (!row) return false;
    this.raw.prepare('DELETE FROM oauth_state WHERE state = ?').run(state);
    return row.created_at >= tenMinAgo;
  }

  // ─── Generic cache access ─────────────────────────────────────────────────

  upsertCache(table: CacheTable, row: CacheRow): void {
    if (table === 'sleep_cache') {
      this.raw
        .prepare(
          `INSERT INTO sleep_cache (id, start, end, is_nap, payload, fetched_at)
           VALUES (@id, @start, @end, @is_nap, @payload, @fetched_at)
           ON CONFLICT(id) DO UPDATE SET
             start=excluded.start, end=excluded.end, is_nap=excluded.is_nap,
             payload=excluded.payload, fetched_at=excluded.fetched_at`,
        )
        .run({ ...row, is_nap: row.is_nap ?? 0 });
    } else {
      this.raw
        .prepare(
          `INSERT INTO ${table} (id, start, end, payload, fetched_at)
           VALUES (@id, @start, @end, @payload, @fetched_at)
           ON CONFLICT(id) DO UPDATE SET
             start=excluded.start, end=excluded.end,
             payload=excluded.payload, fetched_at=excluded.fetched_at`,
        )
        .run({ id: row.id, start: row.start, end: row.end, payload: row.payload, fetched_at: row.fetched_at });
    }
  }

  getCacheById(table: CacheTable, id: string): CacheRow | null {
    const row = this.raw.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as CacheRow | undefined;
    return row ?? null;
  }

  /** Records whose `start` falls within [startIso, endIso], ascending. */
  getCacheRange(table: CacheTable, startIso: string, endIso: string): CacheRow[] {
    return this.raw
      .prepare(`SELECT * FROM ${table} WHERE start >= ? AND start <= ? ORDER BY start ASC`)
      .all(startIso, endIso) as CacheRow[];
  }

  /** Delete cached records whose `start` falls within [startIso, endIso]. */
  clearCacheRange(table: CacheTable, startIso: string, endIso: string): number {
    const info = this.raw
      .prepare(`DELETE FROM ${table} WHERE start >= ? AND start <= ?`)
      .run(startIso, endIso);
    return info.changes;
  }

  close(): void {
    this.raw.close();
  }
}

export type CacheTable = 'sleep_cache' | 'recovery_cache' | 'cycle_cache' | 'workout_cache';
