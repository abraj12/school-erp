import type { Tx } from '../../common/db.js';
import type { Actor } from '../../common/request-context.js';
import type { Prisma } from '../../generated/prisma/client.js';

export interface AuditEntry {
  action: string;
  entityType: string;
  entityId: string;
  before?: object | null;
  after?: object | null;
  reason?: string;
}

const SECRET_KEY = /password|secret|token|hash|otp|recovery|accountnumber|nationalid/i;

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return value.toString();
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) ? '[redacted]' : redact(v)]),
    );
  }
  return value;
}

/** Writes in the caller's transaction: the change and its audit record commit or fail together. */
export async function audit(tx: Tx, actor: Actor, entry: AuditEntry): Promise<void> {
  const json = (v: object | null | undefined) => (v ? { value: redact(v) as Prisma.InputJsonValue } : null);
  const before = json(entry.before);
  const after = json(entry.after);
  await tx.auditEvent.create({
    data: {
      actorUserId: actor.userId,
      actorKind: actor.userId ? 'USER' : 'SYSTEM',
      ip: actor.ip,
      requestId: actor.requestId,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      ...(before ? { before: before.value } : {}),
      ...(after ? { after: after.value } : {}),
      ...(entry.reason ? { reason: entry.reason } : {}),
    },
  });
}
