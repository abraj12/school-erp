import { Controller, Get, Inject, Query } from '@nestjs/common';
import { auditQuerySchema } from '@erp/contracts';
import type { z } from 'zod';
import type { Db } from '../../../common/db.js';
import { DB } from '../../../common/tokens.js';
import { Valid } from '../../../common/zod.js';
import { RequirePermission } from '../../iam/http/decorators.js';

@Controller()
export class AuditController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @RequirePermission('audit.read')
  @Get('audit-events')
  async list(@Query(new Valid(auditQuerySchema)) q: z.output<typeof auditQuerySchema>) {
    const rows = await this.db.auditEvent.findMany({
      where: {
        ...(q.cursor ? { seq: { lt: BigInt(q.cursor) } } : {}),
        ...(q.action ? { action: q.action } : {}),
        ...(q.entityType ? { entityType: q.entityType } : {}),
        ...(q.entityId ? { entityId: q.entityId } : {}),
        ...(q.actorUserId ? { actorUserId: q.actorUserId } : {}),
      },
      orderBy: { seq: 'desc' },
      take: q.limit + 1,
      select: { id: true, seq: true, occurredAt: true, actorUserId: true, actorKind: true, action: true, entityType: true, entityId: true, before: true, after: true, reason: true, requestId: true },
    });
    const items = rows.slice(0, q.limit).map((r) => ({ ...r, seq: r.seq.toString() }));
    return { items, nextCursor: rows.length > q.limit ? items.at(-1)!.seq : null };
  }

  @RequirePermission('audit.read')
  @Get('audit/integrity')
  async integrity() {
    const [row] = await this.db.$queryRaw<{ seq: bigint | null }[]>`SELECT audit_chain_first_break() AS seq`;
    const seq = row?.seq ?? null;
    return { intact: seq === null, firstBrokenSeq: seq === null ? null : seq.toString() };
  }
}
