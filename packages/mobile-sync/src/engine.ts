import type { SyncResult } from '@erp/contracts';
import { NetworkError, SessionRevokedError, type BootstrapTransport, type CachedBootstrap, type OutboxStore, type QueuedOp, type Transport } from './types.js';

export interface FlushResult {
  applied: number;
  rejected: number;
  /** Still waiting to be sent. */
  remaining: number;
  /** The school could not be reached: try again later. */
  offline?: boolean;
  /** The school has signed this phone out and everything on it was wiped. */
  revoked?: boolean;
}

export interface EngineOptions {
  store: OutboxStore;
  newId: () => string;
  now: () => Date;
  /** The most the school takes in one go. */
  batchSize?: number;
}

/**
 * Keeps work done with no signal and sends it when there is one. An operation leaves the phone only
 * when the school has said it has it (applied, already had it, or refused), so a lost reply, a crash
 * or a restart never loses anything: the same operation, with the same id, is simply sent again.
 */
export class SyncEngine {
  private readonly store: OutboxStore;
  private readonly batch: number;
  private inFlight: Promise<FlushResult> | null = null;

  constructor(private readonly o: EngineOptions) {
    this.store = o.store;
    this.batch = Math.min(o.batchSize ?? 100, 100);
  }

  async enqueue(type: string, payload: unknown): Promise<QueuedOp> {
    const op: QueuedOp = { clientUuid: this.o.newId(), type, payload, occurredAt: this.o.now().toISOString(), state: 'PENDING' };
    await this.store.add(op);
    return op;
  }

  pending() {
    return this.store.all().then((all) => all.filter((x) => x.state === 'PENDING'));
  }
  needsAttention() {
    return this.store.all().then((all) => all.filter((x) => x.state === 'REJECTED'));
  }
  async counts() {
    return { pending: (await this.pending()).length, needsAttention: (await this.needsAttention()).length };
  }
  dismiss(clientUuid: string) {
    return this.store.remove(clientUuid);
  }

  /** Two calls at once share one run, so nothing is sent twice at the same moment. */
  flush(transport: Transport): Promise<FlushResult> {
    this.inFlight ??= this.run(transport).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async run(transport: Transport): Promise<FlushResult> {
    const out: FlushResult = { applied: 0, rejected: 0, remaining: 0 };
    for (;;) {
      const batch = (await this.pending()).slice(0, this.batch);
      if (batch.length === 0) break;
      let results: SyncResult[];
      try {
        results = await transport.send(batch.map(({ clientUuid, type, payload, occurredAt }) => ({ clientUuid, type, payload, occurredAt })));
      } catch (e) {
        if (e instanceof SessionRevokedError) {
          await this.store.clear();
          return { ...out, remaining: 0, revoked: true };
        }
        if (e instanceof NetworkError) {
          out.offline = true;
          break;
        }
        throw e;
      }
      const byId = new Map(results.map((r) => [r.clientUuid, r]));
      let moved = 0;
      for (const op of batch) {
        const r = byId.get(op.clientUuid);
        if (!r) continue; // not answered: still waiting, sent again next time
        if (r.status === 'APPLIED' || r.status === 'DUPLICATE') {
          await this.store.remove(op.clientUuid);
          out.applied++;
          moved++;
        } else if (r.status === 'REJECTED') {
          await this.store.update(op.clientUuid, { state: 'REJECTED', code: r.code ?? 'REJECTED', message: r.message ?? 'The school refused this.' });
          out.rejected++;
          moved++;
        }
        // RETRY: the school could not try it just now. It stays waiting.
      }
      if (moved === 0) break; // nothing moved: do not spin
    }
    out.remaining = (await this.pending()).length;
    return out;
  }

  /** Fetches the school's current data for offline use. A failed fetch keeps the old copy. */
  async refresh(transport: BootstrapTransport): Promise<{ offline?: boolean; revoked?: boolean }> {
    try {
      const data = await transport.fetchBootstrap();
      await this.store.saveCache({ fetchedAt: this.o.now().toISOString(), data });
      return {};
    } catch (e) {
      if (e instanceof SessionRevokedError) {
        await this.store.clear();
        return { revoked: true };
      }
      if (e instanceof NetworkError) return { offline: true };
      throw e;
    }
  }

  cached(): Promise<CachedBootstrap | null> {
    return this.store.loadCache();
  }

  /** Signing out with work still waiting needs the person to agree, because it would be lost. */
  async signOut(o: { discardUnsynced?: boolean } = {}): Promise<{ done: boolean; unsynced: number }> {
    const unsynced = (await this.store.all()).length;
    if (unsynced > 0 && !o.discardUnsynced) return { done: false, unsynced };
    await this.store.clear();
    return { done: true, unsynced };
  }
}
