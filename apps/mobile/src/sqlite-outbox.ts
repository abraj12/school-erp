import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import * as SQLite from 'expo-sqlite';
import type { CachedBootstrap, OutboxStore, QueuedOp } from '@erp/mobile-sync';

const DB_NAME = 'school-offline.db';
const KEY_NAME = 'offline-db-key';

/** The database cannot be encrypted in this build, so nothing is stored: `PRAGMA key` would do nothing and say nothing. */
export class EncryptionUnavailable extends Error {
  constructor() {
    super('This build of the app cannot keep school data safely on the phone.');
  }
}

type Row = { client_uuid: string; type: string; payload: string; occurred_at: string; state: 'PENDING' | 'REJECTED'; code: string | null; message: string | null };

/** The phone's own copy of queued work and school data: encrypted with a key made on this phone and kept in its secure store. */
export class SqliteOutbox implements OutboxStore {
  private constructor(private readonly db: SQLite.SQLiteDatabase) {}

  static async open(): Promise<SqliteOutbox> {
    let key = await SecureStore.getItemAsync(KEY_NAME);
    if (!key) {
      key = Array.from(await Crypto.getRandomBytesAsync(32), (b) => b.toString(16).padStart(2, '0')).join('');
      await SecureStore.setItemAsync(KEY_NAME, key);
    }
    const db = await SQLite.openDatabaseAsync(DB_NAME);
    const cipher = await db.getFirstAsync<{ cipher_version: string }>('PRAGMA cipher_version');
    if (!cipher) {
      await db.closeAsync();
      await SQLite.deleteDatabaseAsync(DB_NAME);
      throw new EncryptionUnavailable();
    }
    await db.execAsync(`PRAGMA key = '${key}'`);
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS outbox_ops (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        client_uuid TEXT NOT NULL UNIQUE,
        type TEXT NOT NULL,
        payload TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        state TEXT NOT NULL,
        code TEXT,
        message TEXT
      );
      CREATE TABLE IF NOT EXISTS cached_bootstrap (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        fetched_at TEXT NOT NULL,
        data TEXT NOT NULL
      );
    `);
    return new SqliteOutbox(db);
  }

  async add(op: QueuedOp) {
    await this.db.runAsync('INSERT INTO outbox_ops (client_uuid, type, payload, occurred_at, state) VALUES (?, ?, ?, ?, ?)', op.clientUuid, op.type, JSON.stringify(op.payload), op.occurredAt, op.state);
  }
  async all(): Promise<QueuedOp[]> {
    const rows = await this.db.getAllAsync<Row>('SELECT client_uuid, type, payload, occurred_at, state, code, message FROM outbox_ops ORDER BY seq');
    return rows.map((r) => ({ clientUuid: r.client_uuid, type: r.type, payload: JSON.parse(r.payload) as unknown, occurredAt: r.occurred_at, state: r.state, ...(r.code ? { code: r.code } : {}), ...(r.message ? { message: r.message } : {}) }));
  }
  async update(clientUuid: string, patch: Partial<Pick<QueuedOp, 'state' | 'code' | 'message'>>) {
    await this.db.runAsync('UPDATE outbox_ops SET state = COALESCE(?, state), code = COALESCE(?, code), message = COALESCE(?, message) WHERE client_uuid = ?', patch.state ?? null, patch.code ?? null, patch.message ?? null, clientUuid);
  }
  async remove(clientUuid: string) {
    await this.db.runAsync('DELETE FROM outbox_ops WHERE client_uuid = ?', clientUuid);
  }
  async clear() {
    await this.db.execAsync('DELETE FROM outbox_ops; DELETE FROM cached_bootstrap;');
  }
  async saveCache(entry: CachedBootstrap | null) {
    if (!entry) await this.db.runAsync('DELETE FROM cached_bootstrap');
    else await this.db.runAsync('INSERT OR REPLACE INTO cached_bootstrap (id, fetched_at, data) VALUES (1, ?, ?)', entry.fetchedAt, JSON.stringify(entry.data));
  }
  async loadCache(): Promise<CachedBootstrap | null> {
    const r = await this.db.getFirstAsync<{ fetched_at: string; data: string }>('SELECT fetched_at, data FROM cached_bootstrap WHERE id = 1');
    return r ? { fetchedAt: r.fetched_at, data: JSON.parse(r.data) as CachedBootstrap['data'] } : null;
  }

  /** Sign-out: forget the key and delete the file, not only the rows. */
  async destroy() {
    await this.db.closeAsync();
    await SQLite.deleteDatabaseAsync(DB_NAME);
    await SecureStore.deleteItemAsync(KEY_NAME);
  }
}
