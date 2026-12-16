import type { Queue } from 'bullmq';
import type { Db, Tx } from '../../../common/db.js';
import type { Prisma } from '../../../generated/prisma/client.js';

export interface DomainEvent {
  type: string;
  aggregateType: string;
  aggregateId: string;
  /** Ids and codes only. Job payloads must not carry personal data. */
  payload: Prisma.InputJsonObject;
}

/** Records an event in the caller's transaction, so it exists only if the business write commits. */
export async function emit(tx: Tx, event: DomainEvent): Promise<void> {
  await tx.outboxEvent.create({ data: event });
}

export class OutboxRelay {
  constructor(
    private readonly db: Db,
    private readonly queue: Pick<Queue, 'add'>,
  ) {}

  async drain(batchSize = 100): Promise<number> {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        { id: string; type: string; aggregate_type: string; aggregate_id: string; payload: unknown }[]
      >`SELECT id, type, aggregate_type, aggregate_id, payload FROM outbox_events
        WHERE published_at IS NULL ORDER BY created_at
        LIMIT ${batchSize} FOR UPDATE SKIP LOCKED`;
      for (const row of rows) {
        // jobId = event id: a crash between add and commit republishes the same job, not a new one.
        await this.queue.add(
          row.type,
          { aggregateType: row.aggregate_type, aggregateId: row.aggregate_id, payload: row.payload },
          {
            jobId: row.id,
            attempts: 6,
            backoff: { type: 'exponential', delay: 2000 },
            removeOnComplete: { age: 86_400 },
          },
        );
      }
      if (rows.length > 0) {
        await tx.outboxEvent.updateMany({
          where: { id: { in: rows.map((r) => r.id) } },
          data: { publishedAt: new Date() },
        });
      }
      return rows.length;
    });
  }
}
