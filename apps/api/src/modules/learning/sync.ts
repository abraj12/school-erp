import { Body, Controller, HttpCode, Inject, Injectable, Post } from '@nestjs/common';
import { syncSchema } from '@erp/contracts';
import type { z } from 'zod';
import type { Db } from '../../common/db.js';
import { AppError } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { AttendanceService } from '../attendance/attendance.service.js';
import { RequirePermission } from '../iam/http/decorators.js';

type In = z.output<typeof syncSchema>;
type Result = { clientId: string; status: 'APPLIED' } | { clientId: string; status: 'REJECTED'; error: { code: string; message: string } };

@Injectable()
export class Sync {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly attendance: AttendanceService,
  ) {}

  /**
   * Replays work queued on a phone while it was offline. Each operation goes through the same service,
   * permission scope and rules as the online screens. An applied operation is remembered by its client
   * id, so a phone that never saw our reply can safely send it again.
   */
  async apply(input: In, auth: AuthContext, actor: Actor): Promise<{ results: Result[] }> {
    const results: Result[] = [];
    for (const op of input.operations) {
      const key = `sync:${op.clientId}`;
      if (await this.db.idempotencyKey.count({ where: { userId: auth.userId, key } })) {
        results.push({ clientId: op.clientId, status: 'APPLIED' });
        continue;
      }
      try {
        const register = await this.attendance.open(op.sectionId, op.date, auth, actor);
        await this.attendance.save(register.id, { records: op.records }, auth, actor);
        await this.attendance.submit(register.id, auth, actor);
        await this.db.idempotencyKey.createMany({
          data: [{ userId: auth.userId, key, requestHash: op.type, responseStatus: 200, responseBody: {}, expiresAt: new Date(Date.now() + 30 * 86_400_000) }],
          skipDuplicates: true,
        });
        results.push({ clientId: op.clientId, status: 'APPLIED' });
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        results.push({ clientId: op.clientId, status: 'REJECTED', error: { code: e.code, message: e.message } });
      }
    }
    return { results };
  }
}

@Controller('sync')
export class SyncController {
  constructor(private readonly sync: Sync) {}

  /** The attendance service applies the caller's own scope to every operation. */
  @RequirePermission('attendance.mark', { scopes: ['ALL', 'ASSIGNED'] })
  @Post('operations')
  @HttpCode(200)
  operations(@Body(new Valid(syncSchema)) b: In, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.sync.apply(b, ctx, actor);
  }
}
