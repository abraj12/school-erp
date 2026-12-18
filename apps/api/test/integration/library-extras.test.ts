/** Batch 6: reserving a book, charging for a lost one, and waiving a fine. */
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let lib: Client;
let accountant: Client;
let kiranNo: string;
let divyaNo: string;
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
  kiranNo = (await t.db.student.findUniqueOrThrow({ where: { id: s.kiran } })).admissionNo;
  divyaNo = (await t.db.student.findUniqueOrThrow({ where: { id: s.divya } })).admissionNo;
  const account = await t.db.ledgerAccount.create({ data: { code: 'LIBRARY_FINES', name: 'Library fines', type: 'INCOME' } });
  feeHeadId = (await t.db.feeHead.create({ data: { code: 'LIB_FINE', name: 'Library fine', kind: 'OTHER', ledgerAccountId: account.id } })).id;
  ok(await lib.put('/library/policies').send({ memberKind: 'STUDENT', maxLoans: 3, loanDays: 14, maxRenewals: 1 }));
  ok(await lib.put('/library/policies').send({ memberKind: 'EMPLOYEE', maxLoans: 5, loanDays: 30, maxRenewals: 2 }));
  ok(await accountant.put('/library/fines').send({ finePerDay: 200, fineCap: 5_000, feeHeadId }));
  titleId = ok(await lib.post('/library/titles').send({ title: 'Malgudi Days', authors: 'R. K. Narayan', category: 'Fiction' })).id;
  for (const accessionNo of ['B001', 'B002']) ok(await lib.post(`/library/titles/${titleId}/copies`).send({ accessionNo }));
});

const issue = (accessionNo: string, admissionNo = kiranNo, over: object = {}) => lib.post('/library/loans').send({ accessionNo, admissionNo, ...over });
const giveBack = (accessionNo: string, condition = 'OK') => lib.post('/library/returns').send({ accessionNo, condition });
const reserve = (admissionNo = divyaNo) => lib.post('/library/reservations').send({ titleId, admissionNo });
const overdueBy = (days: number) => t.db.loan.updateMany({ data: { issuedOn: new Date(day(-days - 14)), dueOn: new Date(day(-days)) } });
/** Both copies out with Kiran, so the title has nothing on the shelf. */
async function allOut() {
  ok(await issue('B001'));
  ok(await issue('B002'));
}

describe('reserving a book', () => {
  test('a copy on the shelf cannot be reserved: just take it', async () => {
    expect((await reserve()).body.error.code).toBe('COPY_AVAILABLE');
  });

  test('when every copy is out, a member can join the queue, once', async () => {
    await allOut();
    ok(await reserve());
    expect((await reserve()).status).toBe(409);
    expect((await lib.get('/library/reservations')).body.items).toEqual([expect.objectContaining({ title: 'Malgudi Days', member: 'Divya', ready: false })]);
  });

  test('a returned copy is held for the first in the queue, who is told', async () => {
    const parent = await s.parentOf(s.divya, 'divya.parent@school.test');
    await allOut();
    ok(await reserve());
    ok(await giveBack('B001'));
    expect((await lib.get('/library/reservations')).body.items[0].ready).toBe(true);
    const note = ((await parent.get('/me/notifications')).body.items as { title: string }[]).find((n) => n.title.includes('ready'));
    expect(note).toBeDefined();
  });

  test('while it is held, somebody else cannot take it, but the person it is held for can', async () => {
    await allOut();
    ok(await reserve());
    ok(await giveBack('B001'));
    const other = (await t.db.student.findUniqueOrThrow({ where: { id: s.zoya } })).admissionNo;
    expect((await issue('B001', other)).body.error.code).toBe('RESERVED');
    ok(await issue('B001', divyaNo));
    expect((await lib.get('/library/reservations')).body.items).toEqual([]);
  });

  test('a reason lets the librarian lend it to somebody else anyway', async () => {
    await allOut();
    ok(await reserve());
    ok(await giveBack('B001'));
    const other = (await t.db.student.findUniqueOrThrow({ where: { id: s.zoya } })).admissionNo;
    ok(await issue('B001', other, { overrideReason: 'Needed for an exam today' }));
  });

  test('a hold that is not collected within three days passes to the next, or lapses', async () => {
    await allOut();
    ok(await reserve());
    ok(await giveBack('B001'));
    await t.db.bookReservation.updateMany({ data: { readyAt: new Date(Date.now() - 4 * 86_400_000) } });
    const other = (await t.db.student.findUniqueOrThrow({ where: { id: s.zoya } })).admissionNo;
    ok(await issue('B001', other));
    expect(await t.db.bookReservation.count({ where: { status: 'EXPIRED' } })).toBe(1);
  });

  test('a reservation can be cancelled', async () => {
    await allOut();
    const { id } = ok(await reserve());
    ok(await lib.post(`/library/reservations/${id}/cancel`));
    expect((await lib.get('/library/reservations')).body.items).toEqual([]);
  });

  test('a teacher cannot reserve for anyone', async () => {
    await allOut();
    expect((await s.meera.post('/library/reservations').send({ titleId, admissionNo: divyaNo })).status).toBe(403);
  });
});

describe('a book that is lost', () => {
  test('the student is charged the replacement cost on top of any late fine', async () => {
    ok(await accountant.patch(`/library/titles/${titleId}`).send({ replacementCost: 25_000 }));
    ok(await issue('B001'));
    await overdueBy(5);
    const res = await giveBack('B001', 'LOST');
    expect(res.body).toEqual({ daysLate: 5, fine: 1_000, lostCharge: 25_000 });
    expect(Number((await t.db.invoice.findFirstOrThrow({ where: { studentId: s.kiran } })).total)).toBe(26_000);
    expect((await t.db.bookCopy.findUniqueOrThrow({ where: { accessionNo: 'B001' } })).status).toBe('LOST');
  });

  test('with no replacement cost on file there is nothing to charge', async () => {
    ok(await issue('B001'));
    expect((await giveBack('B001', 'LOST')).body.lostCharge).toBe(0);
    expect(await t.db.invoice.count()).toBe(0);
  });

  test('a member of staff is not charged', async () => {
    ok(await accountant.patch(`/library/titles/${titleId}`).send({ replacementCost: 25_000 }));
    const code = (await t.db.employee.findUniqueOrThrow({ where: { id: s.meeraId } })).employeeCode;
    ok(await lib.post('/library/loans').send({ accessionNo: 'B001', employeeCode: code }));
    expect((await giveBack('B001', 'LOST')).body.lostCharge).toBe(0);
  });

  test('finance sets the replacement cost: neither the librarian nor a teacher can', async () => {
    expect((await lib.patch(`/library/titles/${titleId}`).send({ replacementCost: 100 })).status).toBe(403);
    expect((await s.meera.patch(`/library/titles/${titleId}`).send({ replacementCost: 100 })).status).toBe(403);
    expect((await lib.get('/library/titles')).body.items[0]).toMatchObject({ replacementCost: null });
  });
});

describe('waiving a fine', () => {
  async function fined() {
    ok(await issue('B001'));
    await overdueBy(7);
    ok(await giveBack('B001'));
    return (await t.db.loan.findFirstOrThrow()).id;
  }

  test('goes to the Principal like any cancelled invoice, and clears the fine once approved', async () => {
    const id = await fined();
    ok(await lib.post(`/library/loans/${id}/waive-fine`).send({ reason: 'The book was returned to the wrong desk' }));
    expect((await t.db.invoice.findFirstOrThrow()).status).toBe('ISSUED');
    await s.approve('INVOICE_CANCEL');
    expect((await t.db.invoice.findFirstOrThrow()).status).toBe('CANCELLED');
  });

  test('a loan with no fine has nothing to waive', async () => {
    ok(await issue('B001'));
    ok(await giveBack('B001'));
    const id = (await t.db.loan.findFirstOrThrow()).id;
    expect((await lib.post(`/library/loans/${id}/waive-fine`).send({ reason: 'Just in case' })).body.error.code).toBe('NO_FINE');
  });

  test('a reason is needed, and a teacher cannot ask', async () => {
    const id = await fined();
    expect((await lib.post(`/library/loans/${id}/waive-fine`).send({})).status).toBe(400);
    expect((await s.meera.post(`/library/loans/${id}/waive-fine`).send({ reason: 'Please' })).status).toBe(403);
  });
});
