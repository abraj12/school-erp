import { Controller, Get, Inject, Optional, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { Redis } from 'ioredis';
import type { Db } from '../../../common/db.js';
import { DB, REDIS } from '../../../common/tokens.js';
import { Public } from '../../iam/http/decorators.js';

@Controller('health')
export class HealthController {
  constructor(
    @Optional() @Inject(DB) private readonly db?: Db,
    @Optional() @Inject(REDIS) private readonly redis?: Redis,
  ) {}

  @Public()
  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Public()
  @Get('ready')
  async ready(@Res({ passthrough: true }) res: Response) {
    const probe = (p: Promise<unknown> | undefined) =>
      Promise.race([p ?? Promise.reject(new Error('missing')), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 2000).unref())])
        .then(() => 'ok' as const, () => 'down' as const);
    const [database, cache] = await Promise.all([probe(this.db ? this.db.$queryRaw`SELECT 1` : undefined), probe(this.redis?.ping())]);
    const ok = database === 'ok' && cache === 'ok';
    if (!ok) res.status(503);
    return { status: ok ? 'ok' : 'degraded', checks: { database, cache } };
  }
}
