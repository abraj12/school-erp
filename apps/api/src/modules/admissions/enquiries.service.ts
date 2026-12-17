import { Inject, Injectable } from '@nestjs/common';
import type {
  EnquiryListItem, EnquiryOptions, EnquiryView,
  createEnquirySchema, createFollowupSchema, enquiryQuerySchema, enquiryTransitionSchema,
} from '@erp/contracts';
import type { z } from 'zod';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import type { Actor } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Prisma, type EnquiryStatus } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { day } from '../calendar/working-days.js';

type In<S extends z.ZodType> = z.output<S>;

const OPEN: EnquiryStatus[] = ['NEW', 'CONTACTED', 'VISIT_SCHEDULED'];
const NEXT: Record<EnquiryStatus, readonly EnquiryStatus[]> = {
  NEW: ['CONTACTED', 'CLOSED_LOST'],
  CONTACTED: ['VISIT_SCHEDULED', 'CLOSED_LOST'],
  VISIT_SCHEDULED: ['CLOSED_LOST'],
  APPLIED: [],
  CLOSED_LOST: [],
};

type Row = Prisma.EnquiryGetPayload<{ include: { class: true } }>;
const item = (e: Row): EnquiryListItem => ({
  id: e.id, childName: e.childName, className: e.class.name, contactName: e.contactName,
  contactPhone: e.contactPhone, source: e.source, status: e.status, createdAt: e.createdAt.toISOString(),
});

@Injectable()
export class EnquiriesService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async options(): Promise<EnquiryOptions> {
    const classes = await this.db.schoolClass.findMany({ where: { archivedAt: null }, orderBy: { level: 'asc' }, select: { id: true, name: true } });
    const years = await this.db.academicYear.findMany({ where: { status: { in: ['PLANNED', 'ACTIVE'] } }, orderBy: { startsOn: 'asc' }, select: { id: true, name: true } });
    return { classes, years };
  }

  /** Returns the open enquiry for this phone, child and year, creating it if there is none. */
  async capture(input: In<typeof createEnquirySchema>, actor: Actor): Promise<{ id: string }> {
    const find = () => this.db.$queryRaw<{ id: string }[]>`
      SELECT id FROM enquiries
      WHERE contact_phone = ${input.contactPhone}
        AND lower(btrim(child_name)) = lower(btrim(${input.childName}))
        AND academic_year_id = ${input.academicYearId}::uuid
        AND status IN ('NEW', 'CONTACTED', 'VISIT_SCHEDULED')`;
    const [existing] = await find();
    if (existing) return existing;
    if (!(await this.db.schoolClass.count({ where: { id: input.classId } }))) throw errors.notFound();
    if (!(await this.db.academicYear.count({ where: { id: input.academicYearId, status: { not: 'CLOSED' } } }))) throw errors.notFound();
    try {
      return await this.db.$transaction(async (tx) => {
        const e = await tx.enquiry.create({
          data: { ...input, contactEmail: input.contactEmail ?? null, createdBy: actor.userId },
          select: { id: true },
        });
        await audit(tx, actor, { action: 'enquiry.created', entityType: 'enquiry', entityId: e.id, after: { source: input.source } });
        return e;
      });
    } catch (e) {
      // Lost a race with an identical submission: the unique index kept one, so return it.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const [winner] = await find();
        if (winner) return winner;
      }
      throw e;
    }
  }

  async list(q: In<typeof enquiryQuerySchema>) {
    const rows = await this.db.enquiry.findMany({
      where: q.status ? { status: q.status } : {},
      orderBy: { id: 'desc' },
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      include: { class: true },
    });
    const items = rows.slice(0, q.limit);
    return { items: items.map(item), nextCursor: rows.length > q.limit ? items.at(-1)!.id : null };
  }

  async get(id: string): Promise<EnquiryView> {
    const e = await this.db.enquiry.findUnique({
      where: { id },
      include: { class: true, followups: { orderBy: { dueOn: 'asc' } } },
    });
    if (!e) throw errors.notFound();
    const officer = e.assignedTo ? await this.db.user.findUnique({ where: { id: e.assignedTo }, include: { person: true } }) : null;
    return {
      ...item(e), contactEmail: e.contactEmail, lostReason: e.lostReason,
      assignedTo: officer ? { id: officer.id, name: [officer.person.firstName, officer.person.lastName].filter(Boolean).join(' ') } : null,
      followups: e.followups.map((f) => ({ id: f.id, dueOn: day(f.dueOn), note: f.note, done: f.doneAt !== null })),
    };
  }

  private handlesEnquiries() {
    return { status: 'ACTIVE' as const, role: { permissions: { some: { permission: { key: 'enquiries.manage' } } } }, user: { status: 'ACTIVE' as const } };
  }

  async officers(): Promise<{ id: string; name: string }[]> {
    const rows = await this.db.userRole.findMany({ where: this.handlesEnquiries(), distinct: ['userId'], include: { user: { include: { person: true } } } });
    return rows.map((r) => ({ id: r.userId, name: [r.user.person.firstName, r.user.person.lastName].filter(Boolean).join(' ') })).sort((a, b) => a.name.localeCompare(b.name));
  }

  async assign(id: string, assignedTo: string | null, actor: Actor): Promise<EnquiryView> {
    await this.db.$transaction(async (tx) => {
      if (!(await tx.enquiry.count({ where: { id } }))) throw errors.notFound();
      if (assignedTo && !(await tx.userRole.count({ where: { ...this.handlesEnquiries(), userId: assignedTo } }))) {
        throw errors.rule('NOT_AN_OFFICER', 'Choose somebody who handles admission enquiries.');
      }
      await tx.enquiry.update({ where: { id }, data: { assignedTo, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'enquiry.assigned', entityType: 'enquiry', entityId: id, after: { assignedTo } });
    });
    return this.get(id);
  }

  async completeFollowup(id: string, followupId: string, actor: Actor) {
    const r = await this.db.enquiryFollowup.updateMany({ where: { id: followupId, enquiryId: id }, data: { doneAt: new Date(), updatedBy: actor.userId } });
    if (r.count === 0) throw errors.notFound();
    return { id: followupId };
  }

  async transition(id: string, input: In<typeof enquiryTransitionSchema>, actor: Actor): Promise<EnquiryView> {
    await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM enquiries WHERE id = ${id}::uuid FOR UPDATE`;
      const e = await tx.enquiry.findUnique({ where: { id } });
      if (!e) throw errors.notFound();
      if (!NEXT[e.status].includes(input.to)) throw errors.rule('INVALID_TRANSITION', `An enquiry that is ${e.status} cannot become ${input.to}.`);
      await tx.enquiry.update({ where: { id }, data: { status: input.to, lostReason: input.lostReason ?? null, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'enquiry.transitioned', entityType: 'enquiry', entityId: id, before: { status: e.status }, after: { status: input.to } });
    });
    return this.get(id);
  }

  async addFollowup(id: string, input: In<typeof createFollowupSchema>, actor: Actor): Promise<{ id: string }> {
    const open = await this.db.enquiry.count({ where: { id, status: { in: OPEN } } });
    if (!open) throw errors.notFound();
    return this.db.enquiryFollowup.create({
      data: { enquiryId: id, dueOn: new Date(input.dueOn), note: input.note, createdBy: actor.userId },
      select: { id: true },
    });
  }
}
