import { randomUUID } from 'node:crypto';
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { NotificationsService } from '../../src/modules/notifications/notifications.service.js';
import { Reminders } from '../../src/modules/finance/reminders.js';

let t: Ctx;
let admin: Client;
let acct: Client;
let principal: Client;
let vp: Client;
let teacher: Client;
let notifications: NotificationsService;
let reminders: Reminders;
let yearId: string;
let head: string;
let kiran: string;

function ok<T>(res: { status: number; body: T }): T {
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}
const R = (n: number) => n * 100;
const day = (offset: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(Date.now() + offset * 86_400_000);
const today = day(0);

beforeAll(async () => {
  t = await startApp();
  notifications = t.app.get(NotificationsService);
  reminders = t.app.get(Reminders);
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
  ok(await admin.post(`/students/${kiran}/guardians`).send({ firstName: 'Suresh', phone: '+919876500000', email: 'suresh@example.test', relation: 'FATHER', isPrimary: true }));
  ok(await admin.post(`/students/${kiran}/guardians`).send({ firstName: 'Neighbour', phone: '+919876511111', email: 'neighbour@example.test', relation: 'OTHER' }));
  t.mail.sent.length = 0;
});

const invoice = async (dueDate: string, amount = R(8_000), studentId = kiran) =>
  ok(await acct.post('/invoices').set('Idempotency-Key', randomUUID()).send({ studentId, academicYearId: yearId, dueDate, lines: [{ feeHeadId: head, amount, description: 'Tuition' }] })).id as string;
const pay = async (amount: number, studentId = kiran) =>
  ok(await acct.post('/payments/counter').set('Idempotency-Key', randomUUID()).send({ studentId, method: 'CASH', amount, receivedOn: today }));
async function sendAll() {
  for (const d of await t.db.notificationDelivery.findMany({ where: { status: 'QUEUED' } })) await notifications.send(d.id);
}

describe('messages about money', () => {
  test('an issued invoice tells the guardian what is owed and by when', async () => {
    const id = await invoice(day(20));
    expect(await t.db.outboxEvent.count({ where: { type: 'invoice.issued', aggregateId: id } })).toBe(1);
    await notifications.invoiceIssued(id);
    await sendAll();
    expect(t.mail.sent).toEqual([expect.objectContaining({ channel: 'EMAIL', to: 'suresh@example.test' })]);
    expect(t.mail.sent[0]!.text).toContain('₹8,000');
    expect(t.mail.sent[0]!.text).toContain('Kiran');
  });

  test('a captured payment sends the receipt number by email and SMS', async () => {
    const p = await pay(R(1_500));
    await notifications.paymentCaptured(p.id);
    await sendAll();
    expect(t.mail.sent.map((m) => m.channel).sort()).toEqual(['EMAIL', 'SMS']);
    for (const m of t.mail.sent) expect(m.text).toContain(p.receiptNo);
  });

  test('handling the same event twice sends once', async () => {
    const p = await pay(R(1_500));
    await notifications.paymentCaptured(p.id);
    await notifications.paymentCaptured(p.id);
    await sendAll();
    expect(t.mail.sent).toHaveLength(2);
  });

  test('a guardian marked as the fee payer is told even if they are not the primary contact', async () => {
    await t.db.studentGuardian.updateMany({ data: { isFeePayer: false, isPrimary: false } });
    await t.db.studentGuardian.updateMany({ where: { relation: 'OTHER' }, data: { isFeePayer: true } });
    await notifications.invoiceIssued(await invoice(day(20)));
    await sendAll();
    expect(t.mail.sent.map((m) => m.to)).toEqual(['neighbour@example.test']);
  });
});

describe('fee reminders', () => {
  const run = async () => {
    const n = await reminders.run();
    await sendAll();
    return n;
  };

  test('nothing when the due date is weeks away', async () => {
    await invoice(day(20));
    expect(await run()).toBe(0);
  });

  test('one reminder three days before the due date', async () => {
    await invoice(day(3));
    expect(await run()).toBe(1);
    expect(t.mail.sent.map((m) => m.channel).sort()).toEqual(['EMAIL', 'SMS']);
    expect(t.mail.sent[0]!.text).toContain('due');
  });

  test('running the scheduler again sends nothing new', async () => {
    await invoice(day(3));
    await run();
    t.mail.sent.length = 0;
    expect(await run()).toBe(0);
    expect(t.mail.sent).toEqual([]);
  });

  test('two schedulers at once still send one', async () => {
    await invoice(day(3));
    const [a, b] = await Promise.all([reminders.run(), reminders.run()]);
    expect(a + b).toBe(1);
  });

  test('an invoice a week overdue', async () => {
    await invoice(day(-7));
    expect(await run()).toBe(1);
    expect(t.mail.sent[0]!.text).toContain('overdue');
  });

  test('not yet if it is only a day overdue', async () => {
    await invoice(day(-1));
    expect(await run()).toBe(0);
  });

  test('nothing for an invoice that is paid', async () => {
    await invoice(day(3));
    await pay(R(8_000));
    expect(await run()).toBe(0);
  });

  test('if the parent pays after the reminder is queued but before it is sent, it is not sent', async () => {
    await invoice(day(3));
    await reminders.run();
    await pay(R(8_000));
    t.mail.sent.length = 0;
    await sendAll();
    expect(t.mail.sent).toEqual([]);
    expect(await t.db.notificationDelivery.count({ where: { status: 'SUPPRESSED', error: 'RESOLVED' } })).toBe(2);
  });

  test('a rule that is switched off sends nothing', async () => {
    ok(await acct.put('/reminder-rules/fee_due_soon').send({ enabled: false, offsetDays: 3 }));
    await invoice(day(3));
    expect(await run()).toBe(0);
  });

  test('a dry run says how many would go and sends nothing', async () => {
    await invoice(day(3));
    expect((await acct.get('/reminder-rules/fee_due_soon/dry-run')).body).toEqual({ invoices: 1 });
    expect(await t.db.reminderDispatch.count()).toBe(0);
  });

  test('the rules and their defaults', async () => {
    expect((await acct.get('/reminder-rules')).body.items).toEqual([
      { key: 'fee_due_soon', offsetDays: 3, enabled: true },
      { key: 'fee_overdue', offsetDays: 7, enabled: true },
    ]);
  });

  test('a teacher cannot change them', async () => {
    expect((await teacher.put('/reminder-rules/fee_due_soon').send({ enabled: false, offsetDays: 3 })).status).toBe(403);
  });
});

describe('defaulters', () => {
  beforeEach(async () => {
    await invoice(day(-40), R(8_000));
    await invoice(day(-10), R(2_000));
    await invoice(day(10), R(999));
    ok(await pay(R(3_000)));
  });

  test('lists what each student owes past its due date, with how late the oldest is', async () => {
    expect((await acct.get('/reports/defaulters')).body.items).toEqual([
      expect.objectContaining({ student: 'Kiran', outstanding: R(7_000), oldestDue: day(-40), daysOverdue: 40 }),
    ]);
  });

  test('exports to CSV in rupees', async () => {
    const res = await acct.get('/reports/defaulters.csv');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/attachment/);
    expect(res.text).toContain('Kiran');
    expect(res.text).toContain('7000.00');
  });

  test('a name that is a spreadsheet formula is exported as inert text', async () => {
    await t.db.person.updateMany({ where: { firstName: 'Kiran' }, data: { firstName: '=HYPERLINK("http://evil.test")' } });
    const res = await acct.get('/reports/defaulters.csv');
    expect(res.text).toContain(`"'=HYPERLINK(""http://evil.test"")"`);
  });

  test('every export is in the audit log', async () => {
    await acct.get('/reports/defaulters.csv');
    expect(await t.db.auditEvent.count({ where: { action: 'report.exported' } })).toBe(1);
  });

  test('a teacher cannot see it', async () => {
    expect((await teacher.get('/reports/defaulters')).status).toBe(403);
    expect((await teacher.get('/reports/defaulters.csv')).status).toBe(403);
  });
});

describe('the dashboard', () => {
  beforeEach(async () => {
    await invoice(day(-5), R(8_000));
    ok(await pay(R(3_000)));
    const { id } = ok(await acct.post('/fee-structures').send({ academicYearId: yearId, name: 'S', items: [{ feeHeadId: head, amount: 100, months: [4], dueDay: 1 }] }));
    ok(await acct.post(`/fee-structures/${id}/submit`));
  });

  test('the Principal sees money and what is waiting for them', async () => {
    expect((await principal.get('/dashboards/admin')).body).toMatchObject({
      money: { collectedToday: R(3_000), collectedThisMonth: R(3_000), outstanding: R(5_000) },
      approvals: 1,
    });
  });

  test('the Vice Principal has no financial figures at all', async () => {
    const body = (await vp.get('/dashboards/admin')).body;
    expect(body).not.toHaveProperty('money');
    expect(body).toHaveProperty('attendance');
    expect(body.approvals).toBe(0);
  });

  test('a teacher gets neither money nor school-wide attendance', async () => {
    const body = (await teacher.get('/dashboards/admin')).body;
    expect(Object.keys(body).sort()).toEqual(['approvals', 'asOf']);
  });
});
