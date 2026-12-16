import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { startApp, signIn, PASSWORD, ORIGIN, type Ctx, type Client } from '../support/app.js';

const KEY_ID = 'rzp_test_stub';
const KEY_SECRET = 'stub-key-secret';
const HOOK_SECRET = 'stub-webhook-secret';

let server: Server;
let orders: { amount: number; currency: string; auth: string }[] = [];
/** What the stub gateway will say when asked about a payment id. */
const gatewayPayments = new Map<string, { status: string; amount: number; order_id: string; currency: string }>();

let t: Ctx;
let admin: Client;
let acct: Client;
let principal: Client;
let parent: Client;
let kiran: string;
let zoya: string;
let invoiceId: string;

function ok<T>(res: { status: number; body: T }): T {
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}
const R = (n: number) => n * 100;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(Date.now());
const hmac = (secret: string, message: string) => createHmac('sha256', secret).update(message).digest('hex');

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const send = (status: number, body: object) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.method === 'POST' && req.url === '/v1/orders') {
        const body = JSON.parse(raw) as { amount: number; currency: string };
        orders.push({ ...body, auth: req.headers.authorization ?? '' });
        return send(200, { id: `order_${orders.length}_${randomUUID()}`, amount: body.amount, currency: body.currency, status: 'created' });
      }
      const m = /^\/v1\/payments\/([\w-]+)$/.exec(req.url ?? '');
      const found = m ? gatewayPayments.get(m[1]!) : undefined;
      if (req.method === 'GET' && m && found) return send(200, { id: m[1], ...found });
      send(404, { error: { description: 'not found' } });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.RAZORPAY_KEY_ID = KEY_ID;
  process.env.RAZORPAY_KEY_SECRET = KEY_SECRET;
  process.env.RAZORPAY_WEBHOOK_SECRET = HOOK_SECRET;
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
  orders = [];
  gatewayPayments.clear();
  await t.db.role.updateMany({ data: { mfaRequired: false } });
  await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
  await t.createUser('acct@school.test', ['ACCOUNTANT']);
  await t.createUser('principal@school.test', ['PRINCIPAL']);
  admin = await signIn(t, 'admin@school.test');
  acct = await signIn(t, 'acct@school.test');
  principal = await signIn(t, 'principal@school.test');
  const yearId = ok(await admin.post('/academic-years').send({ name: '2027-28', startsOn: '2027-04-01', endsOn: '2028-03-31' })).id;
  kiran = ok(await admin.post('/students').send({ firstName: 'Kiran', admittedOn: '2027-04-01' })).id;
  zoya = ok(await admin.post('/students').send({ firstName: 'Zoya', admittedOn: '2027-04-01' })).id;
  const head = ok(await acct.post('/fee-heads').send({ code: 'TUITION', name: 'Tuition', kind: 'TUITION' })).id;
  invoiceId = ok(await acct.post('/invoices').set('Idempotency-Key', randomUUID()).send({ studentId: kiran, academicYearId: yearId, dueDate: '2027-04-10', lines: [{ feeHeadId: head, amount: R(8_000), description: 'April tuition' }] })).id;
  ok(await acct.post('/invoices').set('Idempotency-Key', randomUUID()).send({ studentId: zoya, academicYearId: yearId, dueDate: '2027-04-10', lines: [{ feeHeadId: head, amount: R(5_000), description: 'April tuition' }] }));

  const g = ok(await admin.post(`/students/${kiran}/guardians`).send({ firstName: 'Suresh', email: 'suresh@example.test', relation: 'FATHER', isPrimary: true }));
  t.mail.sent.length = 0;
  ok(await admin.post(`/students/${kiran}/guardians/${g.guardianId}/invite`));
  const token = /#token=([\w-]+)/.exec(t.mail.sent[0]!.text)![1]!;
  await t.http().post('/api/v1/auth/invite/accept').set('Origin', ORIGIN).send({ token, newPassword: PASSWORD });
  parent = await signIn(t, 'suresh@example.test');
});

const order = (body: object = { studentId: kiran }) => parent.post('/me/payments/online-orders').send(body);
/** Creates an order and makes the stub gateway hold a payment against it. */
async function paidAtGateway(over: Partial<{ status: string; amount: number }> = {}) {
  const o = ok(await order()) as { orderId: string; amount: number; paymentId: string };
  const gatewayId = `pay_${randomUUID()}`;
  gatewayPayments.set(gatewayId, { status: 'captured', amount: o.amount, order_id: o.orderId, currency: 'INR', ...over });
  return { ...o, gatewayId };
}
const confirm = (o: { orderId: string; gatewayId: string }, signature = hmac(KEY_SECRET, `${o.orderId}|${o.gatewayId}`)) =>
  parent.post('/me/payments/online-confirmations').send({ orderId: o.orderId, paymentId: o.gatewayId, signature });
function webhook(o: { orderId: string; gatewayId: string; amount: number }, opts: { eventId?: string; secret?: string } = {}) {
  const raw = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: o.gatewayId, order_id: o.orderId, amount: o.amount, currency: 'INR', status: 'captured' } } } });
  return t.http().post('/api/v1/webhooks/razorpay')
    .set('Content-Type', 'application/json')
    .set('X-Razorpay-Signature', hmac(opts.secret ?? HOOK_SECRET, raw))
    .set('X-Razorpay-Event-Id', opts.eventId ?? randomUUID())
    .send(raw);
}
const invoice = () => t.db.invoice.findUniqueOrThrow({ where: { id: invoiceId } });

describe('what a parent sees', () => {
  test('the amount owed for their child, line by line', async () => {
    const res = await parent.get(`/me/fees?student=${kiran}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      outstanding: R(8_000), advance: 0, onlinePayments: true, receipts: [],
      invoices: [{ total: R(8_000), status: 'ISSUED', lines: [{ head: 'Tuition', description: 'April tuition', amount: R(8_000) }] }],
    });
  });

  test('nothing about anybody else\'s child', async () => {
    expect((await parent.get(`/me/fees?student=${zoya}`)).status).toBe(404);
  });

  test('nothing at all once portal access is withdrawn', async () => {
    await t.db.studentGuardian.updateMany({ data: { portalAccess: false } });
    expect((await parent.get(`/me/fees?student=${kiran}`)).status).toBe(404);
  });
});

describe('starting a payment', () => {
  test('creates a gateway order for the amount the server says is owed', async () => {
    const res = await order();
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ amount: R(8_000), keyId: KEY_ID, orderId: expect.stringMatching(/^order_1_/) });
    expect(orders).toEqual([expect.objectContaining({ amount: R(8_000), currency: 'INR', auth: `Basic ${Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString('base64')}` })]);
  });

  test('ignores any amount the browser sends', async () => {
    expect((await order({ studentId: kiran, amount: 1 })).body.amount).toBe(R(8_000));
  });

  test('never reveals the key secret', async () => {
    expect(JSON.stringify((await order()).body)).not.toContain(KEY_SECRET);
  });

  test('not for another family\'s child', async () => {
    expect((await order({ studentId: zoya })).status).toBe(404);
    expect(orders).toEqual([]);
  });

  test('not when nothing is owed', async () => {
    ok(await acct.post('/payments/counter').set('Idempotency-Key', randomUUID()).send({ studentId: kiran, method: 'CASH', amount: R(8_000), receivedOn: today }));
    expect((await order()).body.error.code).toBe('NOTHING_TO_PAY');
  });

  test('an unfinished attempt does not appear as a payment in the office', async () => {
    ok(await order());
    expect((await acct.get('/payments')).body.items).toEqual([]);
  });
});

describe('the browser coming back', () => {
  test('a valid confirmation settles the invoice and posts to gateway clearing', async () => {
    const o = await paidAtGateway();
    const res = await confirm(o);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'CAPTURED' });
    expect((await invoice()).status).toBe('PAID');
    const clearing = await t.db.journalLine.findFirstOrThrow({ where: { ledgerAccount: { code: 'GATEWAY_CLEARING' } } });
    expect(Number(clearing.debit)).toBe(R(8_000));
  });

  test('a forged signature changes nothing', async () => {
    const o = await paidAtGateway();
    const res = await confirm(o, hmac('not-the-secret', `${o.orderId}|${o.gatewayId}`));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_SIGNATURE');
    expect((await invoice()).status).toBe('ISSUED');
  });

  test('a good signature is not enough if the gateway has not captured the money', async () => {
    const o = await paidAtGateway({ status: 'authorized' });
    expect((await confirm(o)).body).toEqual({ status: 'PENDING' });
    expect((await invoice()).status).toBe('ISSUED');
  });

  test('a payment for a different amount is held for a person to look at', async () => {
    const o = await paidAtGateway({ amount: 100 });
    expect((await confirm(o)).body).toEqual({ status: 'PENDING' });
    expect((await invoice()).paid).toBe(0n);
    expect((await t.db.payment.findFirstOrThrow()).issue).toBe('AMOUNT_MISMATCH');
    expect((await t.db.payment.findFirstOrThrow()).receiptNo).toBeNull();
  });

  test('someone else cannot confirm this family\'s order', async () => {
    const o = await paidAtGateway();
    await t.createUser('other@school.test', ['PARENT']);
    const other = await signIn(t, 'other@school.test');
    const res = await other.post('/me/payments/online-confirmations').send({ orderId: o.orderId, paymentId: o.gatewayId, signature: hmac(KEY_SECRET, `${o.orderId}|${o.gatewayId}`) });
    expect(res.status).toBe(404);
  });
});

describe('the webhook', () => {
  test('completes the payment even if the browser never came back', async () => {
    const o = await paidAtGateway();
    expect((await webhook(o)).status).toBe(200);
    expect((await invoice()).status).toBe('PAID');
    expect((await parent.get(`/me/fees?student=${kiran}`)).body.receipts).toEqual([expect.objectContaining({ amount: R(8_000), receiptNo: expect.stringMatching(/000001$/) })]);
  });

  test('delivered three times makes one receipt', async () => {
    const o = await paidAtGateway();
    const eventId = randomUUID();
    for (let i = 0; i < 3; i++) expect((await webhook(o, { eventId })).status).toBe(200);
    expect(await t.db.paymentAllocation.count()).toBe(1);
    expect(await t.db.journalEntry.count({ where: { sourceType: 'payment' } })).toBe(1);
  });

  test('racing the browser confirmation still makes one receipt', async () => {
    const o = await paidAtGateway();
    const res = await Promise.all([webhook(o), confirm(o), webhook(o)]);
    expect(res.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await t.db.paymentAllocation.count()).toBe(1);
    expect(await t.db.payment.count({ where: { status: 'CAPTURED' } })).toBe(1);
  });

  test('with a forged signature is rejected, recorded and does nothing', async () => {
    const o = await paidAtGateway();
    expect((await webhook(o, { secret: 'guess' })).status).toBe(400);
    expect((await invoice()).status).toBe('ISSUED');
    expect(await t.db.webhookEvent.count({ where: { signatureValid: false } })).toBe(1);
  });

  test('for an order we never created is acknowledged and ignored', async () => {
    expect((await webhook({ orderId: 'order_unknown', gatewayId: 'pay_x', amount: 1 })).status).toBe(200);
    expect(await t.db.payment.count()).toBe(0);
  });

  test('if the office took cash in the meantime, the online money becomes an advance', async () => {
    const o = await paidAtGateway();
    ok(await acct.post('/payments/counter').set('Idempotency-Key', randomUUID()).send({ studentId: kiran, method: 'CASH', amount: R(8_000), receivedOn: today }));
    expect((await webhook(o)).status).toBe(200);
    expect((await parent.get(`/me/fees?student=${kiran}`)).body).toMatchObject({ outstanding: 0, advance: R(8_000) });
  });
});

describe('settlement', () => {
  const settle = (ids: string[], amount = R(7_840)) =>
    acct.post('/settlements').send({ providerSettlementId: 'setl_1', amount, fees: R(135), tax: R(25), settledOn: today, utr: 'UTR1', providerPaymentIds: ids });

  test('moves the money from clearing to the bank and books the charges', async () => {
    const o = await paidAtGateway();
    ok(await confirm(o));
    expect((await settle([o.gatewayId])).status).toBe(201);
    const tb = (await principal.get('/reports/trial-balance')).body;
    const row = (code: string) => tb.rows.find((r: { code: string }) => r.code === code);
    expect(row('BANK')).toMatchObject({ debit: R(7_840) });
    expect(row('GATEWAY_CHARGES')).toMatchObject({ debit: R(160) });
    expect(row('GATEWAY_CLEARING')).toBeUndefined();
  });

  test('is refused if the figures do not add up to the payments', async () => {
    const o = await paidAtGateway();
    ok(await confirm(o));
    expect((await settle([o.gatewayId], R(7_000))).body.error.code).toBe('SETTLEMENT_MISMATCH');
  });

  test('is refused if it names a payment we have not captured, and says which', async () => {
    const res = await settle(['pay_nobody']);
    expect(res.body.error.code).toBe('SETTLEMENT_UNMATCHED');
    expect(res.body.error.message).toContain('pay_nobody');
  });

  test('a payment cannot be settled twice', async () => {
    const o = await paidAtGateway();
    ok(await confirm(o));
    ok(await settle([o.gatewayId]));
    const again = await acct.post('/settlements').send({ providerSettlementId: 'setl_2', amount: R(7_840), fees: R(135), tax: R(25), settledOn: today, providerPaymentIds: [o.gatewayId] });
    expect(again.body.error.code).toBe('SETTLEMENT_UNMATCHED');
  });
});
