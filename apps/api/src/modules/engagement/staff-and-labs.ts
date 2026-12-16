import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import {
  labBookingSchema, labSchema, reviewTextSchema, staffReviewSchema,
  type LabBookingView, type LabView, type StaffReviewView,
} from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';
import { fullName, isUniqueViolation, list, myEmployee } from '../operations/shared.js';

type In<S extends z.ZodType> = z.output<S>;

@Injectable()
export class StaffAndLabs {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async labs(): Promise<LabView[]> {
    return (await this.db.lab.findMany({ orderBy: { name: 'asc' } })).map((l) => ({ id: l.id, name: l.name }));
  }

  async addLab(name: string, actor: Actor) {
    try {
      return await this.db.lab.create({ data: { name, createdBy: actor.userId }, select: { id: true } });
    } catch (e) {
      if (isUniqueViolation(e)) throw errors.conflict('LAB_EXISTS', 'A laboratory with this name already exists.');
      throw e;
    }
  }

  async bookings(): Promise<LabBookingView[]> {
    const rows = await this.db.labBooking.findMany({ where: { endsAt: { gte: this.clock.now() } }, orderBy: { startsAt: 'asc' }, take: 300, include: { lab: true } });
    return rows.map((b) => ({ id: b.id, lab: b.lab.name, startsAt: b.startsAt.toISOString(), endsAt: b.endsAt.toISOString(), purpose: b.purpose }));
  }

  async book(input: In<typeof labBookingSchema>, userId: string) {
    if (!(await this.db.lab.count({ where: { id: input.labId } }))) throw errors.notFound();
    try {
      return await this.db.labBooking.create({ data: { labId: input.labId, startsAt: new Date(input.startsAt), endsAt: new Date(input.endsAt), purpose: input.purpose, createdBy: userId }, select: { id: true } });
    } catch (e) {
      if (e instanceof Error && /lab_bookings_no_overlap|23P01/.test(e.message)) throw errors.rule('LAB_TAKEN', 'This laboratory is already booked for part of that time.');
      throw e;
    }
  }

  private async views(where: Prisma.StaffReviewWhereInput, viewer: { personId: string; hr: boolean }): Promise<StaffReviewView[]> {
    const rows = await this.db.staffReview.findMany({ where, orderBy: { id: 'desc' }, take: 500, include: { employee: { include: { person: true } }, reviewer: { include: { person: true } } } });
    return rows.map((r) => {
      // Being HR does not make somebody HR for the review of themselves.
      const role = r.employee.personId === viewer.personId ? 'SUBJECT' as const : viewer.hr ? 'HR' as const : 'REVIEWER' as const;
      return {
        id: r.id, employee: fullName(r.employee.person), reviewer: fullName(r.reviewer.person), period: r.period, status: r.status, role,
        selfText: r.selfText,
        // The person being reviewed sees the reviewer's words only once HR has shared them.
        reviewText: role === 'SUBJECT' && r.status !== 'SHARED' ? null : r.reviewText,
      };
    });
  }

  allReviews(personId: string) {
    return this.views({}, { personId, hr: true });
  }

  myReviews(personId: string) {
    return this.views({ OR: [{ employee: { personId } }, { reviewer: { personId } }] }, { personId, hr: false });
  }

  async createReview(input: In<typeof staffReviewSchema>, actor: Actor) {
    if (input.employeeId === input.reviewerEmployeeId) throw errors.rule('SELF_REVIEW', 'Choose somebody else to write the review.');
    if ((await this.db.employee.count({ where: { id: { in: [input.employeeId, input.reviewerEmployeeId] }, status: { in: ['ACTIVE', 'ON_NOTICE'] } } })) !== 2) throw errors.notFound();
    try {
      return await this.db.staffReview.create({ data: { employeeId: input.employeeId, reviewerId: input.reviewerEmployeeId, period: input.period, createdBy: actor.userId }, select: { id: true } });
    } catch (e) {
      if (isUniqueViolation(e)) throw errors.conflict('REVIEW_EXISTS', 'This person already has a review for that period.');
      throw e;
    }
  }

  async writeSelf(id: string, text: string, auth: AuthContext) {
    const me = await myEmployee(this.db, auth.personId);
    if (!(await this.db.staffReview.count({ where: { id, employeeId: me.id } }))) throw errors.notFound();
    const r = await this.db.staffReview.updateMany({ where: { id, status: 'SELF_DUE' }, data: { selfText: text, status: 'REVIEW_DUE', updatedBy: auth.userId } });
    if (r.count === 0) throw errors.rule('INVALID_TRANSITION', 'Your part of this review has already been handed in.');
    return { id };
  }

  async writeReview(id: string, text: string, auth: AuthContext) {
    const me = await myEmployee(this.db, auth.personId);
    if (!(await this.db.staffReview.count({ where: { id, reviewerId: me.id } }))) throw errors.notFound();
    const r = await this.db.staffReview.updateMany({ where: { id, status: 'REVIEW_DUE' }, data: { reviewText: text, status: 'DONE', updatedBy: auth.userId } });
    if (r.count === 0) throw errors.rule('INVALID_TRANSITION', 'The review can be written after the person has written their own part, and only once.');
    return { id };
  }

  async share(id: string, auth: AuthContext, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      if (await tx.staffReview.count({ where: { id, employee: { personId: auth.personId } } })) throw errors.rule('SELF_APPROVAL', 'Somebody else has to share a review that is about you.');
      const r = await tx.staffReview.updateMany({ where: { id, status: 'DONE' }, data: { status: 'SHARED', updatedBy: actor.userId } });
      if (r.count === 0) throw errors.rule('INVALID_TRANSITION', 'A review can be shared once both parts have been written.');
      await audit(tx, actor, { action: 'staff_review.shared', entityType: 'staff_review', entityId: id });
      return { id };
    });
  }
}

@Controller()
export class StaffAndLabsController {
  constructor(private readonly service: StaffAndLabs) {}

  /** Any member of staff may see and book the laboratories. */
  @RequirePermission('requisitions.create')
  @Get('labs')
  async labs() {
    return list(await this.service.labs());
  }

  @RequirePermission('labs.manage')
  @Post('labs')
  addLab(@Body(new Valid(labSchema)) b: In<typeof labSchema>, @CurrentActor() actor: Actor) {
    return this.service.addLab(b.name, actor);
  }

  @RequirePermission('requisitions.create')
  @Get('lab-bookings')
  async bookings() {
    return list(await this.service.bookings());
  }

  @RequirePermission('requisitions.create')
  @Post('lab-bookings')
  book(@Body(new Valid(labBookingSchema)) b: In<typeof labBookingSchema>, @Auth() ctx: AuthContext) {
    return this.service.book(b, ctx.userId);
  }

  @RequirePermission('staff_reviews.manage')
  @Get('staff-reviews')
  async allReviews(@Auth() ctx: AuthContext) {
    return list(await this.service.allReviews(ctx.personId));
  }

  @RequirePermission('staff_reviews.manage')
  @Post('staff-reviews')
  createReview(@Body(new Valid(staffReviewSchema)) b: In<typeof staffReviewSchema>, @CurrentActor() actor: Actor) {
    return this.service.createReview(b, actor);
  }

  @RequirePermission('staff_reviews.manage')
  @Post('staff-reviews/:id/share')
  @HttpCode(200)
  share(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.service.share(id, ctx, actor);
  }

  /** Reviews of the caller, and reviews the caller has been asked to write. */
  @Authenticated()
  @Get('me/staff-reviews')
  async myReviews(@Auth() ctx: AuthContext) {
    return list(await this.service.myReviews(ctx.personId));
  }

  @Authenticated()
  @Post('me/staff-reviews/:id/self')
  @HttpCode(200)
  self(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(reviewTextSchema)) b: In<typeof reviewTextSchema>, @Auth() ctx: AuthContext) {
    return this.service.writeSelf(id, b.text, ctx);
  }

  @Authenticated()
  @Post('me/staff-reviews/:id/review')
  @HttpCode(200)
  review(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(reviewTextSchema)) b: In<typeof reviewTextSchema>, @Auth() ctx: AuthContext) {
    return this.service.writeReview(id, b.text, ctx);
  }
}
