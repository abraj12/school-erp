import type { CachedBootstrap, OutboxStore, QueuedOp } from './types.js';

/** For tests and previews. The app uses an encrypted database with the same behaviour. */
export class MemoryOutbox implements OutboxStore {
  private ops: QueuedOp[] = [];
  private cache: CachedBootstrap | null = null;

  async add(op: QueuedOp) {
    this.ops.push({ ...op });
  }
  async all() {
    return this.ops.map((o) => ({ ...o }));
  }
  async update(clientUuid: string, patch: Partial<Pick<QueuedOp, 'state' | 'code' | 'message'>>) {
    const op = this.ops.find((o) => o.clientUuid === clientUuid);
    if (op) Object.assign(op, patch);
  }
  async remove(clientUuid: string) {
    this.ops = this.ops.filter((o) => o.clientUuid !== clientUuid);
  }
  async clear() {
    this.ops = [];
    this.cache = null;
  }
  async saveCache(entry: CachedBootstrap | null) {
    this.cache = entry;
  }
  async loadCache() {
    return this.cache;
  }
}
