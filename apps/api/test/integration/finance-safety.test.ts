import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { startApp, signIn, PASSWORD, ORIGIN, type Ctx, type Client } from '../support/app.js';
import { OnlinePayments } from '../../src/modules/finance/online.js';

/** What the stub gateway holds, by order id. */
const atGateway = new Map<string, { id: string; status: string; amount: number; order_id: string; currency: string }[]>();
let gatewayDown = false;
let server: Server;

let t: Ctx;
let admin: Client;
let acct: Client;
let principal: Client;
let vp: Client;
let kiran: string;
let head: string;
let yearId: string;

function ok<T>(res: { status: number; body: T }): T {
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}
const R = (n: number) => n * 100;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(Date.now());

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const send = (status: number, body: object) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (gatewayDown) return send(502, {});
      if (req.method === 'POST' && req.url === '/v1/orders') {
        const id = `order_${randomUUID()}`;
        atGateway.set(id, []);
        return send(200, { id, ...(JSON.parse(raw) as object) });
      }
      const m = /^\/v1\/orders\/([\w-]+)\/payments$/.exec(req.url ?? '');
      if (req.method === 'GET' && m) return send(200, { items: atGateway.get(m[1]!) ?? [] });
      send(404, {});
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.RAZORPAY_KEY_ID = 'rzp_test_stub';
  process.env.RAZORPAY_KEY_SECRET = 'stub-key-secret';
  process.env.RAZORPAY_WEBHOOK_SECRET = 'stub-webhook-secret';
  process.env.RAZORPAY_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t = await startApp();
}, 120_000);
afterAll(async () => {
  for (const k of ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET', 'RAZORPAY_BASE_URL']) delete process.env[k];
  await t?.close();
  await new Promise((r) => server.close(r));
});
beforeEach(async () => {
  await t.reset();
  atGateway.clear();
  gatewayDown = false;
  await t.db.role.updateMany({ data: { mfaRequired: false } });
  await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
  await t.createUser('acct@school.test', ['ACCOUNTANT']);
  await t.createUser('principal@school.test', ['PRINCIPAL']);
  await t.createUser('vp@school.test', ['VICE_PRINCIPAL']);
  admin = await signIn(t, 'admin@school.test');
  acct = await signIn(t, 'acct@school.test');
  principal = await signIn(t, 'principal@school.test');
  vp = await signIn(t, 'vp@school.test');
  yearId = ok(await admin.post('/academic-years').send({ name: '2027-28', startsOn: '2027-04-01', endsOn: '2028-03-31' })).id;
  kiran = ok(await admin.post('/students').send({ firstName: 'Kiran', admittedOn: '2027-04-01' })).id;
  head = ok(await acct.post('/fee-heads').send({ code: 'TUITION', name: 'Tuition', kind: 'TUITION' })).id;
});

const pay = async (amount: number) =>
  ok(await acct.post('/payments/counter').set('Idempotency-Key', randomUUID()).send({ studentId: kiran, method: 'CASH', amount, receivedOn: today }));
const invoice = async (amount: number) =>
  ok(await acct.post('/invoices').set('Idempotency-Key', randomUUID()).send({ studentId: kiran, academicYearId: yearId, dueDate: '2027-04-10', lines: [{ feeHeadId: head, amount, description: 'Tuition' }] })).id as string;
const inbox = async (c: Client) => (await c.get('/me/approvals')).body.items as { id: string }[];
const approve = (c: Client, id: string) => c.post(`/approval-requests/${id}/decisions`).send({ decision: 'APPROVE' });
const statement = async () => (await acct.get(`/students/${kiran}/fee-statement`)).body as { outstanding: number; advance: number };
const balances = async () => {
  const rows = await t.db.$queryRaw<{ code: string; v: bigint }[]>`
    SELECT a.code, sum(l.debit - l.credit)::bigint AS v FROM journal_lines l
    JOIN ledger_accounts a ON a.id = l.ledger_account_id GROUP BY a.code`;
  return Object.fromEntries(rows.filter((r) => r.v !== 0n).map((r) => [r.code, Number(r.v)]));
};

describe('delegation cannot be used to approve your own request', () => {
  let requestId: string;
  beforeEach(async () => {
    // Someone who both handles money and holds the approving role.
    const user = await t.db.user.findUniqueOrThrow({ where: { loginIdentifier: 'acct@school.test' } });
    const role = await t.db.role.findUniqueOrThrow({ where: { key: 'PRINCIPAL' } });
    await t.db.userRole.create({ data: { userId: user.id, roleId: role.id, validFrom: new Date('2020-01-01') } });
    const p = await pay(R(5_000));
    ok(await acct.post('/refunds').send({ paymentId: p.id, amount: R(5_000), reason: 'Family is relocating' }));
    requestId = (await t.db.approvalRequest.findFirstOrThrow()).id;
    const friend = await t.db.user.findUniqueOrThrow({ where: { loginIdentifier: 'vp@school.test' } });
    ok(await acct.post('/approval-delegations').send({ toUserId: friend.id, validFrom: today, validUntil: today }));
  });

  test('the person it was delegated to cannot approve it', async () => {
    expect((await approve(vp, requestId)).status).toBe(403);
  });

  test('and does not see it in their inbox', async () => {
    expect(await inbox(vp)).toEqual([]);
  });

  test('a delegation from a different Principal still works', async () => {
    const friend = await t.db.user.findUniqueOrThrow({ where: { loginIdentifier: 'vp@school.test' } });
    ok(await principal.post('/approval-delegations').send({ toUserId: friend.id, validFrom: today, validUntil: today }));
    expect((await approve(vp, requestId)).status).toBe(200);
  });
});

describe('online payments whose webhook never arrived', () => {
  let online: OnlinePayments;
  let orderId: string;
  let amount: number;

  beforeEach(async () => {
    online = t.app.get(OnlinePayments);
    await invoice(R(8_000));
    const g = ok(await admin.post(`/students/${kiran}/guardians`).send({ firstName: 'Suresh', email: 'suresh@example.test', relation: 'FATHER', isPrimary: true }));
    t.mail.sent.length = 0;
    ok(await admin.post(`/students/${kiran}/guardians/${g.guardianId}/invite`));
    const token = /#token=([\w-]+)/.exec(t.mail.sent[0]!.text)![1]!;
    await t.http().post('/api/v1/auth/invite/accept').set('Origin', ORIGIN).send({ token, newPassword: PASSWORD });
    const parent = await signIn(t, 'suresh@example.test');
    const o = ok(await parent.post('/me/payments/online-orders').send({ studentId: kiran }));
    orderId = o.orderId;
    amount = o.amount;
  });

  const captured = (id = 'pay_1') => atGateway.get(orderId)!.push({ id, status: 'captured', amount, order_id: orderId, currency: 'INR' });
  const age = (minutes: number) => t.db.payment.updateMany({ data: { createdAt: new Date(Date.now() - minutes * 60_000) } });

  test('are found and completed by the reconciliation job', async () => {
    captured();
    await age(20);
    expect(await online.sweep()).toEqual({ captured: 1, expired: 0 });
    expect(await statement()).toMatchObject({ outstanding: 0 });
  });

  test('a checkout from a minute ago is left alone', async () => {
    captured();
    expect(await online.sweep()).toEqual({ captured: 0, expired: 0 });
  });

  test('an abandoned checkout is expired after a day', async () => {
    await age(25 * 60);
    expect(await online.sweep()).toEqual({ captured: 0, expired: 1 });
    expect((await t.db.payment.findFirstOrThrow()).status).toBe('EXPIRED');
  });

  test('nothing is expired while the gateway cannot be asked', async () => {
    await age(25 * 60);
    gatewayDown = true;
    expect(await online.sweep()).toEqual({ captured: 0, expired: 0 });
    expect((await t.db.payment.findFirstOrThrow()).status).toBe('PENDING');
  });

  test('money that cannot be posted is flagged where the office will see it', async () => {
    captured();
    await age(20);
    await t.db.periodLock.create({ data: { throughDate: new Date(today), reason: 'closed for the test' } });
    expect(await online.sweep()).toEqual({ captured: 0, expired: 0 });
    expect((await acct.get('/payments')).body.items).toEqual([expect.objectContaining({ status: 'PENDING', issue: 'PERIOD_LOCKED' })]);
  });

  test('and goes through on a later sweep once the cause is gone, clearing the flag', async () => {
    captured();
    await age(20);
    await t.db.periodLock.create({ data: { throughDate: new Date(today), reason: 'closed for the test' } });
    await online.sweep();
    await t.db.periodLock.deleteMany();
    expect(await online.sweep()).toEqual({ captured: 1, expired: 0 });
    expect((await t.db.payment.findFirstOrThrow()).issue).toBeNull();
  });
});

describe('an online payment cannot be reversed as if it were a typing mistake', () => {
  test('the request is refused and points to a refund', async () => {
    const p = await t.db.payment.create({ data: { studentId: kiran, method: 'ONLINE', amount: R(100), status: 'CAPTURED', receiptNo: 'RCP/test/1', receivedOn: new Date(today) } });
    const res = await acct.post(`/payments/${p.id}/reverse`).send({ reason: 'Parent changed their mind' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('ONLINE_PAYMENT');
  });
});

describe('cancelling an invoice that money has already been applied to', () => {
  const cancel = (id: string, releasePayments: boolean) => acct.post(`/invoices/${id}/cancel`).send({ reason: 'Billed in error', releasePayments });
  const approveFirst = async () => approve(principal, (await inbox(principal))[0]!.id);

  test('an advance that was used comes back to the student', async () => {
    await pay(R(5_000));
    const id = await invoice(R(3_000));
    expect(await statement()).toMatchObject({ outstanding: 0, advance: R(2_000) });
    ok(await cancel(id, true));
    expect((await approveFirst()).status).toBe(200);
    expect(await statement()).toMatchObject({ outstanding: 0, advance: R(5_000) });
    expect(await balances()).toEqual({ CASH: R(5_000), STUDENT_ADVANCES: -R(5_000) });
  });

  test('a payment made against it becomes advance balance', async () => {
    const id = await invoice(R(3_000));
    await pay(R(3_000));
    ok(await cancel(id, true));
    expect((await approveFirst()).status).toBe(200);
    expect(await statement()).toMatchObject({ outstanding: 0, advance: R(3_000) });
    expect(await balances()).toEqual({ CASH: R(3_000), STUDENT_ADVANCES: -R(3_000) });
  });

  test('that payment can still be reversed afterwards, leaving nothing behind', async () => {
    const id = await invoice(R(3_000));
    const p = await pay(R(3_000));
    ok(await cancel(id, true));
    ok(await approveFirst());
    ok(await acct.post(`/payments/${p.id}/reverse`).send({ reason: 'Wrong student altogether' }));
    expect((await approveFirst()).status).toBe(200);
    expect(await statement()).toMatchObject({ outstanding: 0, advance: 0 });
    expect(await balances()).toEqual({});
  });

  test('the Principal is told that money will move', async () => {
    const id = await invoice(R(3_000));
    await pay(R(1_000));
    ok(await cancel(id, true));
    expect((await principal.get('/me/approvals')).body.items[0].summary).toContain('money already applied will be held as advance');
  });

  test('without asking for that, it is still refused', async () => {
    const id = await invoice(R(3_000));
    await pay(R(1_000));
    ok(await cancel(id, false));
    expect((await approveFirst()).body.error.code).toBe('INVOICE_HAS_PAYMENTS');
  });
});
