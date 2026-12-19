import { randomUUID } from 'node:crypto';
import { Invoices } from '../../src/modules/finance/invoices.js';
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';

let t: Ctx;
let admin: Client;
let acct: Client;
let principal: Client;
let teacher: Client;
let yearId: string;
let classId: string;
let section: string;
let kiran: string;
let divya: string;
let tuition: string;
let transport: string;

function ok<T>(res: { status: number; body: T }): T {
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}
const R = (n: number) => n * 100;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(Date.now());
const ALL_MONTHS = [4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2, 3];

async function approveAll() {
  for (const r of (await principal.get('/me/approvals')).body.items) {
    ok(await principal.post(`/approval-requests/${r.id}/decisions`).send({ decision: 'APPROVE' }));
  }
}
async function structure(items: object[], forClass: string | undefined = classId) {
  const { id } = ok(await acct.post('/fee-structures').send({ academicYearId: yearId, name: `S-${randomUUID()}`, classId: forClass, items }));
  ok(await acct.post(`/fee-structures/${id}/submit`));
  await approveAll();
}
async function award(studentId: string, calc: 'FLAT' | 'PERCENT', value: number) {
  const scheme = ok(await acct.post('/scholarship-schemes').send({ name: `${calc}-${value}-${randomUUID()}`, kind: 'CONCESSION', calc, value, feeHeadIds: [tuition] }));
  const a = ok(await acct.post('/scholarship-awards').send({ schemeId: scheme.id, studentId, academicYearId: yearId, reason: 'test award' }));
  await approveAll();
  return a.id as string;
}
const preview = (period: string) => acct.post('/invoice-runs').send({ academicYearId: yearId, period });
const approveRun = (id: string) => acct.post(`/invoice-runs/${id}/approve`);
/** Approving hands the run to the worker; the tests play the worker's part. */
const finish = async (id: string) => {
  await t.app.get(Invoices).execute(id);
  return ok(await acct.get(`/invoice-runs/${id}`));
};
async function bill(period: string) {
  const id = ok(await preview(period)).id as string;
  ok(await approveRun(id));
  return finish(id);
}
const invoicesOf = async (studentId: string) =>
  (await acct.get(`/invoices?studentId=${studentId}`)).body.items as { id: string; total: number; paid: number; status: string; period: string; dueDate: string }[];
function pay(studentId: string, amount: number, over: object = {}, key: string = randomUUID(), c: Client = acct) {
  return c.post('/payments/counter').set('Idempotency-Key', key).send({ studentId, method: 'CASH', amount, receivedOn: today, ...over });
}
async function balance(code: string): Promise<number> {
  const rows = await t.db.$queryRaw<{ v: bigint | null }[]>`
    SELECT sum(l.debit - l.credit)::bigint AS v FROM journal_lines l
    JOIN ledger_accounts a ON a.id = l.ledger_account_id WHERE a.code = ${code}`;
  return Number(rows[0]?.v ?? 0);
}

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  await t.reset();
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
  classId = ok(await admin.post('/classes').send({ name: 'VII', level: 7, stage: 'MIDDLE' })).id;
  section = ok(await admin.post('/sections').send({ academicYearId: yearId, classId, name: 'A', capacity: 40 })).id;
  kiran = ok(await admin.post('/students').send({ firstName: 'Kiran', admittedOn: '2027-04-01' })).id;
  divya = ok(await admin.post('/students').send({ firstName: 'Divya', admittedOn: '2027-04-01' })).id;
  ok(await admin.post('/sections/allocations').send({ sectionId: section, studentIds: [kiran, divya], joinedOn: '2027-04-01' }));
  tuition = ok(await acct.post('/fee-heads').send({ code: 'TUITION', name: 'Tuition', kind: 'TUITION' })).id;
  transport = ok(await acct.post('/fee-heads').send({ code: 'TRANSPORT', name: 'Transport', kind: 'OTHER' })).id;
});

const standard = () => structure([
  { feeHeadId: tuition, amount: R(10_000), months: ALL_MONTHS, dueDay: 10 },
  { feeHeadId: transport, amount: R(2_500), months: ALL_MONTHS, dueDay: 10 },
]);

describe('invoice runs', () => {
  test('a preview says what would be billed and creates nothing', async () => {
    await standard();
    expect((await preview('2027-04')).body).toMatchObject({ status: 'PREVIEW', invoices: 2, students: 2, total: R(25_000) });
    expect(await t.db.invoice.count()).toBe(0);
    expect(await t.db.journalEntry.count()).toBe(0);
  });

  test('approving issues one invoice per student and posts the receivable', async () => {
    await standard();
    expect(await bill('2027-04')).toMatchObject({ status: 'DONE', invoices: 2, total: R(25_000) });
    expect(await invoicesOf(kiran)).toEqual([expect.objectContaining({ period: '2027-04', total: R(12_500), paid: 0, status: 'ISSUED', dueDate: '2027-04-10' })]);
    expect(await balance('FEES_RECEIVABLE')).toBe(R(25_000));
    expect(await balance('INCOME_TUITION')).toBe(-R(20_000));
    expect(await balance('INCOME_TRANSPORT')).toBe(-R(5_000));
  });

  test('the worked example from doc 17: a 50% award shows as its own line and its own expense', async () => {
    await standard();
    await award(kiran, 'PERCENT', 50);
    await bill('2027-04');
    const [inv] = await invoicesOf(kiran);
    expect(inv!.total).toBe(R(7_500));
    const detail = (await acct.get(`/invoices/${inv!.id}`)).body;
    expect(detail.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ head: 'Tuition', kind: 'CHARGE', amount: R(10_000) }),
      expect.objectContaining({ head: 'Tuition', kind: 'CONCESSION', amount: R(5_000) }),
      expect.objectContaining({ head: 'Transport', kind: 'CHARGE', amount: R(2_500) }),
    ]));
    expect(await balance('CONCESSIONS_ALLOWED')).toBe(R(5_000));
  });

  test('running the same month again bills nobody twice', async () => {
    await standard();
    await bill('2027-04');
    expect(await bill('2027-04')).toMatchObject({ invoices: 0, total: 0 });
    expect(await t.db.invoice.count()).toBe(2);
  });

  test('two runs for the same month approved at the same moment bill once', async () => {
    await standard();
    const [a, b] = [ok(await preview('2027-04')).id, ok(await preview('2027-04')).id];
    const res = await Promise.all([approveRun(a), approveRun(b)]);
    expect(res.map((r) => r.status)).toEqual([200, 200]);
    await Promise.all([finish(a), finish(b)]);
    expect(await t.db.invoice.count()).toBe(2);
  });

  test('a run can be approved once', async () => {
    await standard();
    const { id } = ok(await preview('2027-04'));
    ok(await approveRun(id));
    expect((await approveRun(id)).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('a structure that has not been approved bills nothing', async () => {
    ok(await acct.post('/fee-structures').send({ academicYearId: yearId, name: 'Draft', items: [{ feeHeadId: tuition, amount: R(1), months: [4], dueDay: 1 }] }));
    expect((await preview('2027-04')).body.invoices).toBe(0);
  });

  test('a month outside the academic year is refused', async () => {
    expect((await preview('2029-04')).body.error.code).toBe('OUTSIDE_ACADEMIC_YEAR');
  });

  test('a structure for another class does not apply', async () => {
    const other = ok(await admin.post('/classes').send({ name: 'VIII', level: 8, stage: 'MIDDLE' })).id;
    await structure([{ feeHeadId: tuition, amount: R(999), months: [4], dueDay: 1 }], other);
    expect((await preview('2027-04')).body.invoices).toBe(0);
  });

  test('a one-time fee is charged in the first month only', async () => {
    await structure([{ feeHeadId: tuition, amount: R(5_000), months: [4, 5], dueDay: 10, once: true }]);
    expect((await bill('2027-04')).invoices).toBe(2);
    expect((await bill('2027-05')).invoices).toBe(0);
  });

  test('a student who joined mid-month is pro-rated by days', async () => {
    const zoya = ok(await admin.post('/students').send({ firstName: 'Zoya', admittedOn: '2027-07-20' })).id;
    ok(await admin.post('/sections/allocations').send({ sectionId: section, studentIds: [zoya], joinedOn: '2027-07-20' }));
    await structure([{ feeHeadId: tuition, amount: R(10_000), months: ALL_MONTHS, dueDay: 25, prorate: true }]);
    await bill('2027-07');
    expect((await invoicesOf(zoya))[0]!.total).toBe(Math.round((R(10_000) * 12) / 31));
    expect((await invoicesOf(kiran))[0]!.total).toBe(R(10_000));
  });

  test('a student who has not joined by the end of the month is not billed', async () => {
    const zoya = ok(await admin.post('/students').send({ firstName: 'Zoya', admittedOn: '2027-07-20' })).id;
    ok(await admin.post('/sections/allocations').send({ sectionId: section, studentIds: [zoya], joinedOn: '2027-07-20' }));
    await standard();
    await bill('2027-06');
    expect(await invoicesOf(zoya)).toEqual([]);
  });

  test('a withdrawn student is not billed', async () => {
    await t.db.student.update({ where: { id: divya }, data: { status: 'WITHDRAWN' } });
    await standard();
    expect((await bill('2027-04')).invoices).toBe(1);
  });
});

describe('concessions', () => {
  beforeEach(() => structure([{ feeHeadId: tuition, amount: R(10_000), months: ALL_MONTHS, dueDay: 10 }]));

  test('percentage first on the original amount, then flat', async () => {
    await award(kiran, 'FLAT', R(2_000));
    await award(kiran, 'PERCENT', 50);
    await bill('2027-04');
    expect((await invoicesOf(kiran))[0]!.total).toBe(R(3_000));
  });

  test('never more than the charge', async () => {
    await award(kiran, 'PERCENT', 80);
    await award(kiran, 'FLAT', R(9_000));
    await bill('2027-04');
    expect((await invoicesOf(kiran))[0]).toMatchObject({ total: 0, status: 'PAID' });
  });

  test('a revoked award stops applying to later invoices and leaves earlier ones alone', async () => {
    const id = await award(kiran, 'PERCENT', 50);
    await bill('2027-04');
    ok(await principal.post(`/scholarship-awards/${id}/revoke`).send({ reason: 'Conditions not met' }));
    await bill('2027-05');
    expect((await invoicesOf(kiran)).map((i) => [i.period, i.total]).sort()).toEqual([['2027-04', R(5_000)], ['2027-05', R(10_000)]]);
  });
});

describe('one-off invoices', () => {
  const body = () => ({ studentId: kiran, academicYearId: yearId, dueDate: '2027-09-15', lines: [{ feeHeadId: transport, amount: R(800), description: 'Science centre visit' }] });
  const create = (key: string | null, b = body()) => {
    const req = acct.post('/invoices');
    return (key ? req.set('Idempotency-Key', key) : req).send(b);
  };

  test('are issued and posted', async () => {
    expect((await create(randomUUID())).status).toBe(201);
    expect(await balance('FEES_RECEIVABLE')).toBe(R(800));
  });

  test('need an idempotency key', async () => {
    expect((await create(null)).body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  test('a retry with the same key returns the first invoice', async () => {
    const key = randomUUID();
    const a = ok(await create(key));
    const b = ok(await create(key));
    expect(b.id).toBe(a.id);
    expect(await t.db.invoice.count()).toBe(1);
  });

  test('the same key with different contents is refused', async () => {
    const key = randomUUID();
    ok(await create(key));
    const other = body();
    other.lines[0]!.amount = R(900);
    expect((await create(key, other)).body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });
});

describe('cancelling an invoice', () => {
  let id: string;
  beforeEach(async () => {
    await standard();
    await bill('2027-04');
    id = (await invoicesOf(kiran))[0]!.id;
  });
  const ask = () => acct.post(`/invoices/${id}/cancel`).send({ reason: 'Billed to the wrong class' });

  test('changes nothing until the Principal approves', async () => {
    expect((await ask()).status).toBe(200);
    expect((await invoicesOf(kiran))[0]!.status).toBe('ISSUED');
  });

  test('once approved, posts the exact reversal', async () => {
    ok(await ask());
    await approveAll();
    expect((await invoicesOf(kiran))[0]!.status).toBe('CANCELLED');
    expect(await balance('FEES_RECEIVABLE')).toBe(R(12_500));
    expect(await t.db.journalEntry.count({ where: { reversesId: { not: null } } })).toBe(1);
  });

  test('frees the month to be billed again', async () => {
    ok(await ask());
    await approveAll();
    expect((await bill('2027-04')).invoices).toBe(1);
  });

  test('is not possible while money is allocated to it, and the request stays open', async () => {
    ok(await ask());
    ok(await pay(kiran, R(1_000)));
    const req = (await principal.get('/me/approvals')).body.items[0];
    const res = await principal.post(`/approval-requests/${req.id}/decisions`).send({ decision: 'APPROVE' });
    expect(res.body.error.code).toBe('INVOICE_HAS_PAYMENTS');
    expect((await principal.get('/me/approvals')).body.items).toHaveLength(1);
  });
});

describe('late fees', () => {
  const rule = (over: object) => acct.post('/late-fee-rules').send({ feeHeadId: tuition, name: 'Late tuition', graceDays: 7, kind: 'FLAT', value: R(200), ...over });
  const run = (asOf: string) => acct.post('/late-fee-runs').send({ asOf });
  beforeEach(async () => {
    await structure([{ feeHeadId: tuition, amount: R(10_000), months: [4], dueDay: 10 }]);
    await bill('2027-04');
  });

  test('nothing inside the grace period', async () => {
    ok(await rule({}));
    expect((await run('2027-04-17')).body).toEqual({ invoices: 0 });
  });

  test('a flat fee on a new invoice once the grace period has passed', async () => {
    ok(await rule({}));
    expect((await run('2027-04-18')).body).toEqual({ invoices: 2 });
    expect((await invoicesOf(kiran)).map((i) => i.total).sort((a, b) => a - b)).toEqual([R(200), R(10_000)]);
  });

  test('a percentage of what is still owed, up to the cap', async () => {
    ok(await pay(kiran, R(6_000)));
    ok(await rule({ kind: 'PERCENT', value: 10, cap: R(500) }));
    ok(await run('2027-05-01'));
    expect((await invoicesOf(kiran)).find((i) => i.total !== R(10_000))!.total).toBe(R(400));
    expect((await invoicesOf(divya)).find((i) => i.total !== R(10_000))!.total).toBe(R(500));
  });

  test('once per invoice per rule, however often it is run', async () => {
    ok(await rule({}));
    ok(await run('2027-04-18'));
    expect((await run('2027-06-30')).body).toEqual({ invoices: 0 });
  });

  test('not on an invoice that has been paid', async () => {
    ok(await pay(kiran, R(10_000)));
    ok(await rule({}));
    expect((await run('2027-05-01')).body).toEqual({ invoices: 1 });
  });
});

describe('counter payments', () => {
  beforeEach(async () => {
    await standard();
    await bill('2027-04');
    await bill('2027-05');
  });

  test('cash settles the oldest invoice first and gets a receipt number', async () => {
    const res = await pay(kiran, R(15_000));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'CAPTURED', receiptNo: expect.stringMatching(/^RCP\/\d{4}-\d{2}\/000001$/) });
    expect((await invoicesOf(kiran)).map((i) => [i.period, i.status, i.paid]).sort()).toEqual([['2027-04', 'PAID', R(12_500)], ['2027-05', 'PARTIALLY_PAID', R(2_500)]]);
    expect(await balance('CASH')).toBe(R(15_000));
    expect(await balance('FEES_RECEIVABLE')).toBe(R(35_000));
  });

  test('a chosen invoice is paid ahead of an older one', async () => {
    const may = (await invoicesOf(kiran)).find((i) => i.period === '2027-05')!;
    ok(await pay(kiran, R(12_500), { invoiceIds: [may.id] }));
    expect((await invoicesOf(kiran)).find((i) => i.period === '2027-04')!.paid).toBe(0);
  });

  test('money beyond what is owed becomes an advance', async () => {
    ok(await pay(kiran, R(25_500)));
    expect((await acct.get(`/students/${kiran}/fee-statement`)).body).toMatchObject({ outstanding: 0, advance: R(500) });
    expect(await balance('STUDENT_ADVANCES')).toBe(-R(500));
  });

  test('an advance is used up automatically by the next invoice', async () => {
    ok(await pay(kiran, R(25_500)));
    await bill('2027-06');
    expect((await invoicesOf(kiran)).find((i) => i.period === '2027-06')).toMatchObject({ paid: R(500), status: 'PARTIALLY_PAID' });
    expect(await balance('STUDENT_ADVANCES')).toBe(0);
  });

  test('UPI and bank transfers post to the bank', async () => {
    ok(await pay(kiran, R(100), { method: 'UPI_COUNTER', instrumentRef: 'UTR123' }));
    expect(await balance('BANK')).toBe(R(100));
  });

  test('anything but cash needs a reference', async () => {
    expect((await pay(kiran, R(100), { method: 'BANK_TRANSFER' })).status).toBe(400);
  });

  test('money cannot be recorded as received in the future', async () => {
    expect((await pay(kiran, R(100), { receivedOn: '2099-01-01' })).body.error.code).toBe('FUTURE_DATE');
  });

  test('an invoice belonging to another student cannot be targeted', async () => {
    const theirs = (await invoicesOf(divya))[0]!;
    expect((await pay(kiran, R(100), { invoiceIds: [theirs.id] })).status).toBe(404);
  });

  test('the same key sent twice at once records one payment', async () => {
    const key = randomUUID();
    const res = await Promise.all([pay(kiran, R(1_000), {}, key), pay(kiran, R(1_000), {}, key)]);
    expect(res.map((r) => r.status)).toEqual([201, 201]);
    expect(res[0]!.body.id).toBe(res[1]!.body.id);
    expect(await t.db.payment.count()).toBe(1);
  });

  test('two clerks taking the full amount at once: the second becomes an advance', async () => {
    const res = await Promise.all([pay(kiran, R(25_000)), pay(kiran, R(25_000))]);
    expect(res.map((r) => r.status)).toEqual([201, 201]);
    expect((await acct.get(`/students/${kiran}/fee-statement`)).body).toMatchObject({ outstanding: 0, advance: R(25_000) });
  });

  test('receipt numbers have no gaps, even when a payment fails part way', async () => {
    ok(await pay(kiran, R(100)));
    await t.db.periodLock.create({ data: { throughDate: new Date(today), reason: 'closed for the test' } });
    expect((await pay(kiran, R(100))).body.error.code).toBe('PERIOD_LOCKED');
    await t.db.periodLock.deleteMany();
    expect((await pay(kiran, R(100))).body.receiptNo).toMatch(/000002$/);
  });

  test('the receipt shows what the money was applied to', async () => {
    const { id } = ok(await pay(kiran, R(13_000)));
    expect((await acct.get(`/payments/${id}/receipt`)).body).toMatchObject({
      amount: R(13_000), advance: 0,
      allocations: [{ amount: R(12_500) }, { amount: R(500) }],
    });
  });

  test.each([['a teacher', () => teacher], ['the administrator', () => admin], ['the Principal', () => principal]])('%s cannot take money', async (_n, who) => {
    expect((await pay(kiran, R(100), {}, randomUUID(), who())).status).toBe(403);
  });
});

describe('cheques', () => {
  let id: string;
  beforeEach(async () => {
    await standard();
    await bill('2027-04');
    id = ok(await pay(kiran, R(12_500), { method: 'CHEQUE', instrumentRef: '004512' })).id;
  });
  const clear = () => acct.post(`/payments/${id}/clear`).send({ clearedOn: today });
  const bounce = () => acct.post(`/payments/${id}/bounce`).send({ reason: 'Insufficient funds' });

  test('get a receipt number at once but touch neither the invoice nor the books', async () => {
    expect((await acct.get(`/payments/${id}/receipt`)).body).toMatchObject({ status: 'PENDING', receiptNo: expect.stringMatching(/000001$/) });
    expect((await invoicesOf(kiran))[0]!.paid).toBe(0);
    expect(await balance('BANK')).toBe(0);
  });

  test('on clearing, settle the invoice into the bank', async () => {
    expect((await clear()).status).toBe(200);
    expect((await invoicesOf(kiran))[0]!.status).toBe('PAID');
    expect(await balance('BANK')).toBe(R(12_500));
  });

  test('cannot be cleared twice', async () => {
    ok(await clear());
    expect((await clear()).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('a bounce before clearing posts nothing and keeps the receipt number', async () => {
    expect((await bounce()).body).toMatchObject({ status: 'BOUNCED', receiptNo: expect.stringMatching(/000001$/) });
    expect(await t.db.journalEntry.count({ where: { sourceType: 'payment' } })).toBe(0);
  });

  test('a late bounce reopens the invoice and reverses the entry', async () => {
    ok(await clear());
    ok(await bounce());
    expect((await invoicesOf(kiran))[0]).toMatchObject({ status: 'ISSUED', paid: 0 });
    expect(await balance('BANK')).toBe(0);
  });

  test('a late bounce is refused if its overpayment has already been used', async () => {
    const big = ok(await pay(kiran, R(1_000), { method: 'CHEQUE', instrumentRef: '004513' }));
    ok(await clear());
    ok(await acct.post(`/payments/${big.id}/clear`).send({ clearedOn: today }));
    await bill('2027-05');
    const res = await acct.post(`/payments/${big.id}/bounce`).send({ reason: 'Stopped by drawer' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ADVANCE_ALREADY_USED');
  });
});

describe('reversing a wrong entry', () => {
  let id: string;
  beforeEach(async () => {
    await standard();
    await bill('2027-04');
    id = ok(await pay(kiran, R(12_500))).id;
  });
  const ask = () => acct.post(`/payments/${id}/reverse`).send({ reason: 'Entered against the wrong student' });

  test('waits for the Principal', async () => {
    expect((await ask()).status).toBe(200);
    expect(await balance('CASH')).toBe(R(12_500));
  });

  test('once approved, the invoice reopens and cash returns to zero', async () => {
    ok(await ask());
    await approveAll();
    expect((await invoicesOf(kiran))[0]).toMatchObject({ status: 'ISSUED', paid: 0 });
    expect(await balance('CASH')).toBe(0);
    expect((await acct.get(`/payments/${id}/receipt`)).body.status).toBe('REVERSED');
  });

  test('cannot be asked for twice while the first request is open', async () => {
    ok(await ask());
    expect((await ask()).body.error.code).toBe('ALREADY_AWAITING_APPROVAL');
  });
});

describe('cash closing', () => {
  const close = (counted: number) => acct.post('/cash-closings').send({ date: today, counted });
  beforeEach(async () => {
    ok(await pay(kiran, R(3_000)));
    ok(await pay(kiran, R(999), { method: 'UPI_COUNTER', instrumentRef: 'U1' }));
    ok(await pay(divya, R(2_000)));
  });

  test('expects exactly the cash this cashier took that day', async () => {
    expect((await close(R(4_900))).body).toMatchObject({ expected: R(5_000), counted: R(4_900), status: 'SUBMITTED' });
  });

  test('is verified by somebody else', async () => {
    const { id } = ok(await close(R(5_000)));
    const me = await t.db.user.findUniqueOrThrow({ where: { loginIdentifier: 'acct@school.test' } });
    const role = await t.db.role.findUniqueOrThrow({ where: { key: 'PRINCIPAL' } });
    await t.db.userRole.create({ data: { userId: me.id, roleId: role.id, validFrom: new Date('2020-01-01') } });
    expect((await acct.post(`/cash-closings/${id}/verify`)).body.error.code).toBe('SAME_PERSON');
    expect((await principal.post(`/cash-closings/${id}/verify`)).status).toBe(200);
  });

  test('once per cashier per day', async () => {
    ok(await close(R(5_000)));
    expect((await close(R(5_000))).body.error.code).toBe('ALREADY_CLOSED');
  });
});

describe('the books always agree with the invoices', () => {
  test('after a long random sequence of invoices, payments, bounces and cancellations', async () => {
    await standard();
    await award(kiran, 'PERCENT', 33);
    let seed = 20261216;
    const rand = (n: number) => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return Math.floor((seed / 4294967296) * n);
    };
    const periods = ['2027-04', '2027-05', '2027-06', '2027-07', '2027-08', '2027-09'];
    for (let step = 0; step < 70; step++) {
      const student = rand(2) ? kiran : divya;
      const roll = rand(10);
      if (roll < 3) {
        await bill(periods[rand(periods.length)]!);
      } else if (roll < 7) {
        const cheque = rand(3) === 0;
        ok(await pay(student, 1 + rand(R(20_000)), cheque ? { method: 'CHEQUE', instrumentRef: `C${step}` } : {}));
      } else if (roll === 7) {
        const p = await t.db.payment.findFirst({ where: { status: 'PENDING' } });
        if (p) ok(await acct.post(`/payments/${p.id}/clear`).send({ clearedOn: today }));
      } else if (roll === 8) {
        const p = await t.db.payment.findFirst({ where: { status: 'CAPTURED', method: 'CHEQUE' } });
        if (p) expect([200, 409]).toContain((await acct.post(`/payments/${p.id}/bounce`).send({ reason: 'random bounce' })).status);
      } else {
        const inv = await t.db.invoice.findFirst({ where: { status: 'ISSUED', paid: 0 } });
        if (inv) {
          ok(await acct.post(`/invoices/${inv.id}/cancel`).send({ reason: 'random cancel' }));
          await approveAll();
        }
      }

      const [open] = await t.db.$queryRaw<{ v: bigint | null }[]>`SELECT sum(total - paid)::bigint AS v FROM invoices WHERE status <> 'CANCELLED'`;
      const [adv] = await t.db.$queryRaw<{ v: bigint | null }[]>`SELECT sum(amount)::bigint AS v FROM advance_balances_movements`;
      const [all] = await t.db.$queryRaw<{ v: bigint | null }[]>`SELECT sum(debit - credit)::bigint AS v FROM journal_lines`;
      const state = { step, trial: Number(all?.v ?? 0), receivable: await balance('FEES_RECEIVABLE'), advances: 0 - (await balance('STUDENT_ADVANCES')) };
      expect(state).toEqual({ step, trial: 0, receivable: Number(open?.v ?? 0), advances: Number(adv?.v ?? 0) });
    }
    expect(await t.db.invoice.count()).toBeGreaterThan(5);
    expect(await t.db.payment.count()).toBeGreaterThan(15);
  }, 240_000);
});
