import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, StreamableFile } from '@nestjs/common';
import {
  approveSchema, blockVisitorSchema, emergencyBroadcastSchema, gatePassSchema, incidentSchema, incidentStatusSchema, visitSchema,
  type EmergencyBroadcastView, type GatePassOptions, type GatePassView, type IncidentView, type PersonOption, type VisitView,
} from '@erp/contracts';
import QRCode from 'qrcode';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import type { GatePassStatus, IncidentStatus, Prisma, VisitStatus } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { istDate } from '../calendar/working-days.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';
import { emit } from '../platform/events/outbox.js';
import { fullName, list, nextNumber } from './shared.js';

type In<S extends z.ZodType> = z.output<S>;

@Injectable()
export class Visitors {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  private async views(where: Prisma.VisitWhereInput): Promise<VisitView[]> {
    const rows = await this.db.visit.findMany({ where, orderBy: { id: 'desc' }, take: 300, include: { visitor: true, host: { include: { person: true } } } });
    return rows.map((v) => ({ id: v.id, visitorId: v.visitorId, visitor: v.visitor.name, host: fullName(v.host.person), purpose: v.purpose, status: v.status }));
  }

  all() {
    return this.views({});
  }

  waitingFor(personId: string) {
    return this.views({ status: 'PENDING_APPROVAL', host: { personId } });
  }

  async hosts(): Promise<PersonOption[]> {
    const rows = await this.db.employee.findMany({ where: { status: { in: ['ACTIVE', 'ON_NOTICE'] } }, include: { person: true }, orderBy: { person: { firstName: 'asc' } } });
    return rows.map((e) => ({ id: e.id, name: fullName(e.person) }));
  }

  async arrive(input: In<typeof visitSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      if (!(await tx.employee.count({ where: { id: input.hostEmployeeId, status: { in: ['ACTIVE', 'ON_NOTICE'] } } }))) throw errors.notFound();
      const visitor = await tx.visitor.upsert({ where: { phone: input.phone }, create: { name: input.name, phone: input.phone, createdBy: actor.userId }, update: {} });
      if (visitor.blocked) throw errors.rule('VISITOR_BLOCKED', 'This person is on the block list and must not be let in. Call the office.');
      return tx.visit.create({ data: { visitorId: visitor.id, hostId: input.hostEmployeeId, purpose: input.purpose, createdBy: actor.userId }, select: { id: true } });
    });
  }

  async decide(id: string, approve: boolean, auth: AuthContext) {
    const status = approve ? 'APPROVED' as const : 'DENIED' as const;
    const found = await this.db.visit.findFirst({ where: { id, host: { personId: auth.personId } }, select: { id: true } });
    if (!found) throw errors.notFound();
    const r = await this.db.visit.updateMany({ where: { id, status: 'PENDING_APPROVAL' }, data: { status, updatedBy: auth.userId } });
    if (r.count === 0) throw errors.rule('ALREADY_DECIDED', 'This visit has already been answered.');
    return { id, status };
  }

  async move(id: string, from: VisitStatus, to: 'CHECKED_IN' | 'CHECKED_OUT', actor: Actor) {
    const now = this.clock.now();
    const r = await this.db.visit.updateMany({ where: { id, status: from }, data: { status: to, ...(to === 'CHECKED_IN' ? { checkedInAt: now } : { checkedOutAt: now }), updatedBy: actor.userId } });
    if (r.count === 0) {
      const v = await this.db.visit.findUnique({ where: { id }, select: { status: true } });
      if (!v) throw errors.notFound();
      throw errors.rule('INVALID_TRANSITION', to === 'CHECKED_IN' ? 'A visitor can be checked in once the person they came to see has agreed.' : 'Only a visitor who is inside can be checked out.');
    }
    return { id, status: to };
  }

  async block(id: string, input: In<typeof blockVisitorSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.visitor.updateMany({ where: { id }, data: { blocked: input.blocked, blockReason: input.blocked ? input.reason! : null, updatedBy: actor.userId } });
      if (r.count === 0) throw errors.notFound();
      await audit(tx, actor, { action: input.blocked ? 'visitor.blocked' : 'visitor.unblocked', entityType: 'visitor', entityId: id, ...(input.reason ? { reason: input.reason } : {}) });
      return { id, blocked: input.blocked };
    });
  }
}

@Injectable()
export class GatePasses {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  private async views(where: Prisma.GatePassWhereInput): Promise<GatePassView[]> {
    const rows = await this.db.gatePass.findMany({
      where, orderBy: { id: 'desc' }, take: 300,
      include: { student: { include: { person: true } }, employee: { include: { person: true } }, escort: { include: { person: true } } },
    });
    return rows.map((g) => ({
      id: g.id, passNo: g.passNo, kind: g.kind, person: fullName((g.student ?? g.employee)!.person), escort: g.escort ? fullName(g.escort.person) : null,
      reason: g.reason, validFrom: g.validFrom.toISOString(), validUntil: g.validUntil.toISOString(), status: g.status,
    }));
  }

  all() {
    return this.views({});
  }

  async byNumber(passNo: string): Promise<GatePassView | undefined> {
    // Only what the gate could act on: a number is easy to guess, and a waiting or refused pass says why the child leaves.
    const now = this.clock.now();
    return (await this.views({ passNo, OR: [{ status: 'APPROVED', validUntil: { gte: now } }, { status: 'USED_OUT', kind: 'STAFF_EXIT' }] }))[0];
  }

  /** The pass number as a QR code, for printing on the slip. */
  async qr(id: string): Promise<Buffer> {
    const g = await this.db.gatePass.findUnique({ where: { id }, select: { passNo: true } });
    if (!g) throw errors.notFound();
    return QRCode.toBuffer(g.passNo, { type: 'png', margin: 2, width: 300 });
  }

  /** What the guard needs and no more: passes that are approved or in use, and not yet expired. */
  atGate() {
    const now = this.clock.now();
    return this.views({ OR: [{ status: 'APPROVED', validUntil: { gte: now } }, { status: 'USED_OUT', kind: 'STAFF_EXIT' }] });
  }

  async options(): Promise<GatePassOptions> {
    const students = await this.db.student.findMany({
      where: { status: 'ACTIVE' }, orderBy: { person: { firstName: 'asc' } },
      include: { person: true, guardians: { include: { guardian: { include: { person: true } } } } },
    });
    const staff = await this.db.employee.findMany({ where: { status: { in: ['ACTIVE', 'ON_NOTICE'] } }, include: { person: true }, orderBy: { person: { firstName: 'asc' } } });
    return {
      students: students.map((s) => ({ id: s.id, name: `${fullName(s.person)} (${s.admissionNo})`, guardians: s.guardians.map((g) => ({ id: g.guardianId, name: fullName(g.guardian.person) })) })),
      staff: staff.map((e) => ({ id: e.id, name: fullName(e.person) })),
    };
  }

  async request(input: In<typeof gatePassSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      if (input.studentId) {
        if (!(await tx.student.count({ where: { id: input.studentId, status: 'ACTIVE' } }))) throw errors.notFound();
        if (!(await tx.studentGuardian.count({ where: { studentId: input.studentId, guardianId: input.escortId! } }))) throw errors.rule('ESCORT_NOT_GUARDIAN', 'A child can only be released to a guardian recorded on their profile.');
      } else if (!(await tx.employee.count({ where: { id: input.employeeId!, status: { in: ['ACTIVE', 'ON_NOTICE'] } } }))) throw errors.notFound();
      return tx.gatePass.create({
        data: {
          passNo: await nextNumber(tx, 'GP', istDate(this.clock.now())), kind: input.kind, studentId: input.studentId ?? null, employeeId: input.employeeId ?? null, escortId: input.escortId ?? null,
          reason: input.reason, validFrom: new Date(input.validFrom), validUntil: new Date(input.validUntil), requestedBy: actor.userId!, createdBy: actor.userId,
        },
        select: { id: true },
      });
    });
  }

  async decide(id: string, approve: boolean, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const g = await tx.gatePass.findUnique({ where: { id } });
      if (!g) throw errors.notFound();
      if (g.requestedBy === actor.userId) throw errors.rule('SELF_APPROVAL', 'Somebody other than the person who asked for this pass has to approve it.');
      const status = approve ? 'APPROVED' as const : 'REJECTED' as const;
      const r = await tx.gatePass.updateMany({ where: { id, status: 'REQUESTED' }, data: { status, approvedBy: actor.userId, updatedBy: actor.userId } });
      if (r.count === 0) throw errors.rule('ALREADY_DECIDED', 'Someone has already decided this.');
      await audit(tx, actor, { action: `gate_pass.${status.toLowerCase()}`, entityType: 'gate_pass', entityId: id });
      return { id, status };
    });
  }

  async pass(id: string, direction: 'out' | 'in', actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const g = await tx.gatePass.findUnique({ where: { id } });
      if (!g) throw errors.notFound();
      const now = this.clock.now();
      const [from, to]: [GatePassStatus, GatePassStatus] = direction === 'out' ? ['APPROVED', 'USED_OUT'] : ['USED_OUT', 'RETURNED'];
      if (g.status !== from || (direction === 'in' && g.kind !== 'STAFF_EXIT')) throw errors.rule('INVALID_TRANSITION', direction === 'out' ? 'This pass cannot be used to leave: it is not approved, or it has been used already.' : 'Nobody is out on this pass.');
      if (direction === 'out' && (now < g.validFrom || now > g.validUntil)) throw errors.rule('PASS_NOT_VALID_NOW', 'This pass is not valid at this time. Call the office.');
      const r = await tx.gatePass.updateMany({ where: { id, status: from }, data: { status: to, ...(direction === 'out' ? { outAt: now } : { inAt: now }), updatedBy: actor.userId } });
      if (r.count === 0) throw errors.rule('INVALID_TRANSITION', 'This pass was just used at another gate.');
      if (direction === 'out' && g.studentId) await emit(tx, { type: 'gate_pass.used', aggregateType: 'gate_pass', aggregateId: id, payload: {} });
      await audit(tx, actor, { action: `gate_pass.${direction}`, entityType: 'gate_pass', entityId: id });
      return { id, status: to };
    });
  }
}

const INCIDENT_FROM: Record<'INVESTIGATING' | 'RESOLVED' | 'CLOSED', readonly IncidentStatus[]> = {
  INVESTIGATING: ['OPEN'],
  RESOLVED: ['OPEN', 'INVESTIGATING'],
  CLOSED: ['RESOLVED'],
};

@Injectable()
export class Safety {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async incidents(): Promise<IncidentView[]> {
    const rows = await this.db.securityIncident.findMany({ orderBy: { id: 'desc' }, take: 300 });
    return rows.map((i) => ({ id: i.id, incidentNo: i.incidentNo, occurredAt: i.occurredAt.toISOString(), location: i.location, severity: i.severity, description: i.description, status: i.status }));
  }

  async report(input: In<typeof incidentSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) =>
      tx.securityIncident.create({ data: { ...input, occurredAt: new Date(input.occurredAt), incidentNo: await nextNumber(tx, 'INC', istDate(this.clock.now())), createdBy: actor.userId }, select: { id: true } }),
    );
  }

  async move(id: string, to: In<typeof incidentStatusSchema>['to'], actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.securityIncident.updateMany({ where: { id, status: { in: [...INCIDENT_FROM[to]] } }, data: { status: to, updatedBy: actor.userId } });
      if (r.count === 0) {
        if (!(await tx.securityIncident.count({ where: { id } }))) throw errors.notFound();
        throw errors.rule('INVALID_TRANSITION', `This incident cannot be marked ${to.toLowerCase()} from where it is now.`);
      }
      await audit(tx, actor, { action: `security_incident.${to.toLowerCase()}`, entityType: 'security_incident', entityId: id });
      return { id, status: to };
    });
  }

  async broadcasts(): Promise<EmergencyBroadcastView[]> {
    const rows = await this.db.emergencyBroadcast.findMany({ orderBy: { id: 'desc' }, take: 100 });
    return rows.map((b) => ({ id: b.id, title: b.title, body: b.body, sentAt: b.createdAt.toISOString(), toStaff: b.toStaff, toGuardians: b.toGuardians }));
  }

  async broadcast(input: In<typeof emergencyBroadcastSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const b = await tx.emergencyBroadcast.create({ data: { ...input, createdBy: actor.userId }, select: { id: true } });
      await emit(tx, { type: 'emergency.broadcast', aggregateType: 'emergency_broadcast', aggregateId: b.id, payload: {} });
      await audit(tx, actor, { action: 'emergency.broadcast', entityType: 'emergency_broadcast', entityId: b.id, after: input });
      return b;
    });
  }
}

@Controller()
export class CampusController {
  constructor(
    private readonly visitors: Visitors,
    private readonly passes: GatePasses,
    private readonly safety: Safety,
  ) {}

  @RequirePermission('visitors.manage')
  @Get('visits')
  async visits() {
    return list(await this.visitors.all());
  }

  @RequirePermission('visitors.manage')
  @Get('visit-hosts')
  async hosts() {
    return list(await this.visitors.hosts());
  }

  @RequirePermission('visitors.manage')
  @Post('visits')
  arrive(@Body(new Valid(visitSchema)) b: In<typeof visitSchema>, @CurrentActor() actor: Actor) {
    return this.visitors.arrive(b, actor);
  }

  /** Only visitors who have come to see the caller. */
  @Authenticated()
  @Get('me/visits')
  async myVisits(@Auth() ctx: AuthContext) {
    return list(await this.visitors.waitingFor(ctx.personId));
  }

  @Authenticated()
  @Post('me/visits/:id/decision')
  @HttpCode(200)
  decideVisit(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(approveSchema)) b: In<typeof approveSchema>, @Auth() ctx: AuthContext) {
    return this.visitors.decide(id, b.approve, ctx);
  }

  @RequirePermission('visitors.manage')
  @Post('visits/:id/check-in')
  @HttpCode(200)
  checkIn(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.visitors.move(id, 'APPROVED', 'CHECKED_IN', actor);
  }

  @RequirePermission('visitors.manage')
  @Post('visits/:id/check-out')
  @HttpCode(200)
  checkOut(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.visitors.move(id, 'CHECKED_IN', 'CHECKED_OUT', actor);
  }

  @RequirePermission('visitors.manage')
  @Post('visitors/:id/block')
  @HttpCode(200)
  block(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(blockVisitorSchema)) b: In<typeof blockVisitorSchema>, @CurrentActor() actor: Actor) {
    return this.visitors.block(id, b, actor);
  }

  @RequirePermission('gate_passes.request')
  @Get('gate-passes')
  async gatePasses() {
    return list(await this.passes.all());
  }

  @RequirePermission('gate_passes.request')
  @Get('gate-pass-options')
  options() {
    return this.passes.options();
  }

  @RequirePermission('gate_passes.request')
  @Post('gate-passes')
  request(@Body(new Valid(gatePassSchema)) b: In<typeof gatePassSchema>, @CurrentActor() actor: Actor) {
    return this.passes.request(b, actor);
  }

  @RequirePermission('gate_passes.request')
  @Get('gate-passes/:id/qr')
  async qr(@Param('id', ParseUUIDPipe) id: string) {
    return new StreamableFile(await this.passes.qr(id), { type: 'image/png' });
  }

  @RequirePermission('gate_passes.approve')
  @Post('gate-passes/:id/decision')
  @HttpCode(200)
  decidePass(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(approveSchema)) b: In<typeof approveSchema>, @CurrentActor() actor: Actor) {
    return this.passes.decide(id, b.approve, actor);
  }

  @RequirePermission('gate_passes.verify')
  @Get('gate/passes')
  async atGate() {
    return list(await this.passes.atGate());
  }

  @RequirePermission('gate_passes.verify')
  @Post('gate/passes/:id/out')
  @HttpCode(200)
  out(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.passes.pass(id, 'out', actor);
  }

  @RequirePermission('gate_passes.verify')
  @Post('gate/passes/:id/in')
  @HttpCode(200)
  back(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.passes.pass(id, 'in', actor);
  }

  @RequirePermission('incidents.manage')
  @Get('security-incidents')
  async incidents() {
    return list(await this.safety.incidents());
  }

  @RequirePermission('incidents.manage')
  @Post('security-incidents')
  report(@Body(new Valid(incidentSchema)) b: In<typeof incidentSchema>, @CurrentActor() actor: Actor) {
    return this.safety.report(b, actor);
  }

  @RequirePermission('incidents.manage')
  @Post('security-incidents/:id/status')
  @HttpCode(200)
  incidentStatus(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(incidentStatusSchema)) b: In<typeof incidentStatusSchema>, @CurrentActor() actor: Actor) {
    return this.safety.move(id, b.to, actor);
  }

  @RequirePermission('emergency.broadcast')
  @Get('emergency-broadcasts')
  async broadcasts() {
    return list(await this.safety.broadcasts());
  }

  @RequirePermission('emergency.broadcast')
  @Post('emergency-broadcasts')
  broadcast(@Body(new Valid(emergencyBroadcastSchema)) b: In<typeof emergencyBroadcastSchema>, @CurrentActor() actor: Actor) {
    return this.safety.broadcast(b, actor);
  }
}
