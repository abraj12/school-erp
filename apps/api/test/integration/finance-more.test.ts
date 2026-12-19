/** Batch 3 of the remaining work: late-fee rules, family statement, ageing, expense bills, mess fees, period unlock, ledger detail, Tally export. */
import { randomUUID } from 'node:crypto';
import { FilesService } from '../../src/modules/files/application/files.service.js';
import { Invoices } from '../../src/modules/finance/invoices.js';
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { day, ok, today } from '../support/school.js';

let t: Ctx;
let files: FilesService;
let admin: Client, acct: Client, principal: Client, teacher: Client;
let yearId: string, kiran: string, divya: string, zoya: string, tuition: string, mess: string;
const R = (n: number) => n * 100;
const ALL = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

beforeAll(async () => {
  t = await startApp();
  files = t.app.get(FilesService);
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  await t.reset();
  t.scanner.available = true;
  await t.db.role.updateMany({ data: { mfaRequired: false } });
  await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
  await t.createUser('acct@school.test', ['ACCOUNTANT']);
  await t.createUser('principal@school.test', ['PRINCIPAL']);
  await t.createUser('teacher@school.test', ['TEACHER']);
  admin = await signIn(t, 'admin@school.test');
  acct = await signIn(t, 'acct@school.test');
  principal = await signIn(t, 'principal@school.test');
  teacher = await signIn(t, 'teacher@school.test');
  yearId = ok(await admin.post('/academic-years').send({ name: '2027-28', startsOn: '2027-04-01', endsOn: '2028-03-31' })).id;
  const classId = ok(await admin.post('/classes').send({ name: 'VII', level: 7, stage: 'MIDDLE' })).id;
  const sectionId = ok(await admin.post('/sections').send({ academicYearId: yearId, classId, name: 'A', capacity: 40 })).id;
  const student = async (firstName: string) => ok(await admin.post('/students').send({ firstName, admittedOn: '2027-04-01' })).id as string;
  [kiran, divya, zoya] = [await student('Kiran'), await student('Divya'), await student('Zoya')];
  ok(await admin.post('/sections/allocations').send({ sectionId, studentIds: [kiran, divya, zoya], joinedOn: '2027-04-01' }));
  tuition = ok(await acct.post('/fee-heads').send({ code: 'TUITION', name: 'Tuition', kind: 'TUITION' })).id;
  mess = ok(await acct.post('/fee-heads').send({ code: 'MESS', name: 'Mess', kind: 'MESS' })).id;
}, 60_000);

async function approveAll() {
  for (const r of (await principal.get('/me/approvals')).body.items) ok(await principal.post(`/approval-requests/${r.id}/decisions`).send({ decision: 'APPROVE' }));
}
async function structure(items: { feeHeadId: string; amount: number; prorate?: boolean }[]) {
  const { id } = ok(await acct.post('/fee-structures').send({ academicYearId: yearId, name: `S-${randomUUID()}`, items: items.map((i) => ({ months: ALL, dueDay: 10, ...i })) }));
  ok(await acct.post(`/fee-structures/${id}/submit`));
  await approveAll();
}
const preview = (period: string) => acct.post('/invoice-runs').send({ academicYearId: yearId, period });
const bill = async (period: string) => {
  const id = ok(await preview(period)).id as string;
  ok(await acct.post(`/invoice-runs/${id}/approve`));
  await t.app.get(Invoices).execute(id);
  return ok(await acct.get(`/invoice-runs/${id}`));
};
async function invoice(studentId: string, amount: number, dueDate: string) {
  return ok(await acct.post('/invoices').set('Idempotency-Key', randomUUID()).send({ studentId, academicYearId: yearId, dueDate, lines: [{ feeHeadId: tuition, amount, description: 'Fee' }] })).id as string;
}
const pay = (studentId: string, amount: number) => acct.post('/payments/counter').set('Idempotency-Key', randomUUID()).send({ studentId, method: 'CASH', amount, receivedOn: today });

describe('late-fee rules', () => {
  const add = () => acct.post('/late-fee-rules').send({ feeHeadId: tuition, name: 'Late tuition', graceDays: 7, kind: 'FLAT', value: R(200) });

  test('are listed with the fee they apply to', async () => {
    const { id } = ok(await add());
    expect((await acct.get('/late-fee-rules')).body.items).toEqual([{ id, name: 'Late tuition', head: 'Tuition', graceDays: 7, kind: 'FLAT', value: R(200), cap: null }]);
  });

  test('a rule that is switched off leaves the list and charges nothing', async () => {
    const { id } = ok(await add());
    await invoice(kiran, R(1000), day(-60));
    expect((await acct.post(`/late-fee-rules/${id}/archive`)).status).toBe(200);
    expect((await acct.get('/late-fee-rules')).body.items).toEqual([]);
    expect((await acct.post('/late-fee-runs').send({ asOf: today })).body).toEqual({ invoices: 0 });
  });

  test('a teacher cannot switch one off', async () => {
    const { id } = ok(await add());
    expect((await teacher.post(`/late-fee-rules/${id}/archive`)).status).toBe(403);
  });
});

describe('family statement', () => {
  beforeEach(async () => {
    const g = ok(await admin.post(`/students/${kiran}/guardians`).send({ firstName: 'Ramesh', phone: '+919800000001', relation: 'FATHER', isPrimary: true }));
    await t.db.studentGuardian.create({ data: { studentId: divya, guardianId: g.guardianId, relation: 'FATHER' } });
    await invoice(kiran, R(1000), day(10));
    await invoice(divya, R(600), day(10));
    await invoice(zoya, R(999), day(10));
    ok(await pay(divya, R(100)));
  });

  test('adds up what one family owes across its children', async () => {
    expect((await acct.get(`/students/${kiran}/family-statement`)).body).toEqual({
      children: [
        { studentId: divya, name: 'Divya', admissionNo: expect.any(String), outstanding: R(500), advance: 0 },
        { studentId: kiran, name: 'Kiran', admissionNo: expect.any(String), outstanding: R(1000), advance: 0 },
      ],
      outstanding: R(1500), advance: 0,
    });
  });

  test('a child with no linked siblings is a family of one', async () => {
    expect((await acct.get(`/students/${zoya}/family-statement`)).body).toMatchObject({ children: [{ name: 'Zoya' }], outstanding: R(999) });
  });

  test('a teacher cannot see it', async () => {
    expect((await teacher.get(`/students/${kiran}/family-statement`)).status).toBe(403);
  });
});

describe('ageing report', () => {
  test('puts each unpaid rupee in the band for how late it is', async () => {
    await invoice(kiran, R(100), day(5));
    await invoice(kiran, R(200), day(-10));
    await invoice(divya, R(300), day(-45));
    await invoice(divya, R(400), day(-75));
    await invoice(zoya, R(500), day(-200));
    ok(await pay(zoya, R(50)));
    expect((await acct.get('/reports/ageing')).body).toEqual({ asOf: today, notDue: R(100), upTo30: R(200), upTo60: R(300), upTo90: R(400), over90: R(450), total: R(1450) });
  });

  test('a teacher cannot see it', async () => {
    expect((await teacher.get('/reports/ageing')).status).toBe(403);
  });
});

describe('bills attached to an expense claim', () => {
  const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
  let id: string;
  async function upload(as: Client) {
    const intent = await as.post('/files/upload-intents').send({ name: 'bill.pdf', mimeType: 'application/pdf', sizeBytes: PDF.length, classification: 'CONFIDENTIAL' });
    expect((await fetch(intent.body.uploadUrl, { method: 'PUT', headers: intent.body.headers, body: new Uint8Array(PDF) })).status).toBeLessThan(300);
    expect((await as.post(`/files/${intent.body.id}/complete`)).status).toBe(202);
    return intent.body.id as string;
  }
  beforeEach(async () => {
    const categoryId = ok(await acct.post('/expense-categories').send({ name: 'Stationery' })).id;
    id = ok(await teacher.post('/expenses').send({ categoryId, payee: 'Sharma Books', amount: R(250), incurredOn: today, description: 'Chart paper' })).id;
  });

  test('the person claiming attaches the bill', async () => {
    const fileId = await upload(teacher);
    expect((await teacher.post(`/expenses/${id}/files`).send({ fileId })).status).toBe(201);
    expect((await teacher.get(`/expenses/${id}/files`)).body.items).toEqual([{ id: fileId, name: 'bill.pdf', scan: 'PENDING' }]);
  });

  test('the Accountant can open it once it has been scanned', async () => {
    const fileId = await upload(teacher);
    ok(await teacher.post(`/expenses/${id}/files`).send({ fileId }));
    await files.process(fileId);
    expect((await acct.get(`/files/${fileId}/download-url`)).status).toBe(200);
  });

  test('somebody else without expense rights cannot see or add to it', async () => {
    await t.createUser('other@school.test', ['TEACHER']);
    const other = await signIn(t, 'other@school.test');
    const fileId = await upload(teacher);
    ok(await teacher.post(`/expenses/${id}/files`).send({ fileId }));
    await files.process(fileId);
    expect((await other.get(`/expenses/${id}/files`)).status).toBe(404);
    expect((await other.get(`/files/${fileId}/download-url`)).status).toBe(404);
    expect((await other.post(`/expenses/${id}/files`).send({ fileId: await upload(other) })).status).toBe(404);
  });
});

describe('mess fees', () => {
  let venueId: string;
  const charged = async (studentId: string) =>
    Object.fromEntries((await t.db.invoiceLine.findMany({ where: { kind: 'CHARGE', invoice: { studentId } }, include: { feeHead: true } })).map((l) => [l.feeHead.code, Number(l.amount)]));
  beforeEach(async () => {
    venueId = (await t.db.mealVenue.create({ data: { name: 'Mess' } })).id;
  });

  test('are charged only to children signed up for meals', async () => {
    await structure([{ feeHeadId: tuition, amount: R(1000) }, { feeHeadId: mess, amount: R(3000) }]);
    await t.db.mealSubscription.create({ data: { venueId, studentId: kiran, validFrom: new Date('2027-04-01') } });
    await bill('2027-06');
    expect(await charged(kiran)).toEqual({ TUITION: R(1000), MESS: R(3000) });
    expect(await charged(divya)).toEqual({ TUITION: R(1000) });
  });

  test('pro-rate by the days signed up', async () => {
    await structure([{ feeHeadId: mess, amount: R(3000), prorate: true }]);
    await t.db.mealSubscription.create({ data: { venueId, studentId: kiran, validFrom: new Date('2027-06-16') } });
    await bill('2027-06');
    expect((await charged(kiran)).MESS).toBe(R(1500));
  });

  describe('rebates', () => {
    let messMgr: Client;
    const rebate = (over: object = {}) => messMgr.post('/mess/rebates').send({ studentId: kiran, from: '2027-06-11', until: '2027-06-20', reason: 'Home leave', ...over });
    beforeEach(async () => {
      await t.createUser('mess@school.test', ['MESS_MANAGER']);
      messMgr = await signIn(t, 'mess@school.test');
      await t.db.mealSubscription.create({ data: { venueId, studentId: kiran, validFrom: new Date('2027-04-01') } });
    });

    test('take the days away from a pro-rated charge', async () => {
      await structure([{ feeHeadId: mess, amount: R(3000), prorate: true }]);
      ok(await rebate());
      await approveAll();
      await bill('2027-06');
      expect((await charged(kiran)).MESS).toBe(R(2000));
    });

    test('a month that is rebated in full is not charged', async () => {
      await structure([{ feeHeadId: mess, amount: R(3000), prorate: true }]);
      ok(await rebate({ from: '2027-06-01', until: '2027-06-30' }));
      await approveAll();
      await bill('2027-06');
      expect((await charged(kiran)).MESS).toBeUndefined();
    });

    test('do not count until the Principal agrees, and not if they refuse', async () => {
      await structure([{ feeHeadId: mess, amount: R(3000), prorate: true }]);
      ok(await rebate());
      const waiting = (await principal.get('/me/approvals')).body.items[0];
      expect(waiting.summary).toContain('Meal rebate');
      ok(await principal.post(`/approval-requests/${waiting.id}/decisions`).send({ decision: 'REJECT', comment: 'Not on the plan then' }));
      await bill('2027-06');
      expect((await charged(kiran)).MESS).toBe(R(3000));
      expect((await messMgr.get('/mess/rebates')).body.items[0].status).toBe('REJECTED');
    });

    test('cannot be for more than three months, and are in the audit trail', async () => {
      expect((await rebate({ from: '2027-04-01', until: '2027-09-30' })).body.error.code).toBe('REBATE_TOO_LONG');
      const { id } = ok(await rebate());
      expect(await t.db.auditEvent.count({ where: { action: 'meal_rebate.requested', entityId: id } })).toBe(1);
    });

    test('are checked again when the Principal agrees: a month billed in between is refused', async () => {
      await structure([{ feeHeadId: mess, amount: R(3000), prorate: true }]);
      ok(await rebate());
      await bill('2027-06');
      const waiting = (await principal.get('/me/approvals')).body.items.find((r: { process: string }) => r.process === 'MEAL_REBATE');
      expect((await principal.post(`/approval-requests/${waiting.id}/decisions`).send({ decision: 'APPROVE' })).body.error.code).toBe('ALREADY_BILLED');
    });

    test('cannot reach back into a month that has been billed', async () => {
      await structure([{ feeHeadId: mess, amount: R(3000), prorate: true }]);
      await bill('2027-06');
      expect((await rebate()).body.error.code).toBe('ALREADY_BILLED');
    });

    test('are listed, and need a reason and sensible dates', async () => {
      ok(await rebate());
      expect((await messMgr.get('/mess/rebates')).body.items).toEqual([expect.objectContaining({ student: 'Kiran', from: '2027-06-11', until: '2027-06-20', reason: 'Home leave' })]);
      expect((await rebate({ until: '2027-06-01' })).status).toBe(400);
      expect((await rebate({ reason: '' })).status).toBe(400);
    });

    test('are for the mess manager, not a teacher', async () => {
      expect((await teacher.post('/mess/rebates').send({ studentId: kiran, from: '2027-06-11', until: '2027-06-20', reason: 'Home leave' })).status).toBe(403);
    });
  });

  test('the preview names a child who eats and would not be charged', async () => {
    await structure([{ feeHeadId: tuition, amount: R(1000) }]);
    await t.db.mealSubscription.create({ data: { venueId, studentId: kiran, validFrom: new Date('2027-04-01') } });
    expect((await preview('2027-06')).body.unbilled).toEqual([{ service: 'MESS', student: 'Kiran' }]);
  });
});

describe('reopening locked books', () => {
  const lock = (through: string) => acct.post('/period-locks').send({ throughDate: through, reason: 'Month closed' });
  const ask = (from: string, as: Client = acct) => as.post('/period-unlocks').send({ from, reason: 'A bill arrived late' });
  const locks = async () => (await t.db.periodLock.findMany({ orderBy: { throughDate: 'asc' } })).map((l) => l.throughDate.toISOString().slice(0, 10));
  beforeEach(async () => {
    ok(await lock(day(-60)));
    ok(await lock(day(-30)));
  });

  test('nothing opens until the Principal agrees', async () => {
    expect((await ask(day(-40))).status).toBe(201);
    expect(await locks()).toEqual([day(-60), day(-30)]);
    expect((await principal.get('/me/approvals')).body.items).toEqual([expect.objectContaining({ process: 'PERIOD_UNLOCK' })]);
  });

  test('once approved, the books are open from that date and stay locked before it', async () => {
    ok(await ask(day(-40)));
    await approveAll();
    expect(await locks()).toEqual([day(-60), day(-41)]);
  });

  test('a date that is not locked cannot be reopened', async () => {
    expect((await ask(day(-5))).body.error.code).toBe('NOT_LOCKED');
  });

  test('a teacher cannot ask', async () => {
    expect((await ask(day(-40), teacher)).status).toBe(403);
  });
});

describe('looking inside a ledger account', () => {
  let cash: string;
  beforeEach(async () => {
    await invoice(kiran, R(1000), day(10));
    ok(await pay(kiran, R(300)));
    ok(await pay(kiran, R(200)));
    cash = (await t.db.ledgerAccount.findUniqueOrThrow({ where: { code: 'CASH' } })).id;
  });

  test('every entry with a running balance', async () => {
    const res = await acct.get(`/ledger-accounts/${cash}/entries?from=${day(-1)}&to=${today}`);
    expect(res.body).toMatchObject({ account: 'Cash in hand', opening: 0, closing: R(500) });
    expect(res.body.lines.map((l: { debit: number; balance: number }) => [l.debit, l.balance])).toEqual([[R(300), R(300)], [R(200), R(500)]]);
  });

  test('what came before the period is the opening balance', async () => {
    expect((await acct.get(`/ledger-accounts/${cash}/entries?from=${day(1)}&to=${day(2)}`)).body).toMatchObject({ opening: R(500), closing: R(500), lines: [] });
  });

  test('a teacher cannot look', async () => {
    expect((await teacher.get(`/ledger-accounts/${cash}/entries?from=${day(-1)}&to=${today}`)).status).toBe(403);
  });
});

describe('Tally export', () => {
  const get = (as: Client = acct) => as.get(`/reports/tally.xml?from=${day(-1)}&to=${today}`);

  test('one voucher per journal entry, balanced', async () => {
    await invoice(kiran, R(1000), day(10));
    ok(await pay(kiran, R(300)));
    const res = await get().buffer(true).parse((r, done) => {
      let s = '';
      r.on('data', (c: Buffer) => (s += c.toString()));
      r.on('end', () => done(null, s));
    });
    expect(res.status).toBe(200);
    const xml = res.body as string;
    expect(xml.match(/<VOUCHER /g)).toHaveLength(2);
    expect(xml).toContain('<LEDGERNAME>Cash in hand</LEDGERNAME>');
    const amounts = [...xml.matchAll(/<AMOUNT>(-?[\d.]+)<\/AMOUNT>/g)].map((m) => Number(m[1]));
    expect(amounts.reduce((a, b) => a + b, 0)).toBeCloseTo(0);
  });

  test('names with & and < do not break the file', async () => {
    await t.db.ledgerAccount.create({ data: { code: 'ODD', name: 'Books & <Pens>', type: 'EXPENSE' } });
    const odd = await t.db.ledgerAccount.findUniqueOrThrow({ where: { code: 'ODD' } });
    await invoice(kiran, R(10), day(10));
    await t.db.ledgerAccount.update({ where: { code: 'FEES_RECEIVABLE' }, data: { name: odd.name } });
    const res = await get().buffer(true).parse((r, done) => {
      let s = '';
      r.on('data', (c: Buffer) => (s += c.toString()));
      r.on('end', () => done(null, s));
    });
    expect(res.body).toContain('Books &amp; &lt;Pens&gt;');
  });

  test('a teacher cannot export the books', async () => {
    expect((await get(teacher)).status).toBe(403);
  });
});
