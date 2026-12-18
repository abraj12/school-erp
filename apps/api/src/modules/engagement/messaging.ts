import { Body, Controller, Get, HttpCode, Inject, Injectable, OnModuleInit, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { messageSchema, moderationReasonSchema, startConversationSchema, type AttachedFileView, type ConversationListItem, type ConversationView, type ReviewerThread, type TeacherOption } from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { audit } from '../audit/index.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';
import { FilesService } from '../files/application/files.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { fullName, list } from '../operations/shared.js';
import { linkedChild, teachingNow } from './shared.js';

type In<S extends z.ZodType> = z.output<S>;

const MESSAGE_FILE = 'message';

@Injectable()
export class Messaging implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly notifications: NotificationsService,
    private readonly files: FilesService,
  ) {}

  onModuleInit() {
    // Only the two people in the thread, and reviewers, and never once a message has been hidden.
    this.files.registerOwner(MESSAGE_FILE, async (id, auth) => {
      const m = await this.db.message.findUnique({ where: { id }, include: { conversation: { include: { employee: true } } } });
      if (!m || m.hiddenAt) return false;
      if (auth.permissions.has('conversations.review')) return true;
      const c = m.conversation;
      if (c.guardianPersonId === auth.personId) return (await this.db.studentGuardian.count({ where: { studentId: c.studentId, portalAccess: true, guardian: { personId: auth.personId } } })) > 0;
      return c.employee.personId === auth.personId && (c.employee.status === 'ACTIVE' || c.employee.status === 'ON_NOTICE');
    });
  }

  async teachersOf(personId: string, studentId: string): Promise<TeacherOption[]> {
    const e = await linkedChild(this.db, personId, studentId);
    if (!e) return [];
    const rows = await this.db.teachingAssignment.findMany({
      where: { sectionId: e.sectionId, validFrom: { lte: this.clock.now() }, OR: [{ validUntil: null }, { validUntil: { gte: this.clock.now() } }], employee: { status: { in: ['ACTIVE', 'ON_NOTICE'] } } },
      include: { employee: { include: { person: true } }, subject: true },
    });
    const by = new Map<string, TeacherOption>();
    for (const a of rows) {
      const t = by.get(a.employeeId) ?? { id: a.employeeId, name: fullName(a.employee.person), subjects: [] };
      if (!t.subjects.includes(a.subject.name)) t.subjects.push(a.subject.name);
      by.set(a.employeeId, t);
    }
    return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  private async teaches(personId: string, studentId: string) {
    return (await this.db.teachingAssignment.count({ where: { ...teachingNow(this.clock, personId), section: { enrollments: { some: { studentId, status: 'ACTIVE' } } } } })) > 0;
  }

  /** The thread, if the caller is its parent (who still has access) or its teacher. Otherwise it does not exist. */
  private async mine(id: string, personId: string) {
    const c = await this.db.conversation.findUnique({ where: { id }, include: { employee: true } });
    if (!c) throw errors.notFound();
    if (c.employee.personId === personId && (c.employee.status === 'ACTIVE' || c.employee.status === 'ON_NOTICE')) return { c, fromStaff: true };
    if (c.guardianPersonId === personId) {
      await linkedChild(this.db, personId, c.studentId);
      return { c, fromStaff: false };
    }
    throw errors.notFound();
  }

  private async add(conversationId: string, body: string, fromStaff: boolean, recipientPersonId: string, actor: Actor, fileIds: string[] = []) {
    // The message and its files are saved together: a file that cannot be used means nothing is sent.
    const m = await this.db.$transaction(async (tx) => {
      const created = await tx.message.create({ data: { conversationId, body, fromStaff, createdBy: actor.userId }, select: { id: true } });
      for (const fileId of fileIds) await this.files.attach(tx, fileId, { type: MESSAGE_FILE, id: created.id, classification: 'CONFIDENTIAL' }, actor);
      return created;
    });
    // Deliberately says nothing about the content: notifications travel by email and appear on locked phones.
    await this.notifications.notify({ eventKey: 'message.received', personId: recipientPersonId, dedupeKey: `message:${m.id}`, title: 'You have a new message', body: 'Open Messages to read it.', channels: [] });
    return m;
  }

  async start(input: In<typeof startConversationSchema>, auth: AuthContext, actor: Actor) {
    const teachers = await this.teachersOf(auth.personId, input.studentId);
    if (!teachers.some((t) => t.id === input.employeeId)) throw errors.notFound();
    const key = { studentId: input.studentId, employeeId: input.employeeId, guardianPersonId: auth.personId };
    const c = await this.db.conversation.upsert({ where: { studentId_employeeId_guardianPersonId: key }, create: { ...key, createdBy: auth.userId }, update: {}, include: { employee: true } });
    await this.add(c.id, input.body, false, c.employee.personId, actor, input.fileIds);
    return { id: c.id };
  }

  async threads(personId: string): Promise<ConversationListItem[]> {
    const rows = await this.db.conversation.findMany({
      where: { OR: [{ employee: { personId, status: { in: ['ACTIVE', 'ON_NOTICE'] } } }, { guardianPersonId: personId, student: { guardians: { some: { portalAccess: true, guardian: { personId } } } } }] },
      orderBy: { updatedAt: 'desc' }, take: 200,
      include: { student: { include: { person: true } }, employee: { include: { person: true } }, guardianPerson: true },
    });
    return rows.map((c) => ({ id: c.id, student: fullName(c.student.person), with: fullName(c.employee.personId === personId ? c.guardianPerson : c.employee.person) }));
  }

  private async view(id: string, personId: string | null): Promise<ConversationView> {
    const c = await this.db.conversation.findUniqueOrThrow({
      where: { id },
      include: { student: { include: { person: true } }, employee: { include: { person: true } }, guardianPerson: true, messageConversation: { where: { hiddenAt: null }, orderBy: { id: 'asc' } } },
    });
    const attached = await this.db.file.findMany({ where: { ownerType: MESSAGE_FILE, ownerId: { in: c.messageConversation.map((m) => m.id) } }, orderBy: { linkedAt: 'asc' } });
    const viewerIsStaff = personId !== null && c.employee.personId === personId;
    // The sender sees what they sent while it is still being checked; the other side sees it only once it is clean.
    const filesOf = (m: { id: string; fromStaff: boolean }): AttachedFileView[] =>
      attached
        .filter((f) => f.ownerId === m.id && (f.scanStatus === 'CLEAN' || (personId !== null && m.fromStaff === viewerIsStaff && f.scanStatus === 'PENDING')))
        .map((f) => ({ id: f.id, name: f.originalName, scan: f.scanStatus }));
    return {
      id, student: fullName(c.student.person), with: fullName(c.employee.personId === personId ? c.guardianPerson : c.employee.person),
      messages: c.messageConversation.map((m) => ({ id: m.id, body: m.body, fromStaff: m.fromStaff, at: m.createdAt.toISOString(), files: filesOf(m) })),
    };
  }

  async read(id: string, personId: string) {
    await this.mine(id, personId);
    return this.view(id, personId);
  }

  async reply(id: string, body: string, fileIds: string[] | undefined, auth: AuthContext, actor: Actor) {
    const { c, fromStaff } = await this.mine(id, auth.personId);
    if (fromStaff && !(await this.teaches(auth.personId, c.studentId))) throw errors.rule('NO_LONGER_TEACHES', 'You no longer teach this child, so this conversation is closed to new messages from you.');
    return this.add(id, body, fromStaff, fromStaff ? c.guardianPersonId : c.employee.personId, actor, fileIds);
  }

  /** Who is talking to whom, and how much. The words are read only through `review`, which asks for a reason and is logged. */
  async allThreads(): Promise<ReviewerThread[]> {
    const rows = await this.db.conversation.findMany({
      orderBy: { updatedAt: 'desc' }, take: 300,
      include: { student: { include: { person: true } }, employee: { include: { person: true } }, guardianPerson: true, messageConversation: { where: { hiddenAt: null }, select: { createdAt: true }, orderBy: { id: 'desc' } } },
    });
    return rows.map((c) => ({
      id: c.id, student: fullName(c.student.person), parent: fullName(c.guardianPerson), teacher: fullName(c.employee.person),
      messages: c.messageConversation.length, lastAt: c.messageConversation[0]?.createdAt.toISOString() ?? null,
    }));
  }

  async review(id: string, reason: string, actor: Actor) {
    if (!(await this.db.conversation.count({ where: { id } }))) throw errors.notFound();
    await this.db.$transaction((tx) => audit(tx, actor, { action: 'conversation.reviewed', entityType: 'conversation', entityId: id, reason }));
    return this.view(id, null);
  }

  async hide(messageId: string, reason: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.message.updateMany({ where: { id: messageId, hiddenAt: null }, data: { hiddenAt: this.clock.now(), updatedBy: actor.userId } });
      if (r.count === 0) throw errors.notFound();
      await audit(tx, actor, { action: 'message.hidden', entityType: 'message', entityId: messageId, reason });
      return { id: messageId };
    });
  }
}

@Controller()
export class MessagingController {
  constructor(private readonly messaging: Messaging) {}

  /** Only the teachers of a child the caller is linked to. */
  @Authenticated()
  @Get('me/children/:id/teachers')
  async teachers(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return list(await this.messaging.teachersOf(ctx.personId, id));
  }

  @Authenticated()
  @Post('me/conversations')
  start(@Body(new Valid(startConversationSchema)) b: In<typeof startConversationSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.messaging.start(b, ctx, actor);
  }

  @Authenticated()
  @Get('me/conversations')
  async threads(@Auth() ctx: AuthContext) {
    return list(await this.messaging.threads(ctx.personId));
  }

  @Authenticated()
  @Get('me/conversations/:id')
  read(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return this.messaging.read(id, ctx.personId);
  }

  @Authenticated()
  @Post('me/conversations/:id/messages')
  reply(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(messageSchema)) b: In<typeof messageSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.messaging.reply(id, b.body, b.fileIds, ctx, actor);
  }

  @RequirePermission('conversations.review')
  @Get('conversations')
  async all() {
    return list(await this.messaging.allThreads());
  }

  @RequirePermission('conversations.review')
  @Post('conversations/:id/review')
  @HttpCode(200)
  review(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(moderationReasonSchema)) b: In<typeof moderationReasonSchema>, @CurrentActor() actor: Actor) {
    return this.messaging.review(id, b.reason, actor);
  }

  @RequirePermission('conversations.review')
  @Post('messages/:id/hide')
  @HttpCode(200)
  hide(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(moderationReasonSchema)) b: In<typeof moderationReasonSchema>, @CurrentActor() actor: Actor) {
    return this.messaging.hide(id, b.reason, actor);
  }
}
