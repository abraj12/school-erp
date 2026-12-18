/** Batch 7: a hostel deposit is held, posted to the books, and refunded after check-out with the Principal's approval. */
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, today, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let parent: Client;
let warden: { id: string; client: Client };
let other: { id: string; client: Client };
let hostel: string;
let admission: string;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());

async function employeeWithRole(email: string, firstName: string, role: string) {
  const user = await t.createUser(email, [role]);
  const departmentId = (await t.db.department.findFirstOrThrow()).id;
  const id = ok(await s.admin.post('/employees').send({ userId: user.id, firstName, departmentId, designation: role, category: 'SUPPORT', employment: 'PERMANENT', joinedOn: day(-300) })).id as string;
  return { id, client: await signIn(t, email) };
}

beforeEach(async () => {
  s = await buildSchool(t);
  parent = await s.parentOf(s.kiran, 'latha@example.test');
  warden = await employeeWithRole('warden@school.test', 'Anand', 'HOSTEL_WARDEN');
  other = await employeeWithRole('warden2@school.test', 'Farah', 'HOSTEL_WARDEN');
  hostel = ok(await s.vp.post('/hostels').send({ name: 'Tagore House' })).id;
  const second = ok(await s.vp.post('/hostels').send({ name: 'Gandhi House' })).id;
  ok(await s.vp.post(`/hostels/${hostel}/wardens`).send({ employeeId: warden.id }));
  ok(await s.vp.post(`/hostels/${second}/wardens`).send({ employeeId: other.id }));
  const bed = ok(await warden.client.post(`/hostels/${hostel}/beds`).send({ room: 'B-204', code: '1' })).id;
  admission = ok(await warden.client.post('/hostel-admissions').send({ hostelId: hostel, studentId: s.kiran, academicYearId: s.yearId })).id;
  ok(await s.principal.post(`/hostel-admissions/${admission}/decision`).send({ approve: true }));
  ok(await parent.post(`/me/hostel-admissions/${admission}/consent`));
  ok(await warden.client.post(`/hostel-admissions/${admission}/bed`).send({ bedId: bed, from: today }));
  ok(await warden.client.post(`/hostel-admissions/${admission}/check-in`));
});

const R = (n: number) => n * 100;
const take = (over: object = {}) => warden.client.post(`/hostel-admissions/${admission}/deposit`).send({ amount: R(5000), method: 'CASH', receivedOn: today, ...over });
const refund = (id: string, over: object = {}) => warden.client.post(`/hostel-deposits/${id}/refund`).send({ deduction: 0, ...over });
const books = async (type: string) => {
  const lines = await t.db.journalLine.findMany({ where: { journalEntry: { sourceType: type } }, include: { ledgerAccount: true } });
  return Object.fromEntries(lines.map((l) => [l.ledgerAccount.code, Number(l.debit) - Number(l.credit)]));
};

describe('taking a deposit', () => {
  test('is held for the child, and posted to the books as money owed back', async () => {
    const { id } = ok(await take());
    expect((await warden.client.get(`/hostels/${hostel}/deposits`)).body.items).toEqual([expect.objectContaining({ id, student: 'Kiran', amount: R(5000), status: 'HELD' })]);
    expect(await books('hostel_deposit')).toEqual({ CASH: R(5000), HOSTEL_DEPOSITS: -R(5000) });
  });

  test('once at a time for a child', async () => {
    ok(await take());
    expect((await take()).body.error.code).toBe('DEPOSIT_HELD');
  });

  test('a deposit goes to the bank when paid that way', async () => {
    ok(await take({ method: 'UPI_COUNTER' }));
    expect(await books('hostel_deposit')).toEqual({ BANK: R(5000), HOSTEL_DEPOSITS: -R(5000) });
  });

  test('only the warden of that hostel can take or see it', async () => {
    expect((await other.client.post(`/hostel-admissions/${admission}/deposit`).send({ amount: R(5000), method: 'CASH', receivedOn: today })).status).toBe(404);
    ok(await take());
    expect((await other.client.get(`/hostels/${hostel}/deposits`)).status).toBe(404);
  });

  test('has to be a positive amount', async () => {
    expect((await take({ amount: 0 })).status).toBe(400);
  });
});

describe('giving it back', () => {
  test('waits until the child has left the hostel', async () => {
    const { id } = ok(await take());
    expect((await refund(id)).body.error.code).toBe('STILL_RESIDENT');
  });

  test('goes to the Principal, and the books move only when they agree', async () => {
    const { id } = ok(await take());
    ok(await warden.client.post(`/hostel-admissions/${admission}/check-out`));
    ok(await refund(id, { deduction: R(800), reason: 'Broken window' }));
    expect((await warden.client.get(`/hostels/${hostel}/deposits`)).body.items[0]).toMatchObject({ status: 'REFUND_REQUESTED', deduction: R(800) });
    expect(await books('hostel_deposit_refund')).toEqual({});
    await s.approve('HOSTEL_DEPOSIT_REFUND');
    expect((await warden.client.get(`/hostels/${hostel}/deposits`)).body.items[0]).toMatchObject({ status: 'REFUNDED', refunded: R(4200) });
    expect(await books('hostel_deposit_refund')).toEqual({ HOSTEL_DEPOSITS: R(5000), CASH: -R(4200), HOSTEL_DAMAGE_RECOVERY: -R(800) });
  });

  test('the Principal can refuse, and the deposit stays held', async () => {
    const { id } = ok(await take());
    ok(await warden.client.post(`/hostel-admissions/${admission}/check-out`));
    ok(await refund(id));
    const req = (await s.principal.get('/me/approvals')).body.items[0];
    ok(await s.principal.post(`/approval-requests/${req.id}/decisions`).send({ decision: 'REJECT', comment: 'Check the room first' }));
    expect((await warden.client.get(`/hostels/${hostel}/deposits`)).body.items[0].status).toBe('HELD');
    expect(await books('hostel_deposit_refund')).toEqual({});
  });

  test('a deduction needs a reason and cannot be more than the deposit', async () => {
    const { id } = ok(await take());
    ok(await warden.client.post(`/hostel-admissions/${admission}/check-out`));
    expect((await refund(id, { deduction: R(100) })).status).toBe(400);
    expect((await refund(id, { deduction: R(6000), reason: 'Damage' })).body.error.code).toBe('DEDUCTION_TOO_LARGE');
  });

  test('is asked for once', async () => {
    const { id } = ok(await take());
    ok(await warden.client.post(`/hostel-admissions/${admission}/check-out`));
    ok(await refund(id));
    expect((await refund(id)).status).toBe(409);
  });
});
