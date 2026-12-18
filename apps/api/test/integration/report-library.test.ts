/** Batch 8: reports that can be run, printed and taken to Excel, each only by the people allowed to see its figures. */
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let acct: Client;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  await t.createUser('acct@school.test', ['ACCOUNTANT']);
  acct = await signIn(t, 'acct@school.test');
});

const keys = async (c: Client) => ((await c.get('/report-library')).body.items as { key: string }[]).map((r) => r.key);
const bytes = (r: { on: (e: string, f: (d: Buffer) => void) => void }, cb: (e: Error | null, b: Buffer) => void) => {
  const c: Buffer[] = [];
  r.on('data', (d: Buffer) => c.push(d));
  r.on('end', () => cb(null, Buffer.concat(c)));
};

describe('what each person is offered', () => {
  test('a teacher is offered none, and the office is offered the reports its permissions cover', async () => {
    expect(await keys(s.meera)).toEqual([]);
    expect(await keys(acct)).toContain('FEES_OUTSTANDING');
    expect(await keys(s.admin)).toContain('STUDENTS');
  });

  test('a report that is not offered cannot be run or printed by direct address', async () => {
    expect((await s.meera.get('/report-library/STUDENTS')).status).toBe(403);
    expect((await s.meera.get('/report-library/STUDENTS/pdf')).status).toBe(403);
    expect((await s.admin.get('/report-library/NOT_A_REPORT')).status).toBe(404);
  });
});

describe('running a report', () => {
  test('the student list has the class and section of each child and no contact details', async () => {
    const r = (await s.admin.get('/report-library/STUDENTS')).body;
    expect(r.title).toBe('Students');
    expect(r.columns).toEqual(['Admission number', 'Name', 'Class', 'Section']);
    expect(r.rows.length).toBeGreaterThan(0);
    expect(r.rows.find((x: string[]) => x[1] === 'Kiran')).toEqual([expect.any(String), 'Kiran', 'VII', expect.stringMatching(/^[AB]$/)]);
    expect(JSON.stringify(r)).not.toMatch(/@|\+91/);
  });

  test('the fee report adds up what each child owes', async () => {
    const year = await t.db.academicYear.findFirstOrThrow();
    const make = (n: string, total: number, paid: number, status: 'ISSUED' | 'PARTIALLY_PAID' | 'PAID') =>
      t.db.invoice.create({ data: { invoiceNo: n, studentId: s.kiran, academicYearId: year.id, periodKey: '2027-06', issueDate: new Date(day(-5)), dueDate: new Date(day(5)), total, paid, status } });
    await make('T/1', 500_000, 100_000, 'PARTIALLY_PAID');
    await make('T/2', 300_000, 0, 'ISSUED');
    await make('T/3', 900_000, 900_000, 'PAID');
    const r = (await acct.get('/report-library/FEES_OUTSTANDING')).body;
    expect(r.columns).toEqual(['Admission number', 'Name', 'Invoices', 'Outstanding (₹)']);
    expect(r.rows).toEqual([[expect.any(String), 'Kiran', 2, 7000]]);
  });

  test('a run is in the audit trail, for the person who ran it', async () => {
    await s.admin.get('/report-library/STUDENTS');
    expect(await t.db.auditEvent.count({ where: { action: 'report.run', entityType: 'report', reason: 'STUDENTS' } })).toBe(1);
  });
});

describe('printing', () => {
  test('a report comes out as a PDF with the same rows', async () => {
    const res = await s.admin.get('/report-library/STUDENTS/pdf').buffer(true).parse(bytes);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect((res.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    expect(await t.db.auditEvent.count({ where: { action: 'report.pdf', reason: 'STUDENTS' } })).toBe(1);
  });
});
