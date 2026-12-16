import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { Redis } from 'ioredis';
import { CLOCK, systemClock } from './clock.js';
import { loadConfig, type Config } from './config.js';
import { FieldCrypto } from './crypto.js';
import { createDb, type Db } from './db.js';
import { CONFIG, DB, REDIS } from './tokens.js';

@Global()
@Module({
  providers: [
    { provide: CONFIG, useFactory: () => loadConfig() },
    { provide: CLOCK, useValue: systemClock },
    { provide: DB, inject: [CONFIG], useFactory: (c: Config) => createDb(c.DATABASE_URL) },
    { provide: REDIS, inject: [CONFIG], useFactory: (c: Config) => new Redis(c.REDIS_URL, { maxRetriesPerRequest: 2 }) },
    { provide: FieldCrypto, inject: [CONFIG], useFactory: (c: Config) => new FieldCrypto(c.FIELD_ENCRYPTION_KEY) },
  ],
  exports: [CONFIG, CLOCK, DB, REDIS, FieldCrypto],
})
export class CoreModule implements OnApplicationShutdown {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async onApplicationShutdown() {
    this.redis.disconnect();
    await this.db.$disconnect();
  }
}
