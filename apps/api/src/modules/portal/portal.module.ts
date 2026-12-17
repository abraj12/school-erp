import { Controller, Get, HttpCode, Inject, Injectable, Logger, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { homeQuerySchema, type ChildView, type PortalHome } from '@erp/contracts';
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
    const now = istDate(this.clock.now());
    return links.map(({ student: s }) => {
      const e = s.enrollments.find((x) => day(x.joinedOn) <= now) ?? s.enrollments[0];
      return {
        id: s.id, firstName: s.person.firstName, lastName: s.person.lastName, admissionNo: s.admissionNo,
        class: e?.section.class.name ?? null, section: e?.section.name ?? null,
      };
    });
  }

  async home(personId: string, studentId: string): Promise<PortalHome> {
    // The link is re-checked on every request; a student id from the client proves nothing.
    const allowed = await this.db.studentGuardian.count({
      where: { studentId, portalAccess: true, guardian: { personId }, student: { status: { in: ['ACTIVE', 'SUSPENDED'] } } },
    });
    if (!allowed) throw errors.notFound();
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

  /** Everything under /me is limited to students linked to the caller as a guardian with portal access. */
  @Authenticated()
  @Get('me/children')
  async children(@Auth() ctx: AuthContext) {
    return { items: await this.portal.children(ctx.personId), nextCursor: null };
  }

  @Authenticated()
  @Get('me/home')
  home(@Query(new Valid(homeQuerySchema)) q: z.output<typeof homeQuerySchema>, @Auth() ctx: AuthContext) {
    return this.portal.home(ctx.personId, q.student);
  }
}

@Module({ imports: [IamModule, AttendanceModule], controllers: [PortalController], providers: [PortalService] })
export class PortalModule {}
