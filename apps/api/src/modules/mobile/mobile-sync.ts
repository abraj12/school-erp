import { Body, Controller, Get, HttpCode, Inject, Injectable, Logger, Post } from '@nestjs/common';
import { syncPayloads, syncRequestSchema, type MobileBootstrap, type SyncOperationType, type SyncResult } from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { AppError, errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { audit } from '../audit/index.js';
import { AttendanceService } from '../attendance/attendance.service.js';
import { AccessService, today } from '../iam/application/access.service.js';
import type { PermissionKey } from '../iam/domain/permissions.js';
import { Authenticated } from '../iam/http/decorators.js';
import { GatePasses } from '../operations/campus.js';
import { fullName, isoDay } from '../operations/shared.js';
import { Hostels } from '../residential/hostel.js';
import { Mess } from '../residential/mess.js';
import { Transport } from '../residential/transport.js';

type Access = Awaited<ReturnType<AccessService['forUser']>>;
type Request = z.output<typeof syncRequestSchema>['operations'][number];

/** What a phone must hold to do each job, checked again when the work arrives. A trip is checked by who drives it. */
const NEEDS: Partial<Record<SyncOperationType, { key: PermissionKey; scopes: readonly string[] }>> = {
  ATTENDANCE_REGISTER: { key: 'attendance.mark', scopes: ['ALL', 'ASSIGNED'] },
  HOSTEL_ROLL_CALL: { key: 'hostels.operate', scopes: ['ALL'] },
  MEAL_SERVED: { key: 'mess.manage', scopes: ['ALL'] },
  GATE_PASS: { key: 'gate_passes.verify', scopes: ['ALL'] },
};

const refused = (e: AppError) => ({ code: e.code, message: e.message });

@Injectable()
export class MobileSync {
  private readonly log = new Logger(MobileSync.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly access: AccessService,
    private readonly attendance: AttendanceService,
    private readonly hostels: Hostels,
    private readonly transport: Transport,
    private readonly mess: Mess,
    private readonly passes: GatePasses,
  ) {}

  /**
   * Applies what the phone queued, in order, one operation at a time. An operation that is refused is
   * kept as refused, so sending it again gives the same answer; one that could not be tried because of
   * trouble here is not kept, and the phone sends it again.
   */
  async apply(operations: Request[], auth: AuthContext, actor: Actor): Promise<SyncResult[]> {
    const access = await this.access.forUser(auth.userId);
    const out: SyncResult[] = [];
    for (const o of operations) out.push(await this.one(o, auth, actor, access));
    return out;
  }

  private async one(o: Request, auth: AuthContext, actor: Actor, access: Access): Promise<SyncResult> {
    const before = await this.db.syncOperation.findUnique({ where: { userId_clientUuid: { userId: auth.userId, clientUuid: o.clientUuid } } });
    if (before) {
      return before.status === 'APPLIED'
        ? { clientUuid: o.clientUuid, status: 'DUPLICATE' }
        : { clientUuid: o.clientUuid, status: 'REJECTED', code: before.code ?? 'REJECTED', message: before.message ?? 'The school refused this.' };
    }
    let result: { status: 'APPLIED' } | { status: 'REJECTED'; code: string; message: string };
    try {
      result = await this.run(o, auth, actor, access);
    } catch (e) {
      if (e instanceof AppError && e.status < 500) result = { status: 'REJECTED', ...refused(e) };
      else {
        this.log.error(`sync operation ${o.type} failed: ${e instanceof Error ? e.message : String(e)}`);
        return { clientUuid: o.clientUuid, status: 'RETRY', code: 'SERVER_ERROR', message: 'The school could not take this just now. It will be tried again.' };
      }
    }
    await this.db.syncOperation.createMany({
      data: [{ userId: auth.userId, clientUuid: o.clientUuid, type: o.type.slice(0, 40), status: result.status, code: 'code' in result ? result.code : null, message: 'message' in result ? result.message : null, occurredAt: new Date(o.occurredAt), createdBy: auth.userId }],
      skipDuplicates: true,
    });
    return { clientUuid: o.clientUuid, ...result };
  }

  private async run(o: Request, auth: AuthContext, actor: Actor, access: Access): Promise<{ status: 'APPLIED' } | { status: 'REJECTED'; code: string; message: string }> {
    const reject = (code: string, message: string) => ({ status: 'REJECTED' as const, code, message });
    if (!(o.type in syncPayloads)) return reject('UNKNOWN_TYPE', 'This kind of work cannot be sent from the app. Update the app.');
    const type = o.type as SyncOperationType;
    const parsed = syncPayloads[type].safeParse(o.payload);
    if (!parsed.success) return reject('INVALID_PAYLOAD', 'This could not be read. Update the app.');
    const need = NEEDS[type];
    if (need && !need.scopes.some((s) => access.permissions.get(need.key)?.has(s))) return reject('NOT_ALLOWED', 'You are no longer allowed to do this.');
    const p = parsed.data as never;
    switch (type) {
      case 'ATTENDANCE_REGISTER': {
        const b = p as z.output<(typeof syncPayloads)['ATTENDANCE_REGISTER']>;
        const register = await this.attendance.open(b.sectionId, b.date, auth, actor);
        if (register.status !== 'OPEN') return reject('ALREADY_SUBMITTED', 'This register was already submitted from another phone. Send your changes as a correction.');
        await this.attendance.save(register.id, { records: b.records }, auth, actor);
        await this.attendance.submit(register.id, auth, actor);
        return { status: 'APPLIED' };
      }
      case 'HOSTEL_ROLL_CALL': {
        const b = p as z.output<(typeof syncPayloads)['HOSTEL_ROLL_CALL']>;
        const call = await this.hostels.openRollCall(b.hostelId, { date: b.date, slot: b.slot }, auth);
        if (call.status !== 'OPEN') return reject('ALREADY_SUBMITTED', 'This roll call was already submitted from another phone. If a child is missing, phone the Principal now.');
        await this.hostels.submitRollCall(call.id, { records: b.records }, auth, actor);
        return { status: 'APPLIED' };
      }
      case 'TRIP_BOARDING': {
        const b = p as z.output<(typeof syncPayloads)['TRIP_BOARDING']>;
        await this.transport.mark(b.tripId, { studentId: b.studentId, kind: b.kind }, auth);
        return { status: 'APPLIED' };
      }
      case 'MEAL_SERVED': {
        await this.mess.serve(p as z.output<(typeof syncPayloads)['MEAL_SERVED']>, actor);
        return { status: 'APPLIED' };
      }
      case 'GATE_PASS': {
        const b = p as z.output<(typeof syncPayloads)['GATE_PASS']>;
        try {
          await this.passes.pass(b.passId, b.direction, actor);
        } catch (e) {
          // A scan made with no signal can turn out to be for a pass that was used, cancelled or not valid. Someone should be able to see that.
          if (e instanceof AppError) {
            await this.db.$transaction((tx) => audit(tx, actor, { action: 'gate_pass.offline_scan_refused', entityType: 'gate_pass', entityId: b.passId, after: { direction: b.direction, code: e.code } }));
          }
          throw e;
        }
        return { status: 'APPLIED' };
      }
    }
  }

  async bootstrap(auth: AuthContext): Promise<MobileBootstrap> {
    const access = await this.access.forUser(auth.userId);
    const has = (key: PermissionKey, ...scopes: string[]) => scopes.some((s) => access.permissions.get(key)?.has(s));
    const person = await this.db.person.findUniqueOrThrow({ where: { id: auth.personId } });
    const date = isoDay(today(this.clock));

    const sections = has('attendance.mark', 'ALL', 'ASSIGNED') ? await this.attendance.rosters(date, auth) : [];
    const hostels = has('hostels.operate', 'ALL')
      ? await Promise.all((await this.hostels.all(auth)).map(async (h) => ({ id: h.id, name: h.name, residents: (await this.hostels.residents(h.id, auth)).filter((r) => r.status === 'ACTIVE').map((r) => ({ admissionId: r.id, name: r.student })) })))
      : [];
    const trips = (await this.transport.mine(auth.personId)).map((t) => ({ id: t.id, route: t.route, direction: t.direction, status: t.status, students: t.students }));
    const venues = has('mess.manage', 'ALL')
      ? await Promise.all((await this.mess.venues()).map(async (v) => ({ id: v.id, name: v.name, subscribers: (await this.mess.today_(v.id)).subscribers })))
      : [];
    const gatePasses = has('gate_passes.verify', 'ALL')
      ? (await this.passes.atGate()).map((g) => ({ id: g.id, passNo: g.passNo, kind: g.kind, person: g.person, validUntil: g.validUntil, status: g.status }))
      : [];
    return { serverTime: this.clock.now().toISOString(), person: { name: fullName(person) }, roles: access.roles, sections, hostels, trips, venues, gatePasses };
  }
}

@Controller()
export class MobileController {
  constructor(private readonly sync: MobileSync) {}

  /** What the phone keeps so it can work with no signal. Rosters and manifests only: no fees, health records or phone numbers. */
  @Authenticated()
  @Get('mobile/bootstrap')
  bootstrap(@Auth() ctx: AuthContext) {
    return this.sync.bootstrap(ctx);
  }

  @Authenticated()
  @Post('sync/operations')
  @HttpCode(200)
  async operations(@Body(new Valid(syncRequestSchema)) b: z.output<typeof syncRequestSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    if (!ctx) throw errors.unauthenticated();
    return { results: await this.sync.apply(b.operations, ctx, actor) };
  }
}
