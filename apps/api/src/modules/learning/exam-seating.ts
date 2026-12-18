import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Query, StreamableFile } from '@nestjs/common';
import { admitCardQuery, seatingSchema, type ExamStatus, type SeatView } from '@erp/contracts';
import PDFDocument from 'pdfkit';
import type { z } from 'zod';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { CurrentActor, type Actor } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { audit } from '../audit/index.js';
import { day } from '../calendar/working-days.js';
import { RequirePermission } from '../iam/http/decorators.js';

type In<S extends z.ZodType> = z.output<S>;
const SEATING_OPEN: ExamStatus[] = ['DRAFT', 'SCHEDULED', 'IN_PROGRESS'];

@Injectable()
export class ExamSeating {
  constructor(@Inject(DB) private readonly db: Db) {}

  private async exam(id: string) {
    const exam = await this.db.exam.findUnique({ where: { id }, include: { papers: { select: { classSubject: { select: { classId: true } } } } } });
    if (!exam) throw errors.notFound();
    return exam;
  }

  /**
   * Seats everyone sitting the exam, section by section and by name, filling the rooms in the order given.
   * Classes are alternated so that neighbours are not taking the same paper.
   */
  async plan(examId: string, roomIds: string[], actor: Actor) {
    const exam = await this.exam(examId);
    if (!SEATING_OPEN.includes(exam.status)) throw errors.rule('SEATING_CLOSED', 'Seating cannot be changed once marks are being entered.');
    const rooms = await this.db.room.findMany({ where: { id: { in: roomIds }, archivedAt: null } });
    if (rooms.length !== roomIds.length) throw errors.notFound();
    const order = new Map(roomIds.map((id, i) => [id, i]));
    rooms.sort((a, b) => order.get(a.id)! - order.get(b.id)!);

    const classIds = [...new Set(exam.papers.map((p) => p.classSubject.classId))];
    const enrollments = await this.db.enrollment.findMany({
      where: { status: 'ACTIVE', student: { status: 'ACTIVE' }, section: { classId: { in: classIds }, academicYearId: exam.academicYearId } },
      include: { section: { include: { class: true } }, student: { include: { person: true } } },
    });
    const byClass = new Map<string, typeof enrollments>();
    for (const e of enrollments) byClass.set(e.section.classId, [...(byClass.get(e.section.classId) ?? []), e]);
    const queues = [...byClass.values()]
      .sort((a, b) => a[0]!.section.class.level - b[0]!.section.class.level)
      .map((q) => q.sort((a, b) => a.section.name.localeCompare(b.section.name) || a.student.person.firstName.localeCompare(b.student.person.firstName) || a.id.localeCompare(b.id)));
    const sequence: typeof enrollments = [];
    for (let i = 0; sequence.length < enrollments.length; i++) for (const q of queues) if (q[i]) sequence.push(q[i]!);

    const capacity = rooms.reduce((n, r) => n + r.capacity, 0);
    if (sequence.length > capacity) {
      throw errors.rule('NOT_ENOUGH_SEATS', `${sequence.length} students are sitting this exam but these rooms seat only ${capacity}.`);
    }
    const seats: { examId: string; enrollmentId: string; roomId: string; seatNo: number; createdBy: string | null }[] = [];
    let at = 0;
    for (const room of rooms) {
      for (let seatNo = 1; seatNo <= room.capacity && at < sequence.length; seatNo++) {
        seats.push({ examId, enrollmentId: sequence[at++]!.id, roomId: room.id, seatNo, createdBy: actor.userId });
      }
    }
    await this.db.$transaction(async (tx) => {
      await tx.examSeat.deleteMany({ where: { examId } });
      await tx.examSeat.createMany({ data: seats });
      await audit(tx, actor, { action: 'exam.seating_planned', entityType: 'exam', entityId: examId, after: { students: seats.length, rooms: rooms.length } });
    });
    return { students: seats.length, rooms: rooms.length };
  }

  private async seatRows(examId: string, where: object = {}): Promise<SeatView[]> {
    const rows = await this.db.examSeat.findMany({
      where: { examId, ...where },
      include: { room: true, enrollment: { include: { section: { include: { class: true } }, student: { include: { person: true } } } } },
    });
    return rows
      .map((r) => ({
        roomId: r.roomId, room: r.room.code, seatNo: r.seatNo, enrollmentId: r.enrollmentId,
        firstName: r.enrollment.student.person.firstName, lastName: r.enrollment.student.person.lastName, admissionNo: r.enrollment.student.admissionNo,
        class: r.enrollment.section.class.name, section: r.enrollment.section.name,
      }))
      .sort((a, b) => a.room.localeCompare(b.room) || a.seatNo - b.seatNo);
  }

  async seating(examId: string): Promise<SeatView[]> {
    await this.exam(examId);
    return this.seatRows(examId);
  }

  async admitCards(examId: string, classId: string, sectionId?: string): Promise<StreamableFile> {
    const exam = await this.db.exam.findUnique({ where: { id: examId } });
    if (!exam) throw errors.notFound();
    if (exam.status === 'DRAFT') throw errors.rule('NOT_SCHEDULED', 'Admit cards can be printed once the exam has been scheduled.');
    const papers = await this.db.examPaper.findMany({
      where: { examId, classSubject: { classId } }, include: { classSubject: { include: { subject: true, class: true } } },
      orderBy: [{ date: 'asc' }, { startsAt: 'asc' }],
    });
    if (papers.length === 0) throw errors.notFound();
    const enrollments = await this.db.enrollment.findMany({
      where: { status: 'ACTIVE', student: { status: 'ACTIVE' }, section: { classId, academicYearId: exam.academicYearId }, ...(sectionId ? { sectionId } : {}) },
      include: { section: { include: { class: true } }, student: { include: { person: true } }, examSeats: { where: { examId }, include: { room: true } } },
      orderBy: [{ section: { name: 'asc' } }, { student: { person: { firstName: 'asc' } } }, { id: 'asc' }],
    });
    if (enrollments.length === 0) throw errors.notFound();
    const school = await this.db.schoolProfile.findFirst({ select: { name: true } });
    const date = (d: Date) => new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'UTC' }).format(d);

    const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Admit cards, ${exam.name}` } });
    const chunks: Buffer[] = [];
    doc.on('data', (x: Buffer) => chunks.push(x));
    const done = new Promise<Buffer>((resolve, reject) => {
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });
    enrollments.forEach((e, i) => {
      if (i > 0) doc.addPage();
      const p = e.student.person;
      const seat = e.examSeats[0];
      doc.font('Helvetica-Bold').fontSize(16).text(school?.name ?? 'School', { align: 'center' }).moveDown(0.5);
      doc.fontSize(13).text('Admit card', { align: 'center' }).moveDown(1.5);
      doc.fontSize(11).text(exam.name).moveDown(0.5);
      doc.font('Helvetica').text(`Name: ${[p.firstName, p.lastName].filter(Boolean).join(' ')}`);
      doc.text(`Admission number: ${e.student.admissionNo}`);
      doc.text(`Class: ${e.section.class.name} ${e.section.name}`);
      doc.text(seat ? `Room: ${seat.room.code}, seat ${seat.seatNo}` : 'Room and seat: to be announced').moveDown();
      doc.font('Helvetica-Bold').text('Schedule').moveDown(0.3);
      doc.font('Helvetica');
      for (const paper of papers) {
        doc.text(`${paper.classSubject.subject.name}: ${date(paper.date)}, ${paper.startsAt}, ${paper.durationMin} minutes`);
      }
      doc.moveDown(2).fontSize(9).text('Bring this card to every paper. Mobile phones and smart watches are not allowed in the exam room.');
    });
    doc.end();
    return new StreamableFile(await done, { type: 'application/pdf', disposition: `attachment; filename="admit-cards-${day(exam.createdAt)}.pdf"` });
  }
}

@Controller()
export class ExamSeatingController {
  constructor(private readonly seating: ExamSeating) {}

  @RequirePermission('exams.manage')
  @Post('exams/:id/seating')
  @HttpCode(200)
  plan(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(seatingSchema)) b: In<typeof seatingSchema>, @CurrentActor() actor: Actor) {
    return this.seating.plan(id, b.roomIds, actor);
  }

  @RequirePermission('exams.manage')
  @Get('exams/:id/seating')
  async list(@Param('id', ParseUUIDPipe) id: string) {
    return { items: await this.seating.seating(id), nextCursor: null };
  }

  @RequirePermission('exams.manage')
  @Get('exams/:id/admit-cards')
  admitCards(@Param('id', ParseUUIDPipe) id: string, @Query(new Valid(admitCardQuery)) q: In<typeof admitCardQuery>) {
    return this.seating.admitCards(id, q.classId, q.sectionId);
  }
}
