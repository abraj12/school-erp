import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Put } from '@nestjs/common';
import {
  backupRunSchema, integrationProviderSchema, integrationUpdateSchema, schoolProfileSchema,
  sequenceUpdateSchema, settingValueSchema, type SchoolProfileInput,
} from '@erp/contracts';
import { Resend } from 'resend';
import type { z } from 'zod';
import type { Config } from '../../../common/config.js';
import { sha256 } from '../../../common/crypto.js';
import type { Db } from '../../../common/db.js';
import { AppError, errors } from '../../../common/errors.js';
import { CurrentActor, Req, type Actor, type AppRequest } from '../../../common/request-context.js';
import { CONFIG, DB } from '../../../common/tokens.js';
import { Valid } from '../../../common/zod.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { audit } from '../../audit/index.js';
import { Public, RequirePermission } from '../../iam/http/decorators.js';
import { DEFAULT_SEQUENCES } from '../application/numbering.js';
import { isSettingKey, SETTINGS } from '../application/settings.js';
import { emit } from '../events/outbox.js';

const PROFILE_ID = '00000000-0000-7000-8000-000000000001';
const SECRET_LIKE = /key|secret|password|token|credential/i;

@Controller()
export class PlatformController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  @RequirePermission('school.read')
  @Get('school-profile')
  async profile() {
    return { profile: await this.db.schoolProfile.findUnique({ where: { id: PROFILE_ID } }) };
  }

  @RequirePermission('school.manage')
  @Put('school-profile')
  async saveProfile(@Body(new Valid(schoolProfileSchema)) body: SchoolProfileInput, @CurrentActor() actor: Actor) {
    const { updatedAt, ...fields } = body;
    const data = {
      ...fields,
      affiliationNo: fields.affiliationNo ?? null,
      udiseCode: fields.udiseCode ?? null,
      website: fields.website ?? null,
      address: fields.address as Prisma.InputJsonObject,
      updatedBy: actor.userId,
    };
    return this.db.$transaction(async (tx) => {
      const before = await tx.schoolProfile.findUnique({ where: { id: PROFILE_ID } });
      let profile;
      if (!before) {
        profile = await tx.schoolProfile.create({ data: { ...data, createdBy: actor.userId } });
      } else {
        const r = updatedAt
          ? await tx.schoolProfile.updateMany({ where: { id: PROFILE_ID, updatedAt: new Date(updatedAt) }, data: { ...data, updatedAt: new Date() } })
          : { count: 0 };
        if (r.count === 0) throw errors.conflict('STALE_RECORD', 'Someone else changed this since you opened it. Reload and try again.');
        profile = await tx.schoolProfile.findUniqueOrThrow({ where: { id: PROFILE_ID } });
      }
      await audit(tx, actor, { action: before ? 'school_profile.updated' : 'school_profile.created', entityType: 'school_profile', entityId: PROFILE_ID, before, after: profile });
      return { profile };
    });
  }

  @RequirePermission('settings.read')
  @Get('settings')
  async settings() {
    const stored = new Map((await this.db.setting.findMany()).map((s) => [s.key, s.value]));
    const items = Object.entries(SETTINGS).map(([key, def]) => ({
      key, category: def.category, value: stored.get(key) ?? def.default, isDefault: !stored.has(key),
    }));
    return { items, nextCursor: null };
  }

  @RequirePermission('settings.manage')
  @Put('settings/:key')
  async saveSetting(@Param('key') key: string, @Body(new Valid(settingValueSchema)) body: { value?: unknown }, @CurrentActor() actor: Actor) {
    if (!isSettingKey(key)) throw errors.notFound();
    const def = SETTINGS[key];
    const parsed = def.schema.safeParse(body.value);
    if (!parsed.success) throw errors.rule('SETTING_OUT_OF_RANGE', 'That value is outside what this setting allows.', parsed.error.issues.map((i) => i.message));
    return this.db.$transaction(async (tx) => {
      const before = await tx.setting.findUnique({ where: { key } });
      const row = await tx.setting.upsert({
        where: { key },
        create: { key, category: def.category, value: parsed.data, createdBy: actor.userId },
        update: { value: parsed.data, updatedBy: actor.userId },
      });
      await audit(tx, actor, { action: 'setting.changed', entityType: 'setting', entityId: row.id, before: { key, value: before?.value ?? def.default }, after: { key, value: parsed.data } });
      return { key, value: parsed.data };
    });
  }

  @RequirePermission('numbering.manage')
  @Get('number-sequences')
  async sequences() {
    const stored = new Map((await this.db.numberSequence.findMany()).map((s) => [s.key, s]));
    const items = Object.entries(DEFAULT_SEQUENCES).map(([key, def]) => ({
      key, pattern: stored.get(key)?.prefixPattern ?? def.pattern, nextValue: Number(stored.get(key)?.nextValue ?? 1), resetPolicy: def.reset,
    }));
    return { items, nextCursor: null };
  }

  @RequirePermission('numbering.manage')
  @Put('number-sequences/:key')
  async raiseSequence(@Param('key') key: string, @Body(new Valid(sequenceUpdateSchema)) body: z.infer<typeof sequenceUpdateSchema>, @CurrentActor() actor: Actor) {
    if (!Object.hasOwn(DEFAULT_SEQUENCES, key)) throw errors.notFound();
    return this.db.$transaction(async (tx) => {
      const before = await tx.numberSequence.findUnique({ where: { key } });
      const r = await tx.numberSequence.updateMany({ where: { key, nextValue: { lte: body.nextValue } }, data: { nextValue: body.nextValue } });
      let id = before?.id;
      if (!before) {
        const def = DEFAULT_SEQUENCES[key]!;
        id = (await tx.numberSequence.create({ data: { key, prefixPattern: def.pattern, resetPolicy: def.reset, nextValue: body.nextValue } })).id;
      } else if (r.count === 0) {
        throw errors.rule('SEQUENCE_CANNOT_DECREASE', 'The next number can only be raised. Lowering it could issue the same number twice.');
      }
      await audit(tx, actor, { action: 'number_sequence.raised', entityType: 'number_sequence', entityId: id!, before: { nextValue: Number(before?.nextValue ?? 1) }, after: { nextValue: body.nextValue } });
      return { key, nextValue: body.nextValue };
    });
  }

  @RequirePermission('integrations.read')
  @Get('integrations')
  async integrations() {
    return { items: await this.db.integration.findMany({ orderBy: { provider: 'asc' } }), nextCursor: null };
  }

  @RequirePermission('integrations.manage')
  @Put('integrations/:provider')
  async saveIntegration(
    @Param('provider', new Valid(integrationProviderSchema)) provider: z.infer<typeof integrationProviderSchema>,
    @Body(new Valid(integrationUpdateSchema)) body: z.infer<typeof integrationUpdateSchema>,
    @CurrentActor() actor: Actor,
  ) {
    if (Object.keys(body.config).some((k) => SECRET_LIKE.test(k))) {
      throw errors.rule('SECRET_IN_CONFIG', 'Keys and passwords belong in the secrets manager. Enter only the name of the secret here.');
    }
    return this.db.$transaction(async (tx) => {
      const row = await tx.integration.upsert({
        where: { provider },
        create: { provider, ...body, createdBy: actor.userId },
        update: { ...body, updatedBy: actor.userId },
      });
      await audit(tx, actor, { action: 'integration.changed', entityType: 'integration', entityId: row.id, after: { provider, enabled: body.enabled, config: body.config } });
      return row;
    });
  }

  @RequirePermission('backups.read')
  @Get('system/backups')
  async backups() {
    const rows = await this.db.backupRun.findMany({ orderBy: { startedAt: 'desc' }, take: 100 });
    return { items: rows.map((r) => ({ ...r, sizeBytes: r.sizeBytes === null ? null : Number(r.sizeBytes) })), nextCursor: null };
  }

  /** A plain view of whether background work and messages are flowing. It reads counts only. */
  @RequirePermission('system.health.read')
  @Get('system/health')
  async health() {
    const now = Date.now();
    const [waiting, oldest, failing, queued, failedLastDay, integrations, backup] = await Promise.all([
      this.db.outboxEvent.count({ where: { publishedAt: null } }),
      this.db.outboxEvent.findFirst({ where: { publishedAt: null }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
      this.db.outboxEvent.count({ where: { publishedAt: null, attempts: { gte: 5 } } }),
      this.db.notificationDelivery.count({ where: { status: { in: ['QUEUED', 'HELD'] } } }),
      this.db.notificationDelivery.count({ where: { status: 'FAILED', createdAt: { gte: new Date(now - 86_400_000) } } }),
      this.db.integration.findMany({ select: { provider: true, enabled: true }, orderBy: { provider: 'asc' } }),
      this.db.backupRun.findFirst({ orderBy: { startedAt: 'desc' }, select: { kind: true, status: true, startedAt: true } }),
    ]);
    const oldestWaitingMinutes = oldest ? Math.max(0, Math.floor((now - oldest.createdAt.getTime()) / 60_000)) : 0;
    return {
      queue: { waiting, oldestWaitingMinutes, failing },
      messages: { queued, failedLastDay },
      integrations,
      lastBackup: backup,
      healthy: failing === 0 && oldestWaitingMinutes < 15,
    };
  }

  /** Called by infrastructure jobs. Authenticated by a scoped API key instead of a user session. */
  @Public()
  @Post('ingest/backup-runs')
  async reportBackup(@Headers('x-api-key') key: string | undefined, @Headers() _h: unknown, @Body() raw: unknown) {
    const client = key ? await this.db.apiClient.findUnique({ where: { keyHash: sha256(key) } }) : null;
    if (!client || client.revokedAt || client.expiresAt <= new Date() || !client.scopes.includes('backups.report')) {
      throw errors.unauthenticated();
    }
    const b = new Valid(backupRunSchema).transform(raw);
    const row = await this.db.backupRun.create({
      data: {
        kind: b.kind, status: b.status, location: b.location, startedAt: new Date(b.startedAt),
        finishedAt: b.finishedAt ? new Date(b.finishedAt) : null,
        sizeBytes: b.sizeBytes ?? null, checksum: b.checksum ?? null, notes: b.notes ?? null,
      },
      select: { id: true },
    });
    return row;
  }

  @Public()
  @Post('webhooks/resend')
  @HttpCode(200)
  async resendWebhook(@Req() req: AppRequest & { rawBody?: Buffer }) {
    const secret = this.config.RESEND_WEBHOOK_SECRET;
    if (!secret) throw errors.unavailable('INTEGRATION_NOT_CONFIGURED', 'This integration is not configured.');
    const id = req.get('svix-id') ?? '';
    let payload: Prisma.InputJsonValue;
    try {
      // Verification only needs the signing secret; the client key is never used here.
      payload = new Resend('re_verification_only').webhooks.verify({
        payload: req.rawBody?.toString('utf8') ?? '',
        headers: { id, timestamp: req.get('svix-timestamp') ?? '', signature: req.get('svix-signature') ?? '' },
        webhookSecret: secret,
      }) as unknown as Prisma.InputJsonValue;
    } catch {
      throw new AppError(400, 'INVALID_SIGNATURE', 'The signature could not be verified.');
    }
    try {
      await this.db.$transaction(async (tx) => {
        const row = await tx.webhookEvent.create({ data: { provider: 'RESEND', externalId: id, payload, signatureValid: true } });
        await emit(tx, { type: 'webhook.received', aggregateType: 'webhook_event', aggregateId: row.id, payload: { provider: 'RESEND' } });
      });
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
    }
    return { received: true };
  }
}
