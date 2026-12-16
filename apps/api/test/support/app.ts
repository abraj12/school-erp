import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import { Redis } from 'ioredis';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import { CLOCK, type Clock } from '../../src/common/clock.js';
import { DB } from '../../src/common/tokens.js';
import type { Db } from '../../src/common/db.js';
import { MESSENGER, CaptureMessenger } from '../../src/modules/iam/infra/messenger.js';
import { SCANNER, type Scanner } from '../../src/modules/files/infra/scanner.js';
import { syncSystemRoles } from '../../src/modules/iam/application/roles.seed.js';

export class TestClock implements Clock {
  private offsetMs = 0;
  now() {
    return new Date(Date.now() + this.offsetMs);
  }
  advanceMinutes(m: number) {
    this.offsetMs += m * 60_000;
  }
  reset() {
    this.offsetMs = 0;
  }
}

/** Stands in for ClamAV: flags the standard EICAR test string. */
export class TestScanner implements Scanner {
  available = true;
  async scan(bytes: Buffer) {
    if (!this.available) throw new Error('scanner unavailable');
    return bytes.includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE') ? ('INFECTED' as const) : ('CLEAN' as const);
  }
}

export const PASSWORD = 'correct horse battery';
export const ORIGIN = 'http://localhost:3000';

export interface Ctx {
  app: INestApplication;
  db: Db;
  clock: TestClock;
  mail: CaptureMessenger;
  scanner: TestScanner;
  http: () => ReturnType<typeof request>;
  reset(): Promise<void>;
  close(): Promise<void>;
  createUser(identifier: string, roles?: string[], over?: { phone?: string; status?: 'ACTIVE' | 'INVITED' | 'DISABLED' }): Promise<{ id: string; personId: string }>;
}

export async function startApp(): Promise<Ctx> {
  process.env.NODE_ENV = 'test';
  process.env.APP_ORIGIN = ORIGIN;
  process.env.FIELD_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  const clock = new TestClock();
  const mail = new CaptureMessenger();
  const scanner = new TestScanner();
  const mod = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CLOCK).useValue(clock)
    .overrideProvider(MESSENGER).useValue(mail)
    .overrideProvider(SCANNER).useValue(scanner)
    .compile();
  const app = mod.createNestApplication({ rawBody: true });
  configureApp(app);
  await app.init();
  const db = app.get<Db>(DB);
  const redis = new Redis(process.env.REDIS_URL!);
  const hash = await argon2.hash(PASSWORD);
  const reset = async () => {
    clock.reset();
    mail.sent.length = 0;
    await redis.flushall();
    const owner = new pg.Client({ connectionString: process.env.TEST_OWNER_DATABASE_URL });
    await owner.connect();
    const { rows } = await owner.query<{ t: string }>(
      `SELECT string_agg(format('%I', relname), ',') AS t FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p')
         AND NOT relispartition AND relname <> '_prisma_migrations'`,
    );
    await owner.query(`TRUNCATE ${rows[0]!.t} CASCADE`);
    await owner.end();
    await syncSystemRoles(db);
  };
  return {
    app, db, clock, mail, scanner, reset,
    http: () => request(app.getHttpServer()),
    close: async () => {
      redis.disconnect();
      await app.close();
    },
    createUser: async (identifier, roles = [], over = {}) => {
      const person = await db.person.create({
        data: {
          firstName: identifier.split('@')[0]!,
          email: identifier.includes('@') ? identifier : null,
          primaryPhone: over.phone ?? null,
        },
      });
      const user = await db.user.create({
        data: { personId: person.id, loginIdentifier: identifier, passwordHash: hash, status: over.status ?? 'ACTIVE' },
      });
      for (const key of roles) {
        const role = await db.role.findUniqueOrThrow({ where: { key } });
        await db.userRole.create({ data: { userId: user.id, roleId: role.id, validFrom: new Date('2020-01-01') } });
      }
      return { id: user.id, personId: person.id };
    },
  };
}

/** A signed-in web client: keeps the cookie and sends the CSRF token and Origin. */
export async function signIn(ctx: Ctx, identifier: string) {
  const res = await ctx.http().post('/api/v1/auth/login').set('Origin', ORIGIN)
    .send({ identifier, password: PASSWORD, client: 'web' });
  if (res.status !== 200 || res.body.status !== 'SIGNED_IN') {
    throw new Error(`sign-in failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return client(ctx, res);
}

export function client(ctx: Ctx, res: request.Response) {
  const cookie = ([] as string[]).concat(res.headers['set-cookie'] ?? []).map((c) => c.split(';')[0]).join('; ');
  const csrf = res.body.csrfToken as string;
  const wrap = (method: 'get' | 'post' | 'put' | 'patch' | 'delete') => (path: string) =>
    ctx.http()[method](`/api/v1${path}`).set('Cookie', cookie).set('Origin', ORIGIN).set('X-CSRF-Token', csrf);
  return { cookie, csrf, get: wrap('get'), post: wrap('post'), put: wrap('put'), patch: wrap('patch'), delete: wrap('delete') };
}
export type Client = ReturnType<typeof client>;
