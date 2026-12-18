import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, today, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let lib: Client;
let accountant: Client;
let admissionNo: string;
let feeHeadId: string;
let titleId: string;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  await t.createUser('library@school.test', ['LIBRARIAN']);
  lib = await signIn(t, 'library@school.test');
  await t.createUser('accounts@school.test', ['ACCOUNTANT']);
  accountant = await signIn(t, 'accounts@school.test');
  admissionNo = (await t.db.student.findUniqueOrThrow({ where: { id: s.kiran } })).admissionNo;
  const account = await t.db.ledgerAccount.create({ data: { code: 'LIBRARY_FINES', name: 'Library fines', type: 'INCOME' } });
  feeHeadId = (await t.db.feeHead.create({ data: { code: 'LIB_FINE', name: 'Library fine', kind: 'OTHER', ledgerAccountId: account.id } })).id;
  ok(await lib.put('/library/policies').send({ memberKind: 'STUDENT', maxLoans: 2, loanDays: 14, maxRenewals: 1 }));
  ok(await accountant.put('/library/fines').send({ finePerDay: 200, fineCap: 5_000, feeHeadId }));
  ok(await lib.put('/library/policies').send({ memberKind: 'EMPLOYEE', maxLoans: 5, loanDays: 30, maxRenewals: 2 }));
  titleId = ok(await lib.post('/library/titles').send({ title: 'Malgudi Days', authors: 'R. K. Narayan', category: 'Fiction' })).id;
  for (const accessionNo of ['B001', 'B002', 'B003']) ok(await lib.post(`/library/titles/${titleId}/copies`).send({ accessionNo }));
});

const issue = (accessionNo = 'B001', over: object = {}) => lib.post('/library/loans').send({ accessionNo, admissionNo, ...over });
const giveBack = (accessionNo = 'B001', condition = 'OK') => lib.post('/library/returns').send({ accessionNo, condition });
const overdueBy = (days: number) => t.db.loan.updateMany({ data: { issuedOn: new Date(day(-days - 14)), dueOn: new Date(day(-days)) } });

describe('lending a book', () => {
  test('it is due after the number of days in the policy', async () => {
    const res = await issue();
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ title: 'Malgudi Days', borrower: 'Kiran', dueOn: day(14) });
  });

  test('the catalogue shows one fewer on the shelf', async () => {
    ok(await issue());
    expect((await lib.get('/library/titles')).body.items).toEqual([expect.objectContaining({ title: 'Malgudi Days', copies: 3, available: 2 })]);
  });

  test('a copy that is out cannot go out again', async () => {
    ok(await issue());
    expect((await lib.post('/library/loans').send({ accessionNo: 'B001', employeeCode: (await t.db.employee.findUniqueOrThrow({ where: { id: s.meeraId } })).employeeCode })).body.error.code).toBe('COPY_NOT_AVAILABLE');
  });

  test('two desks scanning the same copy at once: one loan', async () => {
    const code = (await t.db.employee.findUniqueOrThrow({ where: { id: s.meeraId } })).employeeCode;
    const results = await Promise.all([issue(), lib.post('/library/loans').send({ accessionNo: 'B001', employeeCode: code })]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await t.db.loan.count()).toBe(1);
  });

  test('nobody goes over their limit', async () => {
    ok(await issue('B001'));
    ok(await issue('B002'));
    expect((await issue('B003')).body.error.code).toBe('LOAN_LIMIT');
  });

  test('nor by asking at two desks at once', async () => {
    ok(await issue('B001'));
    const results = await Promise.all([issue('B002'), issue('B003')]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
  });

  test('an overdue book blocks the next one', async () => {
    ok(await issue());
    await overdueBy(1);
    expect((await issue('B002')).body.error.code).toBe('OVERDUE_BOOKS');
  });

  test('the librarian can lend anyway, with a reason that is kept', async () => {
    ok(await issue());
    await overdueBy(1);
    expect((await issue('B002', { overrideReason: 'Needed for the board exam project' })).status).toBe(201);
    expect(await t.db.loan.count({ where: { overrideReason: 'Needed for the board exam project' } })).toBe(1);
  });

  test('a student who has left cannot borrow', async () => {
    await t.db.student.update({ where: { id: s.kiran }, data: { status: 'WITHDRAWN' } });
    expect((await issue()).status).toBe(404);
  });

  test('a teacher cannot run the desk', async () => {
    expect((await s.meera.post('/library/loans').send({ accessionNo: 'B001', admissionNo })).status).toBe(403);
  });
});

describe('getting it back', () => {
  beforeEach(async () => {
    ok(await issue());
  });

  test('on time costs nothing', async () => {
    expect((await giveBack()).body).toEqual({ daysLate: 0, fine: 0, lostCharge: 0 });
    expect(await t.db.invoice.count()).toBe(0);
    expect((await t.db.bookCopy.findUniqueOrThrow({ where: { accessionNo: 'B001' } })).status).toBe('AVAILABLE');
  });

  test('seven days late is seven days of fine, raised as an invoice', async () => {
    await overdueBy(7);
    expect((await giveBack()).body).toEqual({ daysLate: 7, fine: 1_400, lostCharge: 0 });
    expect(await t.db.invoice.findFirstOrThrow()).toMatchObject({ studentId: s.kiran, total: 1_400n, status: 'ISSUED' });
  });

  test('the fine stops at the cap', async () => {
    await overdueBy(90);
    expect((await giveBack()).body.fine).toBe(5_000);
  });

  test('a member of staff is not fined', async () => {
    const code = (await t.db.employee.findUniqueOrThrow({ where: { id: s.meeraId } })).employeeCode;
    ok(await lib.post('/library/loans').send({ accessionNo: 'B002', employeeCode: code }));
    await overdueBy(40);
    expect((await giveBack('B002')).body.fine).toBe(0);
  });

  test('a damaged copy does not go back on the shelf', async () => {
    ok(await giveBack('B001', 'DAMAGED'));
    expect((await issue()).body.error.code).toBe('COPY_NOT_AVAILABLE');
  });

  test('a book that is not out cannot be returned', async () => {
    expect((await giveBack('B002')).body.error.code).toBe('NOT_ON_LOAN');
  });

  test('if the fine cannot be invoiced, the return does not happen either', async () => {
    await overdueBy(7);
    await t.db.enrollment.deleteMany({ where: { studentId: s.kiran } });
    expect((await giveBack()).status).toBe(422);
    expect(await t.db.loan.count({ where: { returnedOn: null } })).toBe(1);
  });
});

describe('who decides what a late book costs', () => {
  const set = (c: Client, over: object = {}) => c.put('/library/fines').send({ finePerDay: 500, fineCap: 10_000, feeHeadId, ...over });

  test('the Accountant does', async () => {
    expect((await set(accountant)).status).toBe(200);
  });

  test('the librarian does not', async () => {
    expect((await set(lib)).status).toBe(403);
  });

  test('nor can the librarian slip an amount in with the lending rules', async () => {
    ok(await lib.put('/library/policies').send({ memberKind: 'STUDENT', maxLoans: 2, loanDays: 14, maxRenewals: 1, finePerDay: 9_999_999, fineCap: 9_999_999 }));
    expect((await t.db.libraryPolicy.findUniqueOrThrow({ where: { memberKind: 'STUDENT' } })).finePerDay).toBe(200n);
  });

  test('an implausible amount is refused even from the Accountant', async () => {
    expect((await set(accountant, { finePerDay: 1_000_000 })).status).toBe(400);
    expect((await set(accountant, { fineCap: 100_000_000 })).status).toBe(400);
  });

  test('every fine that is invoiced is in the audit log', async () => {
    ok(await issue());
    await overdueBy(7);
    ok(await giveBack());
    expect(await t.db.auditEvent.count({ where: { action: 'loan.fine_invoiced' } })).toBe(1);
  });
});

describe('keeping it longer', () => {
  let id: string;
  const renew = () => lib.post(`/library/loans/${id}/renew`);
  beforeEach(async () => {
    id = ok(await issue()).id;
  });

  test('a renewal adds another loan period', async () => {
    expect((await renew()).body).toEqual({ dueOn: day(28) });
  });

  test('only as many times as the policy allows', async () => {
    ok(await renew());
    expect((await renew()).body.error.code).toBe('RENEWAL_LIMIT');
  });

  test('not once it is overdue', async () => {
    await overdueBy(1);
    expect((await renew()).body.error.code).toBe('OVERDUE_BOOKS');
  });
});

describe('seeing what is out', () => {
  beforeEach(async () => {
    ok(await issue());
  });

  test('the desk sees every open loan', async () => {
    expect((await lib.get('/library/loans')).body.items).toEqual([expect.objectContaining({ accessionNo: 'B001', borrower: 'Kiran', overdue: false })]);
  });

  test('a parent sees their own child\'s books and nobody else\'s', async () => {
    const parent = await s.parentOf(s.kiran, 'latha@example.test');
    expect((await parent.get(`/me/children/${s.kiran}/loans`)).body.items).toEqual([expect.objectContaining({ title: 'Malgudi Days', dueOn: day(14) })]);
    expect((await parent.get(`/me/children/${s.divya}/loans`)).status).toBe(404);
  });

  test('a member of staff sees their own', async () => {
    const code = (await t.db.employee.findUniqueOrThrow({ where: { id: s.meeraId } })).employeeCode;
    ok(await lib.post('/library/loans').send({ accessionNo: 'B002', employeeCode: code }));
    expect((await s.meera.get('/me/loans')).body.items).toHaveLength(1);
    expect((await s.arun.get('/me/loans')).body.items).toEqual([]);
  });

  test('somebody with a library book cannot be marked as having left', async () => {
    const code = (await t.db.employee.findUniqueOrThrow({ where: { id: s.meeraId } })).employeeCode;
    ok(await lib.post('/library/loans').send({ accessionNo: 'B002', employeeCode: code }));
    expect((await s.admin.post(`/employees/${s.meeraId}/exit`).send({ exitedOn: today, reason: 'Resigned' })).body.error.code).toBe('EXIT_BLOCKED');
  });
});
