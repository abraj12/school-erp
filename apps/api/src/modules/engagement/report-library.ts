import { Controller, Get, Inject, Injectable, Param, StreamableFile } from '@nestjs/common';
import type { ReportEntry, ReportResult } from '@erp/contracts';
import PDFDocument from 'pdfkit';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { audit } from '../audit/index.js';
import { istDate } from '../calendar/working-days.js';
import { Authenticated } from '../iam/http/decorators.js';
import { fullName, list } from '../operations/shared.js';

/** The reports on offer, and the school-wide permission each one needs: whole-school figures are not for somebody who sees only their own classes. */
const CATALOG: (ReportEntry & { needs: string })[] = [
  { key: 'STUDENTS', title: 'Students', description: 'Every child at school with their class and section.', needs: 'students.read' },
  { key: 'STAFF', title: 'Staff', description: 'Every member of staff with their post and department.', needs: 'employees.read' },
  { key: 'FEES_OUTSTANDING', title: 'Fees outstanding', description: 'What each child still owes, over all unpaid invoices.', needs: 'invoices.read' },
];

@Injectable()
export class ReportLibrary {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  catalog(auth: AuthContext): ReportEntry[] {
    return CATALOG.filter((r) => auth.permissions.has(r.needs)).map(({ key, title, description }) => ({ key, title, description }));
  }

  private entry(key: string, auth: AuthContext) {
    const e = CATALOG.find((r) => r.key === key);
    if (!e) throw errors.notFound();
    if (!auth.permissions.has(e.needs)) throw errors.forbidden();
    return e;
  }

  private async rows(key: ReportEntry['key']): Promise<Pick<ReportResult, 'columns' | 'rows'>> {
    if (key === 'STUDENTS') {
      const students = await this.db.student.findMany({
        where: { status: 'ACTIVE' }, orderBy: [{ admissionNo: 'asc' }], include: { person: true, enrollments: { where: { status: 'ACTIVE' }, include: { section: { include: { class: true } } }, take: 1 } },
      });
      return {
        columns: ['Admission number', 'Name', 'Class', 'Section'],
        rows: students.map((s) => [s.admissionNo, fullName(s.person), s.enrollments[0]?.section.class.name ?? '', s.enrollments[0]?.section.name ?? '']),
      };
    }
    if (key === 'STAFF') {
      const staff = await this.db.employee.findMany({ where: { status: { in: ['ACTIVE', 'ON_NOTICE'] } }, orderBy: { employeeCode: 'asc' }, include: { person: true, department: true } });
      return { columns: ['Code', 'Name', 'Post', 'Department'], rows: staff.map((e) => [e.employeeCode, fullName(e.person), e.designation, e.department?.name ?? '']) };
    }
    const invoices = await this.db.invoice.findMany({ where: { status: { in: ['ISSUED', 'PARTIALLY_PAID'] } }, select: { studentId: true, total: true, paid: true } });
    const owed = new Map<string, { count: number; paise: bigint }>();
    for (const i of invoices) {
      const o = owed.get(i.studentId) ?? { count: 0, paise: 0n };
      owed.set(i.studentId, { count: o.count + 1, paise: o.paise + (i.total - i.paid) });
    }
    const students = await this.db.student.findMany({ where: { id: { in: [...owed.keys()] } }, include: { person: true }, orderBy: { admissionNo: 'asc' } });
    return {
      columns: ['Admission number', 'Name', 'Invoices', 'Outstanding (₹)'],
      rows: students.map((s) => [s.admissionNo, fullName(s.person), owed.get(s.id)!.count, Number(owed.get(s.id)!.paise) / 100]),
    };
  }

  async run(key: string, auth: AuthContext, actor: Actor, how: 'run' | 'pdf' = 'run'): Promise<ReportResult> {
    const e = this.entry(key, auth);
    const r = await this.rows(e.key);
    // Reports carry names of children and staff, so who took one out, and when, is kept.
    await this.db.$transaction((tx) => audit(tx, actor, { action: `report.${how}`, entityType: 'report', entityId: actor.userId!, reason: e.key, after: { rows: r.rows.length } }));
    return { key: e.key, title: e.title, ...r };
  }

  async pdf(key: string, auth: AuthContext, actor: Actor): Promise<StreamableFile> {
    const r = await this.run(key, auth, actor, 'pdf');
    const school = await this.db.schoolProfile.findFirst({ select: { name: true } });
    const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: r.title } });
    const chunks: Buffer[] = [];
    doc.on('data', (x: Buffer) => chunks.push(x));
    const done = new Promise<Buffer>((resolve, reject) => {
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });
    doc.font('Helvetica-Bold').fontSize(14).text(school?.name ?? 'School', { align: 'center' });
    doc.fontSize(12).text(r.title, { align: 'center' });
    doc.font('Helvetica').fontSize(8).text(`Printed on ${istDate(this.clock.now())}`, { align: 'center' }).moveDown();
    const width = (doc.page.width - 80) / r.columns.length;
    const line = (cells: (string | number)[], bold: boolean) => {
      if (doc.y > doc.page.height - 60) doc.addPage();
      const y = doc.y;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9);
      cells.forEach((c, i) => doc.text(String(c), 40 + i * width, y, { width: width - 6, lineBreak: false, ellipsis: true }));
      doc.y = y + 14;
      doc.x = 40;
    };
    line(r.columns, true);
    for (const row of r.rows) line(row, false);
    doc.end();
    return new StreamableFile(await done, { type: 'application/pdf', disposition: `attachment; filename="${r.key.toLowerCase()}.pdf"` });
  }
}

@Controller()
export class ReportLibraryController {
  constructor(private readonly library: ReportLibrary) {}

  @Authenticated()
  @Get('report-library')
  all(@Auth() ctx: AuthContext) {
    return list(this.library.catalog(ctx));
  }

  @Authenticated()
  @Get('report-library/:key')
  run(@Param('key') key: string, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.library.run(key.slice(0, 40), ctx, actor);
  }

  @Authenticated()
  @Get('report-library/:key/pdf')
  pdf(@Param('key') key: string, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.library.pdf(key.slice(0, 40), ctx, actor);
  }
}
