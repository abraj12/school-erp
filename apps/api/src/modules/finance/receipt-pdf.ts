import { Controller, Get, Inject, Injectable, Param, ParseUUIDPipe, StreamableFile } from '@nestjs/common';
import type { ReceiptView } from '@erp/contracts';
import PDFDocument from 'pdfkit';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';
import { Payments } from './payments.js';

// The PDF standard fonts have no rupee sign, so amounts are printed as "Rs.".
const rs = (paise: number) => `Rs. ${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const METHODS: Record<ReceiptView['method'], string> = {
  CASH: 'Cash', CHEQUE: 'Cheque', DD: 'Demand draft', BANK_TRANSFER: 'Bank transfer', UPI_COUNTER: 'UPI', POS: 'Card', ONLINE: 'Online',
};

export function renderReceipt(r: ReceiptView): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A5', margin: 40, info: { Title: `Fee receipt ${r.receiptNo}` } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  if (r.school) {
    doc.font('Helvetica-Bold').fontSize(13).text(r.school.name, { align: 'center' });
    doc.font('Helvetica').fontSize(9).text(r.school.legalName, { align: 'center' });
    doc.moveDown();
  }
  doc.font('Helvetica-Bold').fontSize(15).text('Fee receipt', { align: 'center' });
  if (r.status === 'BOUNCED' || r.status === 'REVERSED') {
    doc.moveDown(0.5).fillColor('#b42318').fontSize(12).text(`NOT VALID: this payment was ${r.status.toLowerCase()}.`, { align: 'center' }).fillColor('black');
  }
  doc.moveDown();
  const row = (label: string, value: string, bold = false) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10).text(`${label}:  ${value}`);
    doc.moveDown(0.35);
  };
  row('Receipt number', r.receiptNo ?? '', true);
  row('Date', r.receivedOn ?? '');
  row('Received for', r.student);
  row('Admission number', r.admissionNo);
  row('Paid by', METHODS[r.method] + (r.instrumentRef ? `, ${r.instrumentRef}` : ''));
  doc.moveDown();
  for (const a of r.allocations) row(`Towards invoice ${a.invoiceNo}`, rs(a.amount));
  if (r.advance > 0) row('Held as advance', rs(r.advance));
  row('Amount received', rs(r.amount), true);
  if (r.status === 'PENDING') {
    doc.moveDown().font('Helvetica-Oblique').fontSize(9).text('Subject to realisation of the cheque or draft.');
  }
  doc.end();
  return done;
}

@Injectable()
export class ReceiptPdfs {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly payments: Payments,
  ) {}

  async forStaff(id: string): Promise<StreamableFile> {
    const r = await this.payments.receipt(id);
    if (!r.receiptNo) throw errors.notFound();
    return new StreamableFile(await renderReceipt(r), {
      type: 'application/pdf',
      disposition: `attachment; filename="receipt-${r.receiptNo.replace(/[^A-Za-z0-9-]/g, '-')}.pdf"`,
    });
  }

  async forGuardian(id: string, personId: string): Promise<StreamableFile> {
    const found = await this.db.payment.findFirst({
      where: { id, receiptNo: { not: null }, student: { guardians: { some: { portalAccess: true, guardian: { personId } } } } },
      select: { id: true },
    });
    if (!found) throw errors.notFound();
    return this.forStaff(id);
  }
}

@Controller()
export class ReceiptPdfController {
  constructor(private readonly pdfs: ReceiptPdfs) {}

  @RequirePermission('payments.read')
  @Get('payments/:id/receipt.pdf')
  staff(@Param('id', ParseUUIDPipe) id: string) {
    return this.pdfs.forStaff(id);
  }

  /** Only for a student the caller is linked to with portal access. */
  @Authenticated()
  @Get('me/receipts/:id/pdf')
  guardian(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return this.pdfs.forGuardian(id, ctx.personId);
  }
}
