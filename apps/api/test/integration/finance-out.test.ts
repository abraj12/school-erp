import { randomUUID } from 'node:crypto';
import { startApp, signIn, PASSWORD, ORIGIN, type Ctx, type Client } from '../support/app.js';

let t: Ctx;
let admin: Client;
let acct: Client;
let principal: Client;
let vp: Client;
let teacher: Client;
let kiran: string;
let head: string;
let yearId: string;

function ok<T>(res: { status: number; body: T }): T {
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}
const R = (n: number) => n * 100;
const day = (offset: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(Date.now() + offset * 86_400_000);
const today = day(0);
const fy = (() => {
  const [y, m] = today.split('-').map(Number);
  const s = m! >= 4 ? y! : y! - 1;
  return `${s}-${String((s + 1) % 100).padStart(2, '0')}`;
})();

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
  await t.createUser('vp@school.test', ['VICE_PRINCIPAL']);
  await t.createUser('teacher@school.test', ['TEACHER']);
  admin = await signIn(t, 'admin@school.test');
  acct = await signIn(t, 'acct@school.test');
  principal = await signIn(t, 'principal@school.test');
  vp = await signIn(t, 'vp@school.test');
  teacher = await signIn(t, 'teacher@school.test');
  yearId = ok(await admin.post('/academic-years').send({ name: '2027-28', startsOn: '2027-04-01', endsOn: '2028-03-31' })).id;
  kiran = ok(await admin.post('/students').send({ firstName: 'Kiran', admittedOn: '2027-04-01' })).id;
  head = ok(await acct.post('/fee-heads').send({ code: 'TUITION', name: 'Tuition', kind: 'TUITION' })).id;
});

const inbox = async (c: Client) => (await c.get('/me/approvals')).body.items as { id: string; process: string; summary: string }[];
const approve = (c: Client, id: string) => c.post(`/approval-requests/${id}/decisions`).send({ decision: 'APPROVE' });
const pay = (amount: number) => acct.post('/payments/counter').set('Idempotency-Key', randomUUID()).send({ studentId: kiran, method: 'CASH', amount, receivedOn: today });
const trial = async () => (await acct.get('/reports/trial-balance')).body as { rows: { code: string; debit: number; credit: number }[]; totalDebit: number; totalCredit: number };
const row = async (code: string) => (await trial()).rows.find((r) => r.code === code);

describe('refunds', () => {
  let paymentId: string;
  beforeEach(async () => {
    paymentId = ok(await pay(R(5_000))).id;
  });
  const ask = (amount: number) => acct.post('/refunds').send({ paymentId, amount, reason: 'Family is relocating' });
  const complete = (id: string) => acct.post(`/refunds/${id}/complete`).send({ reference: 'NEFT 88812', paidFrom: 'CASH' });
  async function approved(amount = R(2_000)) {
    const { id } = ok(await ask(amount));
    ok(await approve(principal, (await inbox(principal))[0]!.id));
    return id as string;
  }

  test('a request waits for the Principal', async () => {
    expect((await ask(R(2_000))).status).toBe(201);
    expect(await inbox(principal)).toEqual([expect.objectContaining({ process: 'REFUND' })]);
    expect(await inbox(vp)).toEqual([]);
  });

  test('cannot exceed what was received', async () => {
    expect((await ask(R(5_001))).body.error.code).toBe('REFUND_EXCEEDS_PAYMENT');
  });

  test('open requests count against the same payment', async () => {
    ok(await ask(R(3_000)));
    ok(await approve(principal, (await inbox(principal))[0]!.id));
    expect((await ask(R(3_000))).body.error.code).toBe('REFUND_EXCEEDS_PAYMENT');
  });

  test('cannot be recorded as paid before it is approved', async () => {
    const { id } = ok(await ask(R(2_000)));
    expect((await complete(id)).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('once paid, reduces the advance and the cash', async () => {
    expect((await complete(await approved())).status).toBe(200);
    expect((await acct.get(`/students/${kiran}/fee-statement`)).body.advance).toBe(R(3_000));
    expect(await row('CASH')).toMatchObject({ debit: R(3_000) });
    expect(await row('STUDENT_ADVANCES')).toMatchObject({ credit: R(3_000) });
  });

  test('cannot be paid if the advance has been used up in the meantime', async () => {
    const id = await approved(R(4_000));
    ok(await acct.post('/invoices').set('Idempotency-Key', randomUUID()).send({ studentId: kiran, academicYearId: yearId, dueDate: '2027-04-10', lines: [{ feeHeadId: head, amount: R(3_000), description: 'Tuition' }] }));
    expect((await complete(id)).body.error.code).toBe('INSUFFICIENT_ADVANCE');
  });

  test('cannot be paid twice, even at the same moment', async () => {
    const id = await approved();
    const codes = (await Promise.all([complete(id), complete(id)])).map((r) => r.status).sort();
    expect(codes).toEqual([200, 422]);
  });

  test('a payment with a refund against it cannot be reversed', async () => {
    await approved();
    ok(await acct.post(`/payments/${paymentId}/reverse`).send({ reason: 'Wrong student' }));
    const res = await approve(principal, (await inbox(principal))[0]!.id);
    expect(res.body.error.code).toBe('PAYMENT_HAS_REFUND');
  });
});

describe('expenses', () => {
  let categoryId: string;
  beforeEach(async () => {
    categoryId = ok(await acct.post('/expense-categories').send({ name: 'Stationery' })).id;
  });
  const claim = (amount: number, c: Client = teacher, over: object = {}) =>
    c.post('/expenses').send({ categoryId, payee: 'Sharma Books', amount, incurredOn: today, description: 'Chart paper for the science fair', ...over });
  const submit = (id: string, c: Client = teacher) => c.post(`/expenses/${id}/submit`);
  const payIt = (id: string) => acct.post(`/expenses/${id}/pay`).send({ paidFrom: 'BANK', reference: 'UTR 991', paidOn: today });

  test('any member of staff can raise a claim and sees only their own', async () => {
    ok(await claim(R(1_200)));
    ok(await claim(R(999), vp));
    expect((await teacher.get('/expenses')).body.items).toEqual([expect.objectContaining({ amount: R(1_200), status: 'DRAFT', mine: true })]);
    expect((await acct.get('/expenses')).body.items).toHaveLength(2);
  });

  test('a repeat of the same payee, amount and date is flagged', async () => {
    expect((await claim(R(1_200))).body.possibleDuplicate).toBe(false);
    expect((await claim(R(1_200))).body.possibleDuplicate).toBe(true);
  });

  test('nobody can submit somebody else\'s draft', async () => {
    const { id } = ok(await claim(R(1_200)));
    expect((await submit(id, vp)).status).toBe(404);
  });

  test('a small claim can be approved by the Vice Principal', async () => {
    ok(await submit(ok(await claim(R(20_000))).id));
    expect(await inbox(vp)).toHaveLength(1);
  });

  test('a claim above the limit goes to the Principal only', async () => {
    ok(await submit(ok(await claim(R(25_001))).id));
    expect(await inbox(vp)).toEqual([]);
    expect(await inbox(principal)).toHaveLength(1);
  });

  test('a claim that would break the budget goes to the Principal only', async () => {
    ok(await acct.put('/budgets').send({ financialYear: fy, categoryId, amount: R(1_000) }));
    ok(await submit(ok(await claim(R(1_200))).id));
    expect(await inbox(vp)).toEqual([]);
    expect(await inbox(principal)).toEqual([expect.objectContaining({ process: 'EXPENSE_OVER_BUDGET' })]);
  });

  test('approval records the liability', async () => {
    ok(await submit(ok(await claim(R(1_200))).id));
    ok(await approve(vp, (await inbox(vp))[0]!.id));
    expect(await row('ACCOUNTS_PAYABLE')).toMatchObject({ credit: R(1_200) });
  });

  test('payment clears it from the bank', async () => {
    const { id } = ok(await claim(R(1_200)));
    ok(await submit(id));
    ok(await approve(vp, (await inbox(vp))[0]!.id));
    expect((await payIt(id)).status).toBe(200);
    expect(await row('ACCOUNTS_PAYABLE')).toBeUndefined();
    expect(await row('BANK')).toMatchObject({ credit: R(1_200) });
  });

  test('cannot be paid before approval', async () => {
    const { id } = ok(await claim(R(1_200)));
    ok(await submit(id));
    expect((await payIt(id)).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('a refused claim is marked refused and posts nothing', async () => {
    ok(await submit(ok(await claim(R(1_200))).id));
    ok(await principal.post(`/approval-requests/${(await inbox(principal))[0]!.id}/decisions`).send({ decision: 'REJECT', comment: 'No bill attached' }));
    expect((await teacher.get('/expenses')).body.items[0].status).toBe('REJECTED');
    expect(await t.db.journalEntry.count()).toBe(0);
  });

  test('budget against actual', async () => {
    ok(await acct.put('/budgets').send({ financialYear: fy, categoryId, amount: R(50_000) }));
    ok(await submit(ok(await claim(R(1_200))).id));
    ok(await approve(vp, (await inbox(vp))[0]!.id));
    expect((await acct.get(`/reports/budget-utilisation?financialYear=${fy}`)).body.items).toEqual([{ category: 'Stationery', budget: R(50_000), spent: R(1_200) }]);
  });
});

describe('the books', () => {
  async function accounts() {
    ok(await pay(R(1)));
    ok(await acct.post('/ledger-accounts').send({ code: 'OFFICE_RENT', name: 'Office rent', type: 'EXPENSE' }));
    const list = (await acct.get('/ledger-accounts')).body.items as { id: string; code: string }[];
    return { rent: list.find((a) => a.code === 'OFFICE_RENT')!.id, cash: list.find((a) => a.code === 'CASH')!.id };
  }
  const voucher = (lines: object[]) => acct.post('/journal-vouchers').set('Idempotency-Key', randomUUID()).send({ date: today, memo: 'December rent', lines });

  test('a manual voucher posts only after the Principal approves it', async () => {
    const a = await accounts();
    expect((await voucher([{ accountId: a.rent, debit: R(40_000) }, { accountId: a.cash, credit: R(40_000) }])).status).toBe(201);
    expect(await row('OFFICE_RENT')).toBeUndefined();
    ok(await approve(principal, (await inbox(principal))[0]!.id));
    expect(await row('OFFICE_RENT')).toMatchObject({ debit: R(40_000) });
  });

  test('a voucher that does not balance is refused before anyone is asked', async () => {
    const a = await accounts();
    expect((await voucher([{ accountId: a.rent, debit: R(40_000) }, { accountId: a.cash, credit: R(39_000) }])).status).toBe(400);
    expect(await inbox(principal)).toEqual([]);
  });

  test('the trial balance balances', async () => {
    ok(await pay(R(5_000)));
    ok(await acct.post('/invoices').set('Idempotency-Key', randomUUID()).send({ studentId: kiran, academicYearId: yearId, dueDate: '2027-04-10', lines: [{ feeHeadId: head, amount: R(8_000), description: 'Tuition' }] }));
    const tb = await trial();
    expect(tb.totalDebit).toBe(tb.totalCredit);
    expect(tb.totalDebit).toBeGreaterThan(0);
  });

  test('the journal lists each entry with its lines and source', async () => {
    ok(await pay(R(5_000)));
    expect((await acct.get('/journal-entries')).body.items).toEqual([
      expect.objectContaining({ source: 'payment', reversed: false, lines: expect.arrayContaining([{ account: 'Cash in hand', debit: R(5_000), credit: 0 }]) }),
    ]);
  });

  test('locking a period stops postings into it', async () => {
    expect((await acct.post('/period-locks').send({ throughDate: today, reason: 'Month closed' })).status).toBe(201);
    expect((await pay(R(10))).body.error.code).toBe('PERIOD_LOCKED');
  });

  test.each([['the administrator', () => admin], ['a teacher', () => teacher]])('%s cannot see the books', async (_n, who) => {
    expect((await who().get('/reports/trial-balance')).status).toBe(403);
    expect((await who().get('/journal-entries')).status).toBe(403);
  });

  test('the Principal can read them but not lock a period', async () => {
    expect((await principal.get('/reports/trial-balance')).status).toBe(200);
    expect((await principal.post('/period-locks').send({ throughDate: today, reason: 'nope' })).status).toBe(403);
  });
});

describe('when no payment gateway is configured', () => {
  test('a parent is told online payment is not available', async () => {
    const g = ok(await admin.post(`/students/${kiran}/guardians`).send({ firstName: 'Suresh', email: 'suresh@example.test', relation: 'FATHER', isPrimary: true }));
    t.mail.sent.length = 0;
    ok(await admin.post(`/students/${kiran}/guardians/${g.guardianId}/invite`));
    const token = /#token=([\w-]+)/.exec(t.mail.sent[0]!.text)![1]!;
    await t.http().post('/api/v1/auth/invite/accept').set('Origin', ORIGIN).send({ token, newPassword: PASSWORD });
    const parent = await signIn(t, 'suresh@example.test');
    expect((await parent.get(`/me/fees?student=${kiran}`)).body.onlinePayments).toBe(false);
    const res = await parent.post('/me/payments/online-orders').send({ studentId: kiran });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('INTEGRATION_NOT_CONFIGURED');
  });
});
