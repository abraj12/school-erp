import type { MobileBootstrap, SyncResult } from '@erp/contracts';

export interface QueuedOp {
  clientUuid: string;
  type: string;
  payload: unknown;
  /** The phone's own clock, for display. */
  occurredAt: string;
  /** PENDING waits to be sent. REJECTED was refused by the school and is kept until the person has read why. */
  state: 'PENDING' | 'REJECTED';
  code?: string;
  message?: string;
}

/**
 * Where queued work lives. The app gives it an encrypted database; tests use memory.
 * `add` must not resolve until the work is safely stored.
 */
export interface OutboxStore {
  add(op: QueuedOp): Promise<void>;
  /** Everything, oldest first. */
  all(): Promise<QueuedOp[]>;
  update(clientUuid: string, patch: Partial<Pick<QueuedOp, 'state' | 'code' | 'message'>>): Promise<void>;
  remove(clientUuid: string): Promise<void>;
  /** Also forgets the cached school data. */
  clear(): Promise<void>;
  saveCache(entry: CachedBootstrap | null): Promise<void>;
  loadCache(): Promise<CachedBootstrap | null>;
}

export interface CachedBootstrap {
  fetchedAt: string;
  data: MobileBootstrap;
}

export interface Transport {
  /** Throws NetworkError with no signal, SessionRevokedError when the school has signed this phone out. */
  send(ops: Pick<QueuedOp, 'clientUuid' | 'type' | 'payload' | 'occurredAt'>[]): Promise<SyncResult[]>;
}
export interface BootstrapTransport {
  fetchBootstrap(): Promise<MobileBootstrap>;
}

export class NetworkError extends Error {
  constructor() {
    super('No connection to the school.');
  }
}
export class SessionRevokedError extends Error {
  constructor() {
    super('This phone has been signed out by the school.');
  }
}
