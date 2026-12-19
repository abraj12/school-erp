import { randomUUID } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { Invoices } from '../../src/modules/finance/invoices.js';
import { startApp, signIn, PASSWORD, ORIGIN, type Ctx, type Client } from '../support/app.js';

let t: Ctx;
let admin: Client;
let acct: Client;
let principal: Client;
let teacher: Client;
let kiran: string;
let zoya: string;
let head: string;
let yearId: string;
let classId: string;

function ok<T>(res: { status: number; body: T }): T {
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}
const R = (n: number) => n * 100;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(Date.now());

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
  const section = ok(await admin.post('/sections').send({ academicYearId: yearId, classId, name: 'A', capacity: 40 })).id;
  kiran = ok(await admin.post('/students').send({ firstName: 'Kiran', admittedOn: '2027-04-01' })).id;
  zoya = ok(await admin.post('/students').send({ firstName: 'Zoya', admittedOn: '2027-04-01' })).id;
  ok(await admin.post('/sections/allocations').send({ sectionId: section, studentIds: [kiran, zoya], joinedOn: '2027-04-01' }));
  head = ok(await acct.post('/fee-heads').send({ code: 'TUITION', name: 'Tuition', kind: 'TUITION' })).id;
});

const pay = async (amount: number, over: object = {}, studentId = kiran) =>
  ok(await acct.post('/payments/counter').set('Idempotency-Key', randomUUID()).send({ studentId, method: 'CASH', amount, receivedOn: today, ...over }));
const invoice = async (amount: number, dueDate = '2027-04-10') =>
  ok(await acct.post('/invoices').set('Idempotency-Key', randomUUID()).send({ studentId: kiran, academicYearId: yearId, dueDate, lines: [{ feeHeadId: head, amount, description: 'Tuition' }] })).id as string;
async function approveAll() {
  for (const r of (await principal.get('/me/approvals')).body.items) {
    ok(await principal.post(`/approval-requests/${r.id}/decisions`).send({ decision: 'APPROVE' }));
  }
}

/** The visible text of a pdfkit document: inflate each stream and decode its hex strings. */
function pdfText(pdf: Buffer): string {
  let out = '';
  const raw = pdf.toString('latin1');
  for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)\nendstream/g)) {
    let body: string;
    try {
      body = inflateSync(Buffer.from(m[1]!, 'latin1')).toString('latin1');
    } catch {
      body = m[1]!;
    }
    for (const op of body.matchAll(/\[([^\]]*)\]\s*TJ/g)) {
      for (const hex of op[1]!.matchAll(/<([0-9a-fA-F]+)>/g)) out += Buffer.from(hex[1]!, 'hex').toString('latin1');
      out += '\n';
    }
  }
  return out;
}

describe('PDF receipts', () => {
  const download = (c: Client, path: string) =>
    c.get(path).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    });
  let id: string;
  beforeEach(async () => {
    await invoice(R(8_000));
    id = (await pay(R(3_500))).id;
  });

  test('staff can download the receipt as a PDF', async () => {
    const res = await download(acct, `/payments/${id}/receipt.pdf`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="receipt-.*\.pdf"/);
    const text = pdfText(res.body as Buffer);
    for (const expected of ['Fee receipt', 'RCP/', 'Kiran', 'Rs. 3,500.00']) expect(text).toContain(expected);
  });

  test('a cheque that has not cleared says so on the paper', async () => {
    const c = await pay(R(100), { method: 'CHEQUE', instrumentRef: '004512' });
    expect(pdfText((await download(acct, `/payments/${c.id}/receipt.pdf`)).body as Buffer)).toContain('Subject to realisation');
  });

  test('a bounced cheque is marked on the paper', async () => {
    const c = await pay(R(100), { method: 'CHEQUE', instrumentRef: '004512' });
    ok(await acct.post(`/payments/${c.id}/bounce`).send({ reason: 'Insufficient funds' }));
    expect(pdfText((await download(acct, `/payments/${c.id}/receipt.pdf`)).body as Buffer)).toContain('NOT VALID');
  });

  test('a teacher cannot download it', async () => {
    expect((await teacher.get(`/payments/${id}/receipt.pdf`)).status).toBe(403);
  });

  describe('for parents', () => {
    let parent: Client;
    beforeEach(async () => {
      const g = ok(await admin.post(`/students/${kiran}/guardians`).send({ firstName: 'Suresh', email: 'suresh@example.test', relation: 'FATHER', isPrimary: true }));
      t.mail.sent.length = 0;
      ok(await admin.post(`/students/${kiran}/guardians/${g.guardianId}/invite`));
      const token = /#token=([\w-]+)/.exec(t.mail.sent[0]!.text)![1]!;
      await t.http().post('/api/v1/auth/invite/accept').set('Origin', ORIGIN).send({ token, newPassword: PASSWORD });
      parent = await signIn(t, 'suresh@example.test');
    });

    test('their own child\'s receipt', async () => {
      expect((await download(parent, `/me/receipts/${id}/pdf`)).status).toBe(200);
    });
    test('not another family\'s', async () => {
      const theirs = await pay(R(50), {}, zoya);
      expect((await parent.get(`/me/receipts/${theirs.id}/pdf`)).status).toBe(404);
    });
    test('not once portal access is withdrawn', async () => {
      await t.db.studentGuardian.updateMany({ data: { portalAccess: false } });
      expect((await parent.get(`/me/receipts/${id}/pdf`)).status).toBe(404);
    });
  });
});

describe('bank reconciliation', () => {
  const load = (lines: object[]) => acct.post('/bank-statement-lines').send({ lines });
  const line = (reference: string, amount: number, description = 'NEFT CR') => ({ date: today, reference, amount, description });
  const list = async () => (await acct.get('/bank-statement-lines')).body.items as { id: string; status: string; matchedTo: string | null }[];

  test('a credit that matches a bank transfer by reference and amount is matched to its receipt', async () => {
    await pay(R(4_000), { method: 'BANK_TRANSFER', instrumentRef: 'UTR777' });
    expect((await load([line('UTR777', R(4_000))])).body).toEqual({ added: 1, alreadyLoaded: 0 });
    expect(await list()).toEqual([expect.objectContaining({ status: 'MATCHED', matchedTo: expect.stringMatching(/^Receipt RCP/) })]);
  });

  test('a credit that matches a gateway settlement by UTR is matched to it', async () => {
    await t.db.settlement.create({ data: { provider: 'RAZORPAY', providerSettlementId: 'setl_9', amount: BigInt(R(7_840)), fees: 0n, tax: 0n, settledOn: new Date(today), utr: 'UTR999' } });
    ok(await load([line('UTR999', R(7_840))]));
    expect(await list()).toEqual([expect.objectContaining({ status: 'MATCHED', matchedTo: 'Settlement setl_9' })]);
  });

  test('the right reference with the wrong amount is a mismatch', async () => {
    await pay(R(4_000), { method: 'BANK_TRANSFER', instrumentRef: 'UTR777' });
    ok(await load([line('UTR777', R(3_900))]));
    expect((await list())[0]!.status).toBe('MISMATCH');
  });

  test('a credit nothing explains is unmatched', async () => {
    ok(await load([line('MYSTERY', R(12_345))]));
    expect((await list())[0]!.status).toBe('UNMATCHED');
  });

  test('loading the same statement twice adds nothing', async () => {
    ok(await load([line('A', R(1)), line('B', R(2))]));
    expect((await load([line('A', R(1)), line('B', R(2)), line('C', R(3))])).body).toEqual({ added: 1, alreadyLoaded: 2 });
  });

  test('a line that was unmatched is matched once the payment has been recorded', async () => {
    ok(await load([line('LATE1', R(900))]));
    await pay(R(900), { method: 'UPI_COUNTER', instrumentRef: 'LATE1' });
    expect((await acct.post('/bank-statement-lines/rematch')).body).toEqual({ matched: 1 });
  });

  test('one payment cannot explain two bank credits', async () => {
    await pay(R(900), { method: 'BANK_TRANSFER', instrumentRef: 'DUP' });
    ok(await load([line('DUP', R(900), 'first'), { ...line('DUP', R(900), 'second'), date: '2026-01-02' }]));
    expect((await list()).map((l) => l.status).sort()).toEqual(['MATCHED', 'UNMATCHED']);
  });

  test('an exception is closed with a note', async () => {
    ok(await load([line('MYSTERY', R(12_345))]));
    const [l] = await list();
    expect((await acct.post(`/bank-statement-lines/${l!.id}/resolve`).send({ note: 'Interest credited by the bank' })).status).toBe(200);
    expect((await list())[0]!.status).toBe('RESOLVED');
  });

  test('a teacher cannot see the bank statement', async () => {
    expect((await teacher.get('/bank-statement-lines')).status).toBe(403);
  });
});

describe('month-end checks', () => {
  const checks = async () => (await acct.get('/reports/month-end-checks')).body.items as { key: string; ok: boolean; books: number; records: number }[];
  const lock = () => acct.post('/period-locks').send({ throughDate: today, reason: 'Month closed' });

  test('all pass when everything has gone through the system', async () => {
    await invoice(R(8_000));
    await pay(R(9_000));
    expect(await checks()).toEqual([
      { key: 'trial_balance', ok: true, books: R(17_000), records: R(17_000) },
      { key: 'fees_receivable', ok: true, books: 0, records: 0 },
      { key: 'student_advances', ok: true, books: R(1_000), records: R(1_000) },
      { key: 'gateway_clearing', ok: true, books: 0, records: 0 },
    ]);
    expect((await lock()).status).toBe(201);
  });

  test('money in clearing is checked against online payments not yet settled', async () => {
    const p = await t.db.payment.create({ data: { studentId: kiran, method: 'ONLINE', amount: BigInt(R(500)), status: 'CAPTURED', receiptNo: 'RCP/t/1', receivedOn: new Date(today) } });
    expect((await checks()).find((c) => c.key === 'gateway_clearing')).toEqual({ key: 'gateway_clearing', ok: false, books: 0, records: R(500) });
    expect(p.id).toBeDefined();
  });

  describe('when a voucher has moved receivables without an invoice', () => {
    beforeEach(async () => {
      await invoice(R(8_000));
      ok(await acct.post('/ledger-accounts').send({ code: 'WRITE_OFFS', name: 'Write-offs', type: 'EXPENSE' }));
      const accounts = (await acct.get('/ledger-accounts')).body.items as { id: string; code: string }[];
      const id = (code: string) => accounts.find((a) => a.code === code)!.id;
      ok(await acct.post('/journal-vouchers').set('Idempotency-Key', randomUUID()).send({ date: today, memo: 'Manual write-off', lines: [{ accountId: id('WRITE_OFFS'), debit: R(1_000) }, { accountId: id('FEES_RECEIVABLE'), credit: R(1_000) }] }));
      await approveAll();
    });

    test('the check names the difference', async () => {
      expect((await checks()).find((c) => c.key === 'fees_receivable')).toEqual({ key: 'fees_receivable', ok: false, books: R(7_000), records: R(8_000) });
    });

    test('and the month cannot be locked', async () => {
      const res = await lock();
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('CHECKS_FAILING');
      expect(await t.db.periodLock.count()).toBe(0);
    });
  });
});

describe('financial statements', () => {
  beforeEach(async () => {
    await invoice(R(8_000));
    await pay(R(5_000));
    const categoryId = ok(await acct.post('/expense-categories').send({ name: 'Stationery' })).id;
    const { id } = ok(await acct.post('/expenses').send({ categoryId, payee: 'Sharma Books', amount: R(1_200), incurredOn: today, description: 'Chart paper' }));
    ok(await acct.post(`/expenses/${id}/submit`));
    await approveAll();
  });

  test('income and expenditure for a period', async () => {
    expect((await acct.get(`/reports/income-expenditure?from=${today}&to=${today}`)).body).toEqual({
      from: today, to: today,
      income: [{ name: 'Tuition income', amount: R(8_000) }], totalIncome: R(8_000),
      expenditure: [{ name: 'Stationery', amount: R(1_200) }], totalExpenditure: R(1_200),
      surplus: R(6_800),
    });
  });

  test('a period with nothing in it', async () => {
    expect((await acct.get('/reports/income-expenditure?from=2020-04-01&to=2021-03-31')).body).toMatchObject({ income: [], surplus: 0 });
  });

  test('the balance sheet balances, with the surplus on the right-hand side', async () => {
    expect((await acct.get('/reports/balance-sheet')).body).toEqual({
      asOf: today,
      assets: [{ name: 'Cash in hand', amount: R(5_000) }, { name: 'Fees receivable', amount: R(3_000) }], totalAssets: R(8_000),
      liabilities: [{ name: 'Accounts payable', amount: R(1_200) }], totalLiabilities: R(1_200),
      equity: [{ name: 'Surplus to date', amount: R(6_800) }], totalEquity: R(6_800),
    });
  });

  test('the dates must be in order', async () => {
    expect((await acct.get('/reports/income-expenditure?from=2027-02-01&to=2027-01-01')).status).toBe(400);
  });

  test('the administrator cannot see them', async () => {
    expect((await admin.get('/reports/balance-sheet')).status).toBe(403);
  });
});

describe('per-student fees agreed with a family', () => {
  const ALL = [4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2, 3];
  beforeEach(async () => {
    const { id } = ok(await acct.post('/fee-structures').send({ academicYearId: yearId, name: 'VII', classId, items: [{ feeHeadId: head, amount: R(10_000), months: ALL, dueDay: 10 }] }));
    ok(await acct.post(`/fee-structures/${id}/submit`));
    await approveAll();
  });
  const ask = (amount: number) => acct.post('/fee-overrides').send({ studentId: kiran, academicYearId: yearId, feeHeadId: head, amount, reason: 'Agreed by the management committee' });
  const bill = async (period: string) => {
    const id = ok(await acct.post('/invoice-runs').send({ academicYearId: yearId, period })).id as string;
    ok(await acct.post(`/invoice-runs/${id}/approve`));
    await t.app.get(Invoices).execute(id);
    return ok(await acct.get(`/invoice-runs/${id}`));
  };
  const totals = async () => Object.fromEntries((await t.db.invoice.findMany()).map((i) => [i.studentId, Number(i.total)]));

  test('change nothing until the Principal approves', async () => {
    expect((await ask(R(6_000))).status).toBe(201);
    await bill('2027-04');
    expect(await totals()).toEqual({ [kiran]: R(10_000), [zoya]: R(10_000) });
  });

  test('replace the standard amount for that student only', async () => {
    ok(await ask(R(6_000)));
    await approveAll();
    await bill('2027-04');
    expect(await totals()).toEqual({ [kiran]: R(6_000), [zoya]: R(10_000) });
  });

  test('an amount of zero means the fee is not charged at all', async () => {
    ok(await ask(0));
    await approveAll();
    await bill('2027-04');
    expect(await totals()).toEqual({ [zoya]: R(10_000) });
  });

  test('the Principal sees both figures before deciding', async () => {
    ok(await ask(R(6_000)));
    expect((await principal.get('/me/approvals')).body.items[0]).toMatchObject({ process: 'FEE_OVERRIDE', summary: 'Tuition for Kiran at ₹6,000 instead of the standard fee: Agreed by the management committee' });
  });

  test('a second one cannot be raised while the first is open or in force', async () => {
    ok(await ask(R(6_000)));
    expect((await ask(R(5_000))).body.error.code).toBe('ALREADY_EXISTS');
  });

  test('ending it returns the student to the standard fee from the next run', async () => {
    const { id } = ok(await ask(R(6_000)));
    await approveAll();
    expect((await principal.post(`/fee-overrides/${id}/end`).send({ reason: 'Agreement has run out' })).status).toBe(200);
    await bill('2027-04');
    expect((await totals())[kiran]).toBe(R(10_000));
  });

  test('a teacher cannot ask for one', async () => {
    expect((await teacher.post('/fee-overrides').send({ studentId: kiran, academicYearId: yearId, feeHeadId: head, amount: 1, reason: 'please' })).status).toBe(403);
  });
});

describe('late fees charged per day', () => {
  const rule = (over: object = {}) => acct.post('/late-fee-rules').send({ feeHeadId: head, name: 'Late tuition', graceDays: 5, kind: 'PER_DAY', value: R(20), ...over });
  const run = (asOf: string) => acct.post('/late-fee-runs').send({ asOf });
  const lateTotal = async () => Number((await t.db.invoiceLine.aggregate({ where: { kind: 'LATE_FEE', voided: false }, _sum: { amount: true } }))._sum.amount ?? 0n);
  beforeEach(() => invoice(R(8_000), '2027-04-10'));

  test('nothing inside the grace period', async () => {
    ok(await rule());
    expect((await run('2027-04-15')).body).toEqual({ invoices: 0 });
  });

  test('the daily rate times the days past the grace period', async () => {
    ok(await rule());
    ok(await run('2027-04-25'));
    expect(await lateTotal()).toBe(R(200));
  });

  test('a later run charges only the days since the last one', async () => {
    ok(await rule());
    ok(await run('2027-04-25'));
    ok(await run('2027-05-05'));
    expect(await lateTotal()).toBe(R(400));
  });

  test('running twice for the same date charges once', async () => {
    ok(await rule());
    ok(await run('2027-04-25'));
    expect((await run('2027-04-25')).body).toEqual({ invoices: 0 });
  });

  test('the cap is on the total across all runs', async () => {
    ok(await rule({ cap: R(300) }));
    ok(await run('2027-04-25'));
    ok(await run('2027-06-30'));
    expect(await lateTotal()).toBe(R(300));
  });

  test('stops once the invoice is paid', async () => {
    ok(await rule());
    ok(await run('2027-04-25'));
    const inv = await t.db.invoice.findFirstOrThrow({ where: { periodKey: 'one-off' } });
    await pay(R(8_000), { invoiceIds: [inv.id] });
    expect((await run('2027-05-25')).body).toEqual({ invoices: 0 });
  });
});
