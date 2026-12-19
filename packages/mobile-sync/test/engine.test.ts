/** The part of the phone app that decides what is kept, what is sent, and what is never lost. Runs here against a memory store; the app plugs in its encrypted database. */
import { backoffMs, MemoryOutbox, NetworkError, SessionRevokedError, SyncEngine, type Transport } from '../src/index.js';
import type { SyncResult } from '@erp/contracts';

let n = 0;
const ids = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const NOW = new Date('2026-12-19T09:00:00.000Z');

/** A school that answers as told; records what it was sent. */
function school(answer: (op: { clientUuid: string; type: string }) => Omit<SyncResult, 'clientUuid'> = () => ({ status: 'APPLIED' })) {
  const received: string[][] = [];
  const t: Transport & { received: string[][]; down: boolean; revoked: boolean } = {
    received,
    down: false,
    revoked: false,
    async send(ops) {
      if (t.down) throw new NetworkError();
      if (t.revoked) throw new SessionRevokedError();
      received.push(ops.map((o) => o.clientUuid));
      return ops.map((o) => ({ clientUuid: o.clientUuid, ...answer(o) }));
    },
  };
  return t;
}
const make = (opts: { batch?: number } = {}) => {
  const store = new MemoryOutbox();
  const engine = new SyncEngine({ store, newId: ids, now: () => NOW, ...(opts.batch ? { batchSize: opts.batch } : {}) });
  return { store, engine };
};
const mark = { sectionId: 'a' };

beforeEach(() => { n = 0; });

describe('queueing work', () => {
  test('saved on the phone first, with its own id and the phone’s time', async () => {
    const { engine, store } = make();
    const op = await engine.enqueue('ATTENDANCE_REGISTER', mark);
    expect(op).toMatchObject({ type: 'ATTENDANCE_REGISTER', payload: mark, occurredAt: NOW.toISOString(), state: 'PENDING' });
    expect(await store.all()).toHaveLength(1);
  });

  test('the number waiting is always known', async () => {
    const { engine } = make();
    await engine.enqueue('MEAL_SERVED', {});
    await engine.enqueue('MEAL_SERVED', {});
    expect(await engine.counts()).toEqual({ pending: 2, needsAttention: 0 });
  });
});

describe('sending', () => {
  test('what the school applied is removed, in the order it was queued', async () => {
    const { engine, store } = make();
    const a = await engine.enqueue('MEAL_SERVED', { n: 1 });
    const b = await engine.enqueue('MEAL_SERVED', { n: 2 });
    const t = school();
    const r = await engine.flush(t);
    expect(t.received).toEqual([[a.clientUuid, b.clientUuid]]);
    expect(r).toMatchObject({ applied: 2, rejected: 0, remaining: 0 });
    expect(await store.all()).toEqual([]);
  });

  test('a duplicate answer also clears it: the school already had it', async () => {
    const { engine, store } = make();
    await engine.enqueue('MEAL_SERVED', {});
    await engine.flush(school(() => ({ status: 'DUPLICATE' })));
    expect(await store.all()).toEqual([]);
  });

  test('a refused one is kept with the reason, shown as needing attention, and does not block the others', async () => {
    const { engine, store } = make();
    const bad = await engine.enqueue('ATTENDANCE_REGISTER', {});
    const good = await engine.enqueue('MEAL_SERVED', {});
    const r = await engine.flush(school((o) => (o.type === 'ATTENDANCE_REGISTER' ? { status: 'REJECTED', code: 'ALREADY_SUBMITTED', message: 'Send a correction.' } : { status: 'APPLIED' })));
    expect(r).toMatchObject({ applied: 1, rejected: 1 });
    expect(await engine.counts()).toEqual({ pending: 0, needsAttention: 1 });
    expect((await engine.needsAttention())[0]).toMatchObject({ clientUuid: bad.clientUuid, code: 'ALREADY_SUBMITTED', message: 'Send a correction.' });
    expect((await store.all()).map((o) => o.clientUuid)).toEqual([bad.clientUuid]);
    expect(good.clientUuid).not.toBe(bad.clientUuid);
  });

  test('a refused one is never sent again by itself', async () => {
    const { engine } = make();
    await engine.enqueue('ATTENDANCE_REGISTER', {});
    await engine.flush(school(() => ({ status: 'REJECTED', code: 'X', message: 'no' })));
    const t = school();
    await engine.flush(t);
    expect(t.received).toEqual([]);
  });

  test('the person can drop a refused one once they have read why', async () => {
    const { engine } = make();
    const op = await engine.enqueue('ATTENDANCE_REGISTER', {});
    await engine.flush(school(() => ({ status: 'REJECTED', code: 'X', message: 'no' })));
    await engine.dismiss(op.clientUuid);
    expect(await engine.counts()).toEqual({ pending: 0, needsAttention: 0 });
  });

  test('batches are no bigger than the school accepts', async () => {
    const { engine } = make({ batch: 2 });
    for (let i = 0; i < 5; i++) await engine.enqueue('MEAL_SERVED', { i });
    const t = school();
    await engine.flush(t);
    expect(t.received.map((b) => b.length)).toEqual([2, 2, 1]);
  });
});

describe('when things go wrong, nothing is lost', () => {
  test('no signal: everything stays queued and the engine says it will try later', async () => {
    const { engine, store } = make();
    await engine.enqueue('MEAL_SERVED', {});
    const t = school();
    t.down = true;
    const r = await engine.flush(t);
    expect(r).toMatchObject({ applied: 0, remaining: 1, offline: true });
    expect(await store.all()).toHaveLength(1);
  });

  test('the same operation is sent again with the same id after a lost reply', async () => {
    const { engine } = make();
    const op = await engine.enqueue('MEAL_SERVED', {});
    const lost = school();
    lost.send = async (ops) => { lost.received.push(ops.map((o) => o.clientUuid)); throw new NetworkError(); };
    await engine.flush(lost);
    const ok = school();
    await engine.flush(ok);
    expect(ok.received).toEqual([[op.clientUuid]]);
    expect(lost.received).toEqual([[op.clientUuid]]);
  });

  test('"try again" from the school keeps it waiting, not refused', async () => {
    const { engine } = make();
    await engine.enqueue('MEAL_SERVED', {});
    const r = await engine.flush(school(() => ({ status: 'RETRY', code: 'SERVER_ERROR' })));
    expect(r).toMatchObject({ applied: 0, rejected: 0, remaining: 1 });
    expect(await engine.counts()).toEqual({ pending: 1, needsAttention: 0 });
  });

  test('an answer that leaves one out does not drop it', async () => {
    const { engine } = make();
    await engine.enqueue('MEAL_SERVED', {});
    const second = await engine.enqueue('MEAL_SERVED', {});
    const t = school();
    let calls = 0;
    t.send = async (ops) => (++calls === 1 ? [{ clientUuid: ops[0]!.clientUuid, status: 'APPLIED' }] : []);
    await engine.flush(t);
    expect((await engine.pending()).map((o) => o.clientUuid)).toEqual([second.clientUuid]);
  });

  test('flushing twice at once sends once', async () => {
    const { engine } = make();
    await engine.enqueue('MEAL_SERVED', {});
    const t = school();
    await Promise.all([engine.flush(t), engine.flush(t)]);
    expect(t.received).toHaveLength(1);
  });

  test('a restart finds the queue as it was', async () => {
    const store = new MemoryOutbox();
    const first = new SyncEngine({ store, newId: ids, now: () => NOW });
    const op = await first.enqueue('MEAL_SERVED', {});
    const second = new SyncEngine({ store, newId: ids, now: () => NOW });
    expect((await second.pending()).map((o) => o.clientUuid)).toEqual([op.clientUuid]);
  });
});

describe('signing out and revoked phones', () => {
  test('signing out with work waiting is blocked until the person agrees', async () => {
    const { engine, store } = make();
    await engine.enqueue('MEAL_SERVED', {});
    expect(await engine.signOut()).toEqual({ done: false, unsynced: 1 });
    expect(await store.all()).toHaveLength(1);
    expect(await engine.signOut({ discardUnsynced: true })).toEqual({ done: true, unsynced: 1 });
    expect(await store.all()).toEqual([]);
  });

  test('signing out with nothing waiting just clears the phone', async () => {
    const { engine } = make();
    expect(await engine.signOut()).toEqual({ done: true, unsynced: 0 });
  });

  test('a revoked phone is wiped, including what it had not sent', async () => {
    const { engine, store } = make();
    await engine.enqueue('MEAL_SERVED', {});
    const t = school();
    t.revoked = true;
    const r = await engine.flush(t);
    expect(r.revoked).toBe(true);
    expect(await store.all()).toEqual([]);
  });
});

describe('waiting before trying again', () => {
  test('grows each time, never past five minutes, and is spread out so phones do not all return at once', () => {
    const fixed = (v: number) => () => v;
    expect(backoffMs(0, fixed(1))).toBe(2_000);
    expect(backoffMs(1, fixed(1))).toBe(4_000);
    expect(backoffMs(3, fixed(1))).toBe(16_000);
    expect(backoffMs(30, fixed(1))).toBe(300_000);
    expect(backoffMs(3, fixed(0))).toBeLessThan(backoffMs(3, fixed(1)));
    expect(backoffMs(3, fixed(0))).toBeGreaterThanOrEqual(0);
  });
});

describe('the copy of school data kept for offline use', () => {
  test('is kept with the time it was fetched, so the app can say how old it is', async () => {
    const { engine } = make();
    const t = school();
    const data = { serverTime: NOW.toISOString(), sections: [{ id: 'a' }] };
    await engine.refresh({ ...t, fetchBootstrap: async () => data as never });
    expect((await engine.cached())!.data).toEqual(data);
    expect((await engine.cached())!.fetchedAt).toBe(NOW.toISOString());
  });

  test('a failed fetch keeps the old copy', async () => {
    const { engine } = make();
    const t = school();
    await engine.refresh({ ...t, fetchBootstrap: async () => ({ serverTime: 'x' }) as never });
    await expect(engine.refresh({ ...t, fetchBootstrap: async () => { throw new NetworkError(); } })).resolves.toMatchObject({ offline: true });
    expect((await engine.cached())!.data).toEqual({ serverTime: 'x' });
  });

  test('signing out wipes it', async () => {
    const { engine } = make();
    const t = school();
    await engine.refresh({ ...t, fetchBootstrap: async () => ({ serverTime: 'x' }) as never });
    await engine.signOut();
    expect(await engine.cached()).toBeNull();
  });
});
