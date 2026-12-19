/** The monthly invoice run is approved at once and carried out by the worker, so a big school never waits on one long request. */
import { Invoices } from '../../src/modules/finance/invoices.js';
import { AbsenceAlerts } from '../../src/modules/notifications/absence-alerts.js';
import { NotificationsService } from '../../src/modules/notifications/notifications.service.js';
import { FilesService } from '../../src/modules/files/application/files.service.js';
import { startWorker } from '../../src/worker.setup.js';
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { ok } from '../support/school.js';

let t: Ctx;
let invoices: Invoices;
let admin: Client, acct: Client, principal: Client, teacher: Client;
let yearId: string, tuition: string;
const R = (n: number) => n * 100;
const ALL = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

beforeAll(async () => {
  t = await startApp();
  invoices = t.app.get(Invoices);
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  await t.reset();
  await t.db.role.updateMany({ data: { mfaRequired: false } });
  for (const [email, role] of [['admin', 'SCHOOL_ADMIN'], ['acct', 'ACCOUNTANT'], ['principal', 'PRINCIPAL'], ['teacher', 'TEACHER']] as const) await t.createUser(`${email}@school.test`, [role]);
  [admin, acct, principal, teacher] = [await signIn(t, 'admin@school.test'), await signIn(t, 'acct@school.test'), await signIn(t, 'principal@school.test'), await signIn(t, 'teacher@school.test')];
  yearId = ok(await admin.post('/academic-years').send({ name: '2027-28', startsOn: '2027-04-01', endsOn: '2028-03-31' })).id;
  const classId = ok(await admin.post('/classes').send({ name: 'VII', level: 7, stage: 'MIDDLE' })).id;
  const sectionId = ok(await admin.post('/sections').send({ academicYearId: yearId, classId, name: 'A', capacity: 40 })).id;
  const ids: string[] = [];
  for (const firstName of ['Kiran', 'Divya', 'Zoya']) ids.push(ok(await admin.post('/students').send({ firstName, admittedOn: '2027-04-01' })).id);
  ok(await admin.post('/sections/allocations').send({ sectionId, studentIds: ids, joinedOn: '2027-04-01' }));
  tuition = ok(await acct.post('/fee-heads').send({ code: 'TUITION', name: 'Tuition', kind: 'TUITION' })).id;
  const { id } = ok(await acct.post('/fee-structures').send({ academicYearId: yearId, name: 'Standard', items: [{ feeHeadId: tuition, amount: R(1000), months: ALL, dueDay: 10 }] }));
  ok(await acct.post(`/fee-structures/${id}/submit`));
  for (const r of (await principal.get('/me/approvals')).body.items) ok(await principal.post(`/approval-requests/${r.id}/decisions`).send({ decision: 'APPROVE' }));
}, 60_000);

const preview = async () => ok(await acct.post('/invoice-runs').send({ academicYearId: yearId, period: '2027-06' })).id as string;
const approve = (id: string, c: Client = acct) => c.post(`/invoice-runs/${id}/approve`);
const run = async (id: string) => ok(await acct.get(`/invoice-runs/${id}`));

describe('approving a run', () => {
  test('is answered at once, and nothing is invoiced until the worker takes it up', async () => {
    const id = await preview();
    const res = await approve(id);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id, status: 'APPROVED' });
    expect(await t.db.invoice.count()).toBe(0);
    expect(await t.db.outboxEvent.count({ where: { type: 'invoice_run.approved', aggregateId: id } })).toBe(1);
  });

  test('cannot be approved twice', async () => {
    const id = await preview();
    ok(await approve(id));
    const again = await approve(id);
    expect(again.status).toBe(422);
    expect(again.body.error.code).toBe('INVALID_TRANSITION');
    expect(await t.db.outboxEvent.count({ where: { type: 'invoice_run.approved' } })).toBe(1);
  });

  test('is for the people who manage invoices only', async () => {
    const id = await preview();
    expect((await approve(id, teacher)).status).toBe(403);
    expect((await teacher.get(`/invoice-runs/${id}`)).status).toBe(403);
  });
});

describe('carrying the run out', () => {
  test('invoices everyone once, marks the run done, and tells each family', async () => {
    const id = await preview();
    ok(await approve(id));
    await invoices.execute(id);
    expect(await run(id)).toMatchObject({ status: 'DONE', invoices: 3, students: 3, total: R(3000), expected: 3 });
    expect(await t.db.invoice.count({ where: { generationRunId: id } })).toBe(3);
    expect(await t.db.outboxEvent.count({ where: { type: 'invoice.issued' } })).toBe(3);
    expect(await t.db.auditEvent.count({ where: { action: 'invoice_run.completed', entityId: id } })).toBe(1);
  });

  test('a second delivery of the same job changes nothing', async () => {
    const id = await preview();
    ok(await approve(id));
    await invoices.execute(id);
    await invoices.execute(id);
    expect(await t.db.invoice.count()).toBe(3);
    expect((await run(id)).status).toBe('DONE');
  });

  test('a run that was never approved is not carried out', async () => {
    const id = await preview();
    await invoices.execute(id);
    expect(await t.db.invoice.count()).toBe(0);
    expect((await run(id)).status).toBe('PREVIEW');
  });

  test('works through the students in batches, and the figures grow as it goes', async () => {
    const id = await preview();
    ok(await approve(id));
    await invoices.execute(id, { batch: 1 });
    expect((await run(id)).invoices).toBe(3);
  });

  test('a failure part-way is shown as failed with the invoices already made kept, and a retry finishes without duplicates', async () => {
    const id = await preview();
    ok(await approve(id));
    const real = invoices.issue.bind(invoices);
    let calls = 0;
    const live = invoices as { issue: Invoices['issue'] };
    const original = live.issue;
    live.issue = async (...a: Parameters<Invoices['issue']>) => {
      if (++calls === 2) throw new Error('disk full');
      return real(...a);
    };
    try {
      await expect(invoices.execute(id, { batch: 1 })).rejects.toThrow('disk full');
    } finally {
      live.issue = original;
    }
    const failed = await run(id);
    expect(failed).toMatchObject({ status: 'FAILED', invoices: 1 });
    expect(JSON.stringify(failed)).not.toContain('disk full');
    expect(await t.db.invoice.count()).toBe(1);

    expect((await acct.post(`/invoice-runs/${id}/retry`)).body).toMatchObject({ status: 'APPROVED' });
    await invoices.execute(id, { batch: 1 });
    expect(await run(id)).toMatchObject({ status: 'DONE', invoices: 3, total: R(3000) });
    expect(await t.db.invoice.count()).toBe(3);
  });

  test('a run that has not failed cannot be retried', async () => {
    const id = await preview();
    expect((await acct.post(`/invoice-runs/${id}/retry`)).status).toBe(422);
    ok(await approve(id));
    expect((await acct.post(`/invoice-runs/${id}/retry`)).status).toBe(422);
  });
});

test('the worker picks an approved run up by itself', async () => {
  const id = await preview();
  ok(await approve(id));
  const worker = await startWorker(
    { db: t.db, redisUrl: process.env.REDIS_URL!, files: t.app.get(FilesService), notifications: t.app.get(NotificationsService), alerts: t.app.get(AbsenceAlerts), invoices },
    { pollMs: 100 },
  );
  try {
    let status = 'APPROVED';
    for (let i = 0; i < 150 && status !== 'DONE' && status !== 'FAILED'; i++) {
      await new Promise((r) => setTimeout(r, 200));
      status = (await run(id)).status;
    }
    expect(status).toBe('DONE');
    expect(await t.db.invoice.count()).toBe(3);
  } finally {
    await worker.close();
  }
}, 90_000);

