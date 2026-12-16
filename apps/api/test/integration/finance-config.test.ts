import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { post as postEntry } from '../../src/modules/finance/ledger.js';

let t: Ctx;
let admin: Client;
let acct: Client;
let principal: Client;
let vp: Client;
let teacher: Client;
let yearId: string;
let classId: string;
let kiran: string;
let tuition: string;

function ok<T>(res: { status: number; body: T }): T {
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}
const rupees = (n: number) => n * 100;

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
  classId = ok(await admin.post('/classes').send({ name: 'VII', level: 7, stage: 'MIDDLE' })).id;
  const section = ok(await admin.post('/sections').send({ academicYearId: yearId, classId, name: 'A', capacity: 40 })).id;
  kiran = ok(await admin.post('/students').send({ firstName: 'Kiran', admittedOn: '2027-04-05' })).id;
  ok(await admin.post('/sections/allocations').send({ sectionId: section, studentIds: [kiran], joinedOn: '2027-04-01' }));
  tuition = ok(await acct.post('/fee-heads').send({ code: 'TUITION', name: 'Tuition', kind: 'TUITION' })).id;
});

const pending = async (c: Client) => (await c.get('/me/approvals')).body.items as { id: string; process: string; summary: string }[];
const decide = (c: Client, id: string, decision: 'APPROVE' | 'REJECT', comment?: string) =>
  c.post(`/approval-requests/${id}/decisions`).send({ decision, ...(comment ? { comment } : {}) });

describe('the ledger', () => {
  const entry = (lines: { account: string; debit?: number; credit?: number }[], date = '2027-05-10') =>
    t.db.$transaction((tx) => postEntry(tx, { date, memo: 'test', sourceType: 'test', sourceId: kiran, userId: null, lines }));

  test('accepts a balanced entry', async () => {
    await entry([{ account: 'CASH', debit: rupees(100) }, { account: 'FEES_RECEIVABLE', credit: rupees(100) }]);
    expect(await t.db.journalLine.count()).toBe(2);
  });

  test('the database refuses an entry that does not balance', async () => {
    await expect(entry([{ account: 'CASH', debit: rupees(100) }, { account: 'FEES_RECEIVABLE', credit: rupees(99) }])).rejects.toThrow(/does not balance/);
    expect(await t.db.journalEntry.count()).toBe(0);
  });

  test('the database refuses a line that is both a debit and a credit', async () => {
    await entry([{ account: 'CASH', debit: 1 }, { account: 'BANK', credit: 1 }]);
    const e = await t.db.journalEntry.findFirstOrThrow();
    const a = await t.db.ledgerAccount.findFirstOrThrow();
    await expect(t.db.journalLine.create({ data: { journalEntryId: e.id, ledgerAccountId: a.id, debit: 5n, credit: 5n } })).rejects.toThrow();
  });

  test('the application cannot edit a posted line', async () => {
    await entry([{ account: 'CASH', debit: 100 }, { account: 'BANK', credit: 100 }]);
    await expect(t.db.journalLine.updateMany({ data: { debit: 1n } })).rejects.toThrow(/permission denied/);
  });

  test('the application cannot delete a posted entry', async () => {
    await entry([{ account: 'CASH', debit: 100 }, { account: 'BANK', credit: 100 }]);
    await expect(t.db.$executeRaw`DELETE FROM journal_lines`).rejects.toThrow(/permission denied/);
  });

  test('the database refuses a posting into a locked period', async () => {
    await t.db.periodLock.create({ data: { throughDate: new Date('2027-04-30'), reason: 'April closed' } });
    await expect(entry([{ account: 'CASH', debit: 100 }, { account: 'BANK', credit: 100 }], '2027-04-30')).rejects.toThrow(/locked/);
    await entry([{ account: 'CASH', debit: 100 }, { account: 'BANK', credit: 100 }], '2027-05-01');
  });

  test('entries are numbered in the financial year of their date', async () => {
    await entry([{ account: 'CASH', debit: 100 }, { account: 'BANK', credit: 100 }], '2027-03-31');
    await entry([{ account: 'CASH', debit: 100 }, { account: 'BANK', credit: 100 }], '2027-04-01');
    const rows = await t.db.journalEntry.findMany({ orderBy: { date: 'asc' } });
    expect(rows.map((r) => r.financialYear)).toEqual(['2026-27', '2027-28']);
  });
});

describe('fee heads', () => {
  test('a head is created with its own income account', async () => {
    const res = await acct.get('/fee-heads');
    expect(res.body.items).toEqual([expect.objectContaining({ code: 'TUITION', name: 'Tuition', account: 'Tuition income' })]);
  });

  test('a code can be used once', async () => {
    expect((await acct.post('/fee-heads').send({ code: 'TUITION', name: 'Again', kind: 'TUITION' })).status).toBe(409);
  });

  test.each([['the administrator', () => admin], ['a teacher', () => teacher], ['the Principal', () => principal]])('%s cannot create one', async (_n, who) => {
    expect((await who().post('/fee-heads').send({ code: 'EXAM', name: 'Exams', kind: 'EXAM' })).status).toBe(403);
  });
});

describe('fee structures', () => {
  const draft = () => ({
    academicYearId: yearId, name: 'Class VII 2027-28', classId,
    items: [{ feeHeadId: tuition, amount: rupees(10_000), months: [4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2, 3], dueDay: 10 }],
  });
  const create = async () => ok(await acct.post('/fee-structures').send(draft())).id as string;
  const submit = (id: string) => acct.post(`/fee-structures/${id}/submit`);

  test('starts as a draft', async () => {
    await create();
    expect((await acct.get('/fee-structures')).body.items).toEqual([expect.objectContaining({ status: 'DRAFT', className: 'VII', year: '2027-28' })]);
  });

  test('can be simulated before anyone approves it', async () => {
    const id = await create();
    expect((await acct.post(`/fee-structures/${id}/simulate`)).body).toEqual({ students: 1, perStudent: rupees(120_000), total: rupees(120_000) });
  });

  test('submitting puts it in the Principal inbox and not the Vice Principal inbox', async () => {
    expect((await submit(await create())).status).toBe(200);
    expect(await pending(principal)).toEqual([expect.objectContaining({ process: 'FEE_STRUCTURE', summary: 'Fee structure: Class VII 2027-28' })]);
    expect(await pending(vp)).toEqual([]);
  });

  test('the Principal approves it', async () => {
    ok(await submit(await create()));
    const [req] = await pending(principal);
    expect((await decide(principal, req!.id, 'APPROVE')).status).toBe(200);
    expect((await acct.get('/fee-structures')).body.items[0].status).toBe('APPROVED');
  });

  test('a refusal returns it to draft', async () => {
    ok(await submit(await create()));
    ok(await decide(principal, (await pending(principal))[0]!.id, 'REJECT', 'Check the tuition figure'));
    expect((await acct.get('/fee-structures')).body.items[0].status).toBe('DRAFT');
  });

  test('a draft can be edited, a submitted or approved one cannot', async () => {
    const id = await create();
    expect((await acct.put(`/fee-structures/${id}`).send({ ...draft(), name: 'Renamed' })).status).toBe(200);
    ok(await submit(id));
    expect((await acct.put(`/fee-structures/${id}`).send(draft())).body.error.code).toBe('INVALID_TRANSITION');
    ok(await decide(principal, (await pending(principal))[0]!.id, 'APPROVE'));
    expect((await acct.put(`/fee-structures/${id}`).send(draft())).body.error.code).toBe('INVALID_TRANSITION');
  });

  test.each([
    ['a negative amount', { amount: -1 }],
    ['a fractional amount of paise', { amount: 100.5 }],
    ['no months', { months: [] }],
    ['a repeated month', { months: [4, 4] }],
    ['a due day that not every month has', { dueDay: 31 }],
  ])('%s is refused', async (_n, over) => {
    const body = draft();
    body.items = [{ ...body.items[0]!, ...over }];
    expect((await acct.post('/fee-structures').send(body)).status).toBe(400);
  });
});

describe('approvals', () => {
  async function structureRequest() {
    const id = ok(await acct.post('/fee-structures').send({ academicYearId: yearId, name: 'S', items: [{ feeHeadId: tuition, amount: 100, months: [4], dueDay: 1 }] })).id;
    ok(await acct.post(`/fee-structures/${id}/submit`));
    return (await t.db.approvalRequest.findFirstOrThrow()).id;
  }

  test('someone without the approving role cannot decide, even knowing the id', async () => {
    const id = await structureRequest();
    for (const c of [teacher, admin, vp]) expect((await decide(c, id, 'APPROVE')).status).toBe(403);
  });

  test('the person who asked can never be the one who approves', async () => {
    const id = await structureRequest();
    const user = await t.db.user.findUniqueOrThrow({ where: { loginIdentifier: 'acct@school.test' } });
    const role = await t.db.role.findUniqueOrThrow({ where: { key: 'PRINCIPAL' } });
    await t.db.userRole.create({ data: { userId: user.id, roleId: role.id, validFrom: new Date('2020-01-01') } });
    expect(await pending(acct)).toEqual([]);
    const res = await decide(acct, id, 'APPROVE');
    expect(res.status).toBe(403);
  });

  test('two approvers deciding at the same moment record one decision', async () => {
    const id = await structureRequest();
    await t.createUser('principal2@school.test', ['PRINCIPAL']);
    const p2 = await signIn(t, 'principal2@school.test');
    const codes = (await Promise.all([decide(principal, id, 'APPROVE'), decide(p2, id, 'REJECT', 'no')])).map((r) => r.status).sort();
    expect(codes).toEqual([200, 422]);
    expect(await t.db.approvalDecision.count()).toBe(1);
  });

  test('a refusal needs a comment', async () => {
    const id = await structureRequest();
    expect((await decide(principal, id, 'REJECT')).status).toBe(400);
  });

  describe('delegation', () => {
    const day = (offset: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(Date.now() + offset * 86_400_000);
    const delegate = async (from: string, to: string) => {
      const user = await t.db.user.findUniqueOrThrow({ where: { loginIdentifier: 'vp@school.test' } });
      return principal.post('/approval-delegations').send({ toUserId: user.id, validFrom: from, validUntil: to });
    };

    test('a current delegate can decide in the delegator\'s place', async () => {
      const id = await structureRequest();
      ok(await delegate(day(-1), day(5)));
      expect(await pending(vp)).toHaveLength(1);
      expect((await decide(vp, id, 'APPROVE')).status).toBe(200);
    });

    test('an expired delegation grants nothing', async () => {
      const id = await structureRequest();
      ok(await delegate(day(-10), day(-1)));
      expect((await decide(vp, id, 'APPROVE')).status).toBe(403);
    });

    test('a delegation stops working when the delegator loses the role', async () => {
      const id = await structureRequest();
      ok(await delegate(day(-1), day(5)));
      await t.db.userRole.deleteMany({ where: { role: { key: 'PRINCIPAL' } } });
      expect((await decide(vp, id, 'APPROVE')).status).toBe(403);
    });
  });
});

describe('scholarships and concessions', () => {
  let schemeId: string;
  beforeEach(async () => {
    schemeId = ok(await acct.post('/scholarship-schemes').send({ name: 'Merit', kind: 'SCHOLARSHIP', calc: 'PERCENT', value: 50, feeHeadIds: [tuition] })).id;
  });
  const propose = () => acct.post('/scholarship-awards').send({ schemeId, studentId: kiran, academicYearId: yearId, reason: 'Topped Class VI' });

  test('a proposed award waits for approval, and either the VP or the Principal can give it', async () => {
    expect((await propose()).status).toBe(201);
    expect(await pending(vp)).toEqual([expect.objectContaining({ process: 'SCHOLARSHIP_AWARD', summary: 'Merit for Kiran' })]);
    expect(await pending(principal)).toHaveLength(1);
    ok(await decide(vp, (await pending(vp))[0]!.id, 'APPROVE'));
    expect((await acct.get('/scholarship-awards')).body.items[0].status).toBe('APPROVED');
  });

  test('a refused award is rejected', async () => {
    ok(await propose());
    ok(await decide(principal, (await pending(principal))[0]!.id, 'REJECT', 'Budget used up'));
    expect((await acct.get('/scholarship-awards')).body.items[0].status).toBe('REJECTED');
  });

  test('only an approved award can be revoked', async () => {
    const { id } = ok(await propose());
    expect((await principal.post(`/scholarship-awards/${id}/revoke`).send({ reason: 'Left the team' })).body.error.code).toBe('INVALID_TRANSITION');
    ok(await decide(principal, (await pending(principal))[0]!.id, 'APPROVE'));
    expect((await principal.post(`/scholarship-awards/${id}/revoke`).send({ reason: 'Left the team' })).status).toBe(200);
  });

  test('the same scheme cannot be proposed twice for a student in a year', async () => {
    ok(await propose());
    expect((await propose()).body.error.code).toBe('ALREADY_PROPOSED');
  });

  test.each([0, 101, 12.5])('a percentage of %s is refused', async (value) => {
    expect((await acct.post('/scholarship-schemes').send({ name: 'Bad', kind: 'CONCESSION', calc: 'PERCENT', value, feeHeadIds: [tuition] })).status).toBe(400);
  });
});
