import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { attendanceDeviceSchema, deviceEventSchema, type AttendanceDeviceView, type DeviceEventView } from '@erp/contracts';
import { createHmac } from 'node:crypto';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Config } from '../../common/config.js';
import { FieldCrypto, randomToken, safeEqual } from '../../common/crypto.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { CurrentActor, type Actor, type AppRequest } from '../../common/request-context.js';
import { CONFIG, DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { audit } from '../audit/index.js';
import { istDate } from '../calendar/working-days.js';
import { Public, RequirePermission } from '../iam/http/decorators.js';
import { RateLimiter } from '../iam/infra/rate-limiter.js';
import { fullName, isUniqueViolation, list } from '../operations/shared.js';

type In<S extends z.ZodType> = z.output<S>;
const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const clockTime = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });
/** A second punch soon after the first is somebody tapping again at the door, not leaving. */
const MIN_STAY_MS = 30 * 60_000;
/** How far a device's clock may differ from ours, and so how long a captured message could be replayed. */
const MAX_SKEW_SECONDS = 300;

@Injectable()
export class Devices {
  private readonly crypto: FieldCrypto;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(CONFIG) config: Config,
  ) {
    this.crypto = new FieldCrypto(config.FIELD_ENCRYPTION_KEY);
  }

  async all(): Promise<AttendanceDeviceView[]> {
    const rows = await this.db.attendanceDevice.findMany({ orderBy: { id: 'asc' } });
    return rows.map((d) => ({ id: d.id, name: d.name, kind: d.kind, disabled: d.disabledAt !== null }));
  }

  async add(input: In<typeof attendanceDeviceSchema>, actor: Actor) {
    const secret = randomToken();
    return this.db.$transaction(async (tx) => {
      const d = await tx.attendanceDevice.create({ data: { ...input, secretEncrypted: this.crypto.encrypt(secret), createdBy: actor.userId }, select: { id: true } });
      await audit(tx, actor, { action: 'attendance_device.added', entityType: 'attendance_device', entityId: d.id, after: input });
      return { id: d.id, secret };
    });
  }

  async disable(id: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.attendanceDevice.updateMany({ where: { id, disabledAt: null }, data: { disabledAt: this.clock.now(), updatedBy: actor.userId } });
      if (r.count === 0) throw errors.notFound();
      await audit(tx, actor, { action: 'attendance_device.disabled', entityType: 'attendance_device', entityId: id });
      return { id };
    });
  }

  async events(): Promise<DeviceEventView[]> {
    const rows = await this.db.deviceEvent.findMany({ orderBy: { id: 'desc' }, take: 200, include: { device: true } });
    const cards = new Map((await this.db.idCard.findMany({ where: { cardNo: { in: rows.map((r) => r.cardNo) } }, include: { person: true } })).map((c) => [c.cardNo, fullName(c.person)]));
    return rows.map((e) => ({ id: e.id, device: e.device.name, person: cards.get(e.cardNo) ?? null, cardNo: e.cardNo, occurredAt: e.occurredAt.toISOString(), result: e.result }));
  }

  async ingest(m: In<typeof deviceEventSchema>): Promise<{ result: 'RECORDED' | 'UNKNOWN_CARD' | 'DUPLICATE' }> {
    const device = await this.db.attendanceDevice.findFirst({ where: { id: m.deviceId, disabledAt: null } });
    if (!device) throw errors.unauthenticated();
    const expected = createHmac('sha256', this.crypto.decrypt(device.secretEncrypted)).update(`${m.timestamp}.${m.eventId}.${m.cardNo}.${m.occurredAt}`).digest('hex');
    if (!safeEqual(expected, m.signature)) throw errors.unauthenticated();
    if (Math.abs(this.clock.now().getTime() / 1000 - m.timestamp) > MAX_SKEW_SECONDS) throw errors.unauthenticated();

    const card = await this.db.idCard.findFirst({ where: { cardNo: m.cardNo, status: 'ACTIVE', validUntil: { gte: new Date(istDate(this.clock.now())) } } });
    const result = card ? 'RECORDED' as const : 'UNKNOWN_CARD' as const;
    const occurredAt = new Date(m.occurredAt);
    try {
      await this.db.$transaction(async (tx) => {
        await tx.deviceEvent.create({ data: { deviceId: device.id, eventId: m.eventId, cardNo: m.cardNo, occurredAt, result } });
        if (!card || device.kind !== 'STAFF_ATTENDANCE' || card.kind !== 'STAFF') return;
        const employee = await tx.employee.findFirst({ where: { personId: card.personId, status: { in: ['ACTIVE', 'ON_NOTICE'] } } });
        if (!employee) return;
        const day = istDate(occurredAt);
        if (await tx.staffMonthLock.count({ where: { month: day.slice(0, 7) } })) return;
        const hours = (await tx.staffHours.findFirst()) ?? { startsAt: '08:00', graceMinutes: 10 };
        const where = { employeeId_date: { employeeId: employee.id, date: new Date(day) } };
        const row = await tx.staffAttendance.findUnique({ where });
        // Whatever HR or an approved leave has put there stands: only an empty day, or a day already present, takes the times.
        if (row && row.status !== 'PRESENT') return;
        const taps = [row?.firstInAt, row?.lastOutAt, occurredAt].filter((x): x is Date => !!x);
        const first = new Date(Math.min(...taps.map((x) => x.getTime())));
        const outs = taps.filter((x) => x.getTime() >= first.getTime() + MIN_STAY_MS);
        const last = outs.length ? new Date(Math.max(...outs.map((x) => x.getTime()))) : null;
        const late = minutesOf(clockTime.format(first)) > minutesOf(hours.startsAt) + hours.graceMinutes;
        if (row) await tx.staffAttendance.update({ where, data: { firstInAt: first, lastOutAt: last, late } });
        else await tx.staffAttendance.create({ data: { employeeId: employee.id, date: new Date(day), status: 'PRESENT', source: 'BIOMETRIC', firstInAt: first, lastOutAt: last, late } });
      });
    } catch (e) {
      if (isUniqueViolation(e)) return { result: 'DUPLICATE' };
      throw e;
    }
    return { result };
  }
}

@Controller()
export class DevicesController {
  constructor(
    private readonly devices: Devices,
    private readonly limiter: RateLimiter,
  ) {}

  @RequirePermission('attendance_devices.manage')
  @Get('attendance-devices')
  async all() {
    return list(await this.devices.all());
  }

  @RequirePermission('attendance_devices.manage')
  @Post('attendance-devices')
  add(@Body(new Valid(attendanceDeviceSchema)) b: In<typeof attendanceDeviceSchema>, @CurrentActor() actor: Actor) {
    return this.devices.add(b, actor);
  }

  @RequirePermission('attendance_devices.manage')
  @Post('attendance-devices/:id/disable')
  @HttpCode(200)
  disable(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.devices.disable(id, actor);
  }

  @RequirePermission('attendance_devices.manage')
  @Get('device-events')
  async events() {
    return list(await this.devices.events());
  }

  /** Card readers cannot sign in. Each message is authenticated by an HMAC with that device's own secret. */
  @Public()
  @Post('ingest/device-events')
  @HttpCode(200)
  async ingest(@Body(new Valid(deviceEventSchema)) b: In<typeof deviceEventSchema>, @Req() req: AppRequest) {
    await this.limiter.hit(`device:${req.ip}`, 6000, 10);
    return this.devices.ingest(b);
  }
}
