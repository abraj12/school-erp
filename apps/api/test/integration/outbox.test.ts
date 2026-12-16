import { Queue } from 'bullmq';
import { createDb, type Db } from '../../src/common/db.js';
import { emit, OutboxRelay } from '../../src/modules/platform/events/outbox.js';

let db: Db;
let queue: Queue;
const event = (type: string) => ({
  type,
  aggregateType: 'test',
  aggregateId: '01900000-0000-7000-8000-000000000001',
  payload: { n: 1 },
});

beforeAll(() => {
  db = createDb(process.env.DATABASE_URL!);
  const url = new URL(process.env.REDIS_URL!);
  queue = new Queue('events-test', { connection: { host: url.hostname, port: Number(url.port) } });
});
afterAll(async () => {
  await queue.close();
  await db.$disconnect();
});
beforeEach(async () => {
  await db.outboxEvent.deleteMany();
  await queue.obliterate({ force: true });
});

test('a committed event is published to the queue once', async () => {
  await db.$transaction((tx) => emit(tx, event('student.created')));
  const relay = new OutboxRelay(db, queue);
  expect(await relay.drain()).toBe(1);
  expect(await relay.drain()).toBe(0);
  const jobs = await queue.getJobs(['waiting', 'prioritized']);
  expect(jobs.map((j) => j.name)).toEqual(['student.created']);
});

test('an event from a rolled-back transaction is never published', async () => {
  await expect(
    db.$transaction(async (tx) => {
      await emit(tx, event('invoice.issued'));
      throw new Error('business rule failed');
    }),
  ).rejects.toThrow('business rule failed');
  expect(await new OutboxRelay(db, queue).drain()).toBe(0);
});

test('if the queue is unreachable the event stays unpublished for retry', async () => {
  await db.$transaction((tx) => emit(tx, event('payment.captured')));
  const broken = {
    add: () => Promise.reject(new Error('redis down')),
  } as unknown as Queue;
  await expect(new OutboxRelay(db, broken).drain()).rejects.toThrow('redis down');
  expect(await new OutboxRelay(db, queue).drain()).toBe(1);
});
