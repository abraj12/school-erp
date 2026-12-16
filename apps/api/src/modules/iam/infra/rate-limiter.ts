import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { CLOCK, type Clock } from '../../../common/clock.js';
import { errors } from '../../../common/errors.js';
import { REDIS } from '../../../common/tokens.js';

@Injectable()
export class RateLimiter {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Counts this attempt atomically and throws 429 if it is over the limit for the sliding window. */
  async hit(key: string, limit: number, windowMinutes: number): Promise<void> {
    const now = this.clock.now().getTime();
    const windowMs = windowMinutes * 60_000;
    const k = `rl:${key}`;
    const res = await this.redis
      .multi()
      .zremrangebyscore(k, 0, now - windowMs)
      .zadd(k, now, randomUUID())
      .zcard(k)
      .pexpire(k, windowMs)
      .exec();
    if (Number(res?.[2]?.[1]) > limit) throw errors.rateLimited();
  }

  async clear(key: string): Promise<void> {
    await this.redis.del(`rl:${key}`);
  }
}
