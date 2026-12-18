import { Body, Controller, Get, HttpCode, Inject, Injectable, Logger, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { createLeaveRequestSchema, homeQuerySchema, studentAccountSchema, type ChildView, type LeaveRequestView, type PortalHome } from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Config } from '../../common/config.js';
import { randomToken, sha256 } from '../../common/crypto.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { CONFIG, DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { AttendanceModule } from '../attendance/attendance.module.js';
import { AttendanceService } from '../attendance/attendance.service.js';
import { guardianOrSelf } from '../../common/student-access.js';
import { audit } from '../audit/index.js';
import { day, istDate } from '../calendar/working-days.js';
import { today } from '../iam/application/access.service.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { MESSENGER, type Messenger } from '../iam/infra/messenger.js';

@Injectable()
export class PortalService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(MESSENGER) private readonly messenger: Messenger,
    private readonly attendance: AttendanceService,
  ) {}

  /** Gives a guardian portal access to one student, creating their sign-in account if they have none. */
  async inviteGuardian(studentId: string, guardianId: string, actor: Actor): Promise<{ invited: boolean }> {
    const token = randomToken();
    const result = await this.db.$transaction(async (tx) => {
      const link = await tx.studentGuardian.findUnique({
        where: { studentId_guardianId: { studentId, guardianId } },
        include: { guardian: { include: { person: { include: { user: true } } } } },
      });
      if (!link) throw errors.notFound();
      // Re-read under a lock, so a correction to the email address cannot land halfway through.
      await tx.$executeRaw`SELECT 1 FROM persons WHERE id = ${link.guardian.personId}::uuid FOR UPDATE`;
      const person = await tx.person.findUniqueOrThrow({ where: { id: link.guardian.personId }, include: { user: true } });
      if (!person.email) throw errors.rule('GUARDIAN_HAS_NO_EMAIL', 'Add an email address for this guardian first. The invitation is sent by email.');
      let user = person.user;
      // An account that was never accepted still needs a link to choose its password.
      const isNew = !user || user.status === 'INVITED';
      if (!user) {
        if (await tx.user.count({ where: { loginIdentifier: person.email } })) {
          throw errors.conflict('USER_EXISTS', 'Another account already signs in with this email address. Check that this is the right guardian record.');
        }
        user = await tx.user.create({ data: { personId: person.id, loginIdentifier: person.email } });
      }
      if (isNew) {
        await tx.authToken.create({
          data: { userId: user.id, purpose: 'INVITE', tokenHash: sha256(token), expiresAt: new Date(this.clock.now().getTime() + 7 * 86_400_000) },
        });
      }
      const role = await tx.role.findUniqueOrThrow({ where: { key: 'PARENT' } });
      if (!(await tx.userRole.count({ where: { userId: user.id, roleId: role.id } }))) {
        await tx.userRole.create({ data: { userId: user.id, roleId: role.id, validFrom: today(this.clock) } });
      }
      await tx.studentGuardian.update({ where: { id: link.id }, data: { portalAccess: true, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'guardian.portal_invited', entityType: 'student', entityId: studentId, after: { guardianId } });
      return { email: person.email, isNew };
    });
    const text = result.isNew
      ? `The school has invited you to its parent portal. Choose a password within 7 days:\n${this.config.APP_ORIGIN}/accept-invite#token=${token}`
      : `The school has given you access to its parent portal. Sign in with your usual password:\n${this.config.APP_ORIGIN}/portal`;
    try {
      await this.messenger.send({ channel: 'EMAIL', to: result.email, subject: 'School parent portal', text });
    } catch (e) {
      new Logger('PortalService').error(`Invitation email was not sent: ${e instanceof Error ? e.message : String(e)}`);
      throw errors.unavailable('EMAIL_NOT_SENT', 'Access was granted, but the email could not be sent. Try again later.');
    }
    return { invited: true };
  }

  /** Gives a student their own sign-in, with access to their own school work only. */
  async giveStudentAccount(studentId: string, email: string, actor: Actor): Promise<{ invited: boolean }> {
    const login = email.trim().toLowerCase();
    const token = randomToken();
    await this.db.$transaction(async (tx) => {
      const student = await tx.student.findUnique({ where: { id: studentId }, include: { person: { include: { user: true } } } });
      if (!student || student.status !== 'ACTIVE') throw errors.notFound();
      if (student.person.user) throw errors.conflict('ALREADY_HAS_ACCOUNT', 'This student already has a sign-in.');
      if ((await tx.user.count({ where: { loginIdentifier: login } })) || (await tx.person.count({ where: { email: login, id: { not: student.personId } } }))) {
        throw errors.conflict('USER_EXISTS', 'Another account already uses this email address.');
      }
      await tx.person.update({ where: { id: student.personId }, data: { email: login, updatedBy: actor.userId } });
      const user = await tx.user.create({ data: { personId: student.personId, loginIdentifier: login } });
      await tx.authToken.create({
        data: { userId: user.id, purpose: 'INVITE', tokenHash: sha256(token), expiresAt: new Date(this.clock.now().getTime() + 7 * 86_400_000) },
      });
      const role = await tx.role.findUniqueOrThrow({ where: { key: 'STUDENT' } });
      await tx.userRole.create({ data: { userId: user.id, roleId: role.id, validFrom: today(this.clock) } });
      await audit(tx, actor, { action: 'student.account_created', entityType: 'student', entityId: studentId });
    });
    try {
      await this.messenger.send({
        channel: 'EMAIL', to: login, subject: 'Your school account',
        text: `The school has set up your account. Choose a password within 7 days:\n${this.config.APP_ORIGIN}/accept-invite#token=${token}`,
      });
    } catch (e) {
      new Logger('PortalService').error(`Student invitation email was not sent: ${e instanceof Error ? e.message : String(e)}`);
      throw errors.unavailable('EMAIL_NOT_SENT', 'The account was created, but the email could not be sent. Try again later.');
    }
    return { invited: true };
  }

  async children(personId: string): Promise<ChildView[]> {
    const links = await this.db.studentGuardian.findMany({
      where: { portalAccess: true, guardian: { personId }, student: { status: { in: ['ACTIVE', 'SUSPENDED'] } } },
      orderBy: { id: 'asc' },
      include: {
        student: {
          include: {
            person: true,
            enrollments: { where: { status: 'ACTIVE' }, orderBy: { joinedOn: 'desc' }, include: { section: { include: { class: true } } } },
          },
        },
      },
    });
    const own = await this.db.student.findFirst({
      where: { personId, status: { in: ['ACTIVE', 'SUSPENDED'] }, id: { notIn: links.map((l) => l.studentId) } },
      include: { person: true, enrollments: { where: { status: 'ACTIVE' }, orderBy: { joinedOn: 'desc' }, include: { section: { include: { class: true } } } } },
    });
    const now = istDate(this.clock.now());
    return [...links.map((l) => l.student), ...(own ? [own] : [])].map((s) => {
      const e = s.enrollments.find((x) => day(x.joinedOn) <= now) ?? s.enrollments[0];
      return {
        id: s.id, firstName: s.person.firstName, lastName: s.person.lastName, admissionNo: s.admissionNo,
        class: e?.section.class.name ?? null, section: e?.section.name ?? null,
      };
    });
  }

  /** 404 unless the student is linked to this person as a guardian with portal access. */
  private async linked(personId: string, studentId: string) {
    const allowed = await this.db.studentGuardian.count({
      where: { studentId, portalAccess: true, guardian: { personId }, student: { status: { in: ['ACTIVE', 'SUSPENDED'] } } },
    });
    if (!allowed) throw errors.notFound();
  }

  async leaveOf(personId: string, studentId: string): Promise<LeaveRequestView[]> {
    await this.linked(personId, studentId);
    const rows = await this.db.studentLeaveRequest.findMany({ where: { studentId }, orderBy: { fromDate: 'desc' } });
    return rows.map((r) => ({ id: r.id, from: day(r.fromDate), to: day(r.toDate), reason: r.reason, status: r.status }));
  }

  async requestLeave(personId: string, studentId: string, input: z.output<typeof createLeaveRequestSchema>, actor: Actor): Promise<LeaveRequestView> {
    await this.linked(personId, studentId);
    const now = day(today(this.clock));
    const back = (n: number) => day(new Date(new Date(now).getTime() - n * 86_400_000));
    if (input.from < back(7)) throw errors.rule('LEAVE_TOO_OLD', 'Leave can be reported for the last 7 days at most. Please contact the school office.');
    if ((new Date(input.to).getTime() - new Date(input.from).getTime()) / 86_400_000 > 60) {
      throw errors.rule('LEAVE_TOO_LONG', 'Leave of more than 60 days needs to be arranged with the school office.');
    }
    return this.db.$transaction(async (tx) => {
      const r = await tx.studentLeaveRequest.create({
        data: { studentId, fromDate: new Date(input.from), toDate: new Date(input.to), reason: input.reason, createdBy: actor.userId },
      });
      // The reason can mention health or family matters, so it is not copied into the audit log.
      await audit(tx, actor, { action: 'student_leave.requested', entityType: 'student', entityId: studentId, after: { from: input.from, to: input.to, by: 'guardian' } });
      return { id: r.id, ...input, status: r.status };
    });
  }

  /** A parent can withdraw a request only while the office has not decided it. */
  async cancelLeave(personId: string, id: string, actor: Actor): Promise<LeaveRequestView> {
    const found = await this.db.studentLeaveRequest.findUnique({ where: { id }, select: { studentId: true } });
    if (!found) throw errors.notFound();
    await this.linked(personId, found.studentId);
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM student_leave_requests WHERE id = ${id}::uuid FOR UPDATE`;
      const before = await tx.studentLeaveRequest.findUniqueOrThrow({ where: { id } });
      if (before.status !== 'PENDING') throw errors.rule('INVALID_TRANSITION', `A leave request that is ${before.status} cannot be withdrawn here. Please contact the school office.`);
      const r = await tx.studentLeaveRequest.update({ where: { id }, data: { status: 'CANCELLED', decidedBy: actor.userId, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'student_leave.decided', entityType: 'student', entityId: r.studentId, before: { status: 'PENDING' }, after: { status: 'CANCELLED' } });
      return { id, from: day(r.fromDate), to: day(r.toDate), reason: r.reason, status: r.status };
    });
  }

  async home(personId: string, studentId: string): Promise<PortalHome> {
    // The link is re-checked on every request; a student id from the client proves nothing.
    if (!(await guardianOrSelf(this.db, personId, studentId))) throw errors.notFound();
    const now = today(this.clock);
    const e = await this.db.enrollment.findFirst({
      where: { studentId, academicYear: { startsOn: { lte: now }, endsOn: { gte: now } } },
      orderBy: { joinedOn: 'desc' },
    });
    if (!e) return { attendance: null };
    const h = await this.attendance.historyOf(studentId, e.academicYearId);
    return {
      attendance: { percent: h.percent, workingDays: h.workingDays, today: h.days.find((d) => d.date === day(now))?.status ?? null },
    };
  }
}

@Controller()
export class PortalController {
  constructor(private readonly portal: PortalService) {}

  @RequirePermission('guardians.manage')
  @Post('students/:id/guardians/:guardianId/invite')
  @HttpCode(200)
  invite(@Param('id', ParseUUIDPipe) id: string, @Param('guardianId', ParseUUIDPipe) guardianId: string, @CurrentActor() actor: Actor) {
    return this.portal.inviteGuardian(id, guardianId, actor);
  }

  @RequirePermission('students.update')
  @Post('students/:id/account')
  @HttpCode(200)
  account(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(studentAccountSchema)) b: z.output<typeof studentAccountSchema>, @CurrentActor() actor: Actor) {
    return this.portal.giveStudentAccount(id, b.email, actor);
  }

  /** Everything under /me is limited to students linked to the caller as a guardian with portal access. */
  @Authenticated()
  @Get('me/children')
  async children(@Auth() ctx: AuthContext) {
    return { items: await this.portal.children(ctx.personId), nextCursor: null };
  }

  @Authenticated()
  @Get('me/children/:id/leave-requests')
  async leave(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return { items: await this.portal.leaveOf(ctx.personId, id), nextCursor: null };
  }

  @Authenticated()
  @Post('me/children/:id/leave-requests')
  requestLeave(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(createLeaveRequestSchema)) b: z.output<typeof createLeaveRequestSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.portal.requestLeave(ctx.personId, id, b, actor);
  }

  @Authenticated()
  @Post('me/leave-requests/:id/cancel')
  @HttpCode(200)
  cancelLeave(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.portal.cancelLeave(ctx.personId, id, actor);
  }

  @Authenticated()
  @Get('me/home')
  home(@Query(new Valid(homeQuerySchema)) q: z.output<typeof homeQuerySchema>, @Auth() ctx: AuthContext) {
    return this.portal.home(ctx.personId, q.student);
  }
}

@Module({ imports: [IamModule, AttendanceModule], controllers: [PortalController], providers: [PortalService] })
export class PortalModule {}
