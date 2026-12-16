import type { Db, Tx } from '../../common/db.js';
import { sha256 } from '../../common/crypto.js';
import { errors } from '../../common/errors.js';
import { Prisma } from '../../generated/prisma/client.js';

/**
 * Runs `work` once per (user, key). The key row is written in the same transaction as the work, so a
 * concurrent retry blocks on the unique index until the first attempt commits and then replays its
 * answer, and a failed attempt leaves no key behind.
 */
export async function idempotent<T extends object>(
  db: Db,
  o: { userId: string; key: string | undefined; request: unknown },
  work: (tx: Tx) => Promise<T>,
): Promise<T> {
  const key = o.key?.trim();
  if (!key || key.length > 200) throw new (await import('../../common/errors.js')).AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header with this request.');
  const requestHash = sha256(JSON.stringify(o.request));
  const replay = async (): Promise<T | null> => {
    const row = await db.idempotencyKey.findUnique({ where: { userId_key: { userId: o.userId, key } } });
    if (!row) return null;
    if (row.requestHash !== requestHash) throw errors.rule('IDEMPOTENCY_KEY_REUSED', 'This request key was already used for something else. Reload and try again.');
    return row.responseBody as unknown as T;
  };
  const earlier = await replay();
  if (earlier) return earlier;
  try {
    return await db.$transaction(
      async (tx) => {
        const row = await tx.idempotencyKey.create({
          data: { userId: o.userId, key, requestHash, responseStatus: 0, responseBody: {}, expiresAt: new Date(Date.now() + 86_400_000) },
        });
        const result = await work(tx);
        await tx.idempotencyKey.update({ where: { id: row.id }, data: { responseStatus: 201, responseBody: result as unknown as Prisma.InputJsonObject } });
        return result;
      },
      { timeout: 30_000, maxWait: 15_000 },
    );
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      const winner = await replay();
      if (winner) return winner;
    }
    throw e;
  }
}
