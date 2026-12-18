import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, today, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let accountant: Client;
let store: Client;
let fixer: Client;
let fixerId: string;
let vendor: string;
let paper: string;
let projector: string;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  await t.createUser('accounts@school.test', ['ACCOUNTANT']);
  await t.createUser('store@school.test', ['STORE_KEEPER']);
  const fixerUser = await t.createUser('fixer@school.test', ['MAINTENANCE_STAFF']);
  [accountant, store, fixer] = [await signIn(t, 'accounts@school.test'), await signIn(t, 'store@school.test'), await signIn(t, 'fixer@school.test')];
  const departmentId = (await t.db.department.findFirstOrThrow()).id;
  fixerId = ok(await s.admin.post('/employees').send({ userId: fixerUser.id, firstName: 'Raju', departmentId, designation: 'Electrician', category: 'SUPPORT', employment: 'PERMANENT', joinedOn: day(-300) })).id;
  vendor = ok(await accountant.post('/vendors').send({ code: 'V001', name: 'Pune School Supplies' })).id;
  paper = ok(await store.post('/inventory-items').send({ sku: 'PAPER-A4', name: 'A4 paper', unit: 'ream', kind: 'CONSUMABLE', reorderLevel: 20 })).id;
  projector = ok(await store.post('/inventory-items').send({ sku: 'PROJ', name: 'Projector', unit: 'unit', kind: 'ASSET' })).id;
});

const order = (lines: object[] = [{ itemId: paper, quantity: 100, unitPrice: 25_000 }], over: object = {}) =>
  accountant.post('/purchase-orders').send({ vendorId: vendor, lines, ...over });
async function approvedOrder(lines?: object[]) {
  const { id } = ok(await order(lines));
  await s.approve('PURCHASE_ORDER');
  const view = (await accountant.get(`/purchase-orders/${id}`)).body;
  return { id: id as string, lines: view.lines as { id: string }[] };
}
let n = 0;
const receive = (po: { id: string; lines: { id: string }[] }, accepted: number, rejected = 0, c = store, key = `k${++n}`) =>
  c.post(`/purchase-orders/${po.id}/receipts`).set('Idempotency-Key', key).send({ receivedOn: today, lines: [{ orderLineId: po.lines[0]!.id, accepted, rejected }] });
const onHand = async () => (await store.get('/inventory-items')).body.items.find((i: { sku: string }) => i.sku === 'PAPER-A4').onHand;

describe('asking for something to be bought', () => {
  const ask = () => s.meera.post('/purchase-requisitions').send({ items: [{ description: 'Geometry kits', quantity: 30 }], justification: 'Class VII practicals' });

  test('a teacher can ask, and it waits for approval', async () => {
    expect((await ask()).status).toBe(201);
    expect((await s.principal.get('/me/approvals')).body.items).toEqual([expect.objectContaining({ process: 'REQUISITION' })]);
  });

  test('an order cannot be raised against it until it is approved', async () => {
    const { id } = ok(await ask());
    expect((await order(undefined, { requisitionId: id })).body.error.code).toBe('REQUISITION_NOT_APPROVED');
    await s.approve('REQUISITION');
    expect((await order(undefined, { requisitionId: id })).status).toBe(201);
  });
});

describe('purchase orders and deliveries', () => {
  test('an order totals its lines', async () => {
    const { id } = ok(await order());
    expect((await accountant.get(`/purchase-orders/${id}`)).body).toMatchObject({ total: 2_500_000, status: 'PENDING_APPROVAL' });
  });

  test('nothing can be received before the Principal approves it', async () => {
    const { id } = ok(await order());
    const lines = (await accountant.get(`/purchase-orders/${id}`)).body.lines;
    expect((await receive({ id, lines }, 10)).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('a blocked vendor gets no new orders', async () => {
    ok(await accountant.post(`/vendors/${vendor}/status`).send({ blocked: true, reason: 'Short deliveries twice' }));
    expect((await order()).body.error.code).toBe('VENDOR_BLOCKED');
  });

  test('a part delivery adds what was accepted and leaves the order open', async () => {
    const po = await approvedOrder();
    expect((await receive(po, 60, 5)).status).toBe(201);
    expect(await onHand()).toBe(60);
    expect((await accountant.get(`/purchase-orders/${po.id}`)).body.status).toBe('PARTIALLY_RECEIVED');
  });

  test('the rest completes it', async () => {
    const po = await approvedOrder();
    ok(await receive(po, 60));
    ok(await receive(po, 40));
    expect((await accountant.get(`/purchase-orders/${po.id}`)).body.status).toBe('RECEIVED');
  });

  test('more than was ordered cannot be accepted', async () => {
    const po = await approvedOrder();
    expect((await receive(po, 101)).body.error.code).toBe('OVER_DELIVERY');
    expect(await onHand()).toBe(0);
  });

  test('the same delivery sent twice is counted once', async () => {
    const po = await approvedOrder();
    ok(await receive(po, 30, 0, store, 'same'));
    ok(await receive(po, 30, 0, store, 'same'));
    expect(await onHand()).toBe(30);
  });

  test('whoever approved the order cannot be the one to receive it', async () => {
    const po = await approvedOrder();
    const me = await t.db.user.findFirstOrThrow({ where: { loginIdentifier: 'store@school.test' } });
    await t.db.purchaseOrder.update({ where: { id: po.id }, data: { approvedBy: me.id } });
    expect((await receive(po, 10)).body.error.code).toBe('SEPARATION_OF_DUTIES');
  });

  test('an order can be closed short, with a reason', async () => {
    const po = await approvedOrder();
    ok(await receive(po, 60));
    expect((await accountant.post(`/purchase-orders/${po.id}/close`).send({ reason: 'Vendor out of stock' })).status).toBe(200);
    expect((await receive(po, 40)).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('a teacher cannot raise an order', async () => {
    expect((await s.meera.post('/purchase-orders').send({ vendorId: vendor, lines: [{ itemId: paper, quantity: 1, unitPrice: 1 }] })).status).toBe(403);
  });
});

describe('vendor bills', () => {
  let po: { id: string; lines: { id: string }[] };
  const bill = (amount: number, billNo = 'PSS/771') => accountant.post(`/purchase-orders/${po.id}/bills`).send({ billNo, amount, billedOn: today, kind: 'SUPPLIES' });
  const pay = (id: string) => accountant.post(`/vendor-bills/${id}/pay`);
  const balances = async () => {
    const out: Record<string, number> = {};
    for (const l of await t.db.journalLine.findMany({ include: { ledgerAccount: true } })) out[l.ledgerAccount.code] = (out[l.ledgerAccount.code] ?? 0) + Number(l.debit) - Number(l.credit);
    return out;
  };
  beforeEach(async () => {
    po = await approvedOrder();
    ok(await receive(po, 60));
  });

  test('a bill for what was delivered matches and is owed in the books', async () => {
    expect((await bill(1_500_000)).body.status).toBe('MATCHED');
    expect(await balances()).toEqual({ SUPPLIES_EXPENSE: 1_500_000, ACCOUNTS_PAYABLE: -1_500_000 });
  });

  test('a bill for more than was delivered is held for the Principal, with nothing in the books', async () => {
    expect((await bill(2_500_000)).body.status).toBe('HELD');
    expect(await balances()).toEqual({});
    expect((await s.principal.get('/me/approvals')).body.items).toEqual([expect.objectContaining({ process: 'VENDOR_BILL_MISMATCH', amount: 2_500_000 })]);
    await s.approve('VENDOR_BILL_MISMATCH');
    expect((await balances()).ACCOUNTS_PAYABLE).toBe(-2_500_000);
  });

  test('two bills cannot both claim the same delivery', async () => {
    ok(await bill(1_500_000));
    expect((await bill(1_500_000, 'PSS/772')).body.status).toBe('HELD');
  });

  test('the same bill number is refused the second time', async () => {
    ok(await bill(1_000_000));
    expect((await bill(100_000)).body.error.code).toBe('BILL_EXISTS');
  });

  test('paying clears what is owed, once', async () => {
    const { id } = ok(await bill(1_500_000));
    expect((await pay(id)).status).toBe(200);
    expect(await balances()).toEqual({ SUPPLIES_EXPENSE: 1_500_000, ACCOUNTS_PAYABLE: 0, BANK: -1_500_000 });
    expect((await pay(id)).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('a held bill cannot be paid', async () => {
    const { id } = ok(await bill(2_500_000));
    expect((await pay(id)).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('payment is blocked after the bank details change, until a second person confirms them', async () => {
    const { id } = ok(await bill(1_500_000));
    ok(await accountant.put(`/vendors/${vendor}/bank`).send({ holder: 'Pune School Supplies', accountNumber: '998877665544', ifsc: 'ICIC0004321' }));
    expect((await pay(id)).body.error.code).toBe('BANK_CHANGE_UNCONFIRMED');
    expect((await s.principal.post(`/vendors/${vendor}/bank/confirm`)).status).toBe(200);
    expect((await pay(id)).status).toBe(200);
  });

  test('the person who changed the bank details cannot confirm them', async () => {
    ok(await accountant.put(`/vendors/${vendor}/bank`).send({ holder: 'X', accountNumber: '998877665544', ifsc: 'ICIC0004321' }));
    const me = await t.db.user.findFirstOrThrow({ where: { loginIdentifier: 'principal@school.test' } });
    await t.db.vendor.update({ where: { id: vendor }, data: { bankChangedBy: me.id } });
    expect((await s.principal.post(`/vendors/${vendor}/bank/confirm`)).body.error.code).toBe('SEPARATION_OF_DUTIES');
  });

  test('vendor account numbers are never returned in full', async () => {
    ok(await accountant.put(`/vendors/${vendor}/bank`).send({ holder: 'X', accountNumber: '998877665544', ifsc: 'ICIC0004321' }));
    const res = await accountant.get('/vendors');
    expect(res.body.items[0]).toMatchObject({ bankLast4: '5544', bankConfirmed: false });
    expect(JSON.stringify(res.body)).not.toContain('998877665544');
  });
});

describe('handing out stock', () => {
  const ask = (quantity: number) => s.meera.post('/item-requests').send({ itemId: paper, quantity, purpose: 'Unit test printing' });
  const issue = (id: string) => store.post(`/item-requests/${id}/issue`);
  beforeEach(async () => {
    ok(await receive(await approvedOrder(), 30));
  });

  test('issuing takes it out of stock', async () => {
    expect((await issue(ok(await ask(12)).id)).status).toBe(200);
    expect(await onHand()).toBe(18);
  });

  test('below the reorder level the item is flagged', async () => {
    ok(await issue(ok(await ask(12)).id));
    expect((await store.get('/inventory-items')).body.items.find((i: { sku: string }) => i.sku === 'PAPER-A4').low).toBe(true);
  });

  test('two requests for the last of it: one succeeds, the other is told how much is left', async () => {
    const [a, b] = [ok(await ask(20)).id, ok(await ask(20)).id];
    const results = await Promise.all([issue(a), issue(b)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
    expect(results.find((r) => r.status === 422)!.body.error.message).toContain('10');
    expect(await onHand()).toBe(10);
  });

  test('a request cannot be issued twice', async () => {
    const { id } = ok(await ask(5));
    ok(await issue(id));
    expect((await issue(id)).body.error.code).toBe('ALREADY_DECIDED');
  });
});

describe('assets', () => {
  let asset: string;
  const assign = (body: object) => store.post(`/assets/${asset}/assign`).send(body);
  beforeEach(async () => {
    ok(await receive(await approvedOrder([{ itemId: projector, quantity: 2, unitPrice: 4_500_000 }]), 2));
    asset = (await store.get('/assets')).body.items[0].id;
  });

  test('each unit received gets its own tag', async () => {
    const tags = (await store.get('/assets')).body.items.map((a: { assetTag: string }) => a.assetTag);
    expect(new Set(tags).size).toBe(2);
  });

  test('an asset has one holder at a time', async () => {
    expect((await assign({ employeeId: s.meeraId })).status).toBe(200);
    expect((await assign({ employeeId: s.arunId })).body.error.code).toBe('INVALID_TRANSITION');
    ok(await store.post(`/assets/${asset}/return`));
    expect((await assign({ employeeId: s.arunId })).status).toBe(200);
  });

  test('somebody still holding school property cannot be marked as having left', async () => {
    ok(await assign({ employeeId: s.meeraId }));
    const res = await s.admin.post(`/employees/${s.meeraId}/exit`).send({ exitedOn: today, reason: 'Resigned' });
    expect(res.body.error.code).toBe('EXIT_BLOCKED');
    expect(res.body.error.message).toContain('Projector');
    ok(await store.post(`/assets/${asset}/return`));
    expect((await s.admin.post(`/employees/${s.meeraId}/exit`).send({ exitedOn: today, reason: 'Resigned' })).status).toBeLessThan(300);
  });

  describe('when it breaks', () => {
    let wo: string;
    const state = async () => (await t.db.asset.findUniqueOrThrow({ where: { id: asset } })).status;
    const work = (to: string, c = fixer) => c.post(`/me/work-orders/${wo}/status`).send({ to, note: 'Replaced the lamp' });
    beforeEach(async () => {
      ok(await assign({ employeeId: s.meeraId }));
      wo = ok(await s.meera.post('/work-orders').send({ description: 'Projector will not switch on', priority: 'HIGH', assetId: asset })).id;
      ok(await s.vp.post(`/work-orders/${wo}/assign`).send({ employeeId: fixerId }));
    });

    test('it shows as in repair, on the list of the person it was given to', async () => {
      expect(await state()).toBe('IN_REPAIR');
      expect((await fixer.get('/me/work-orders')).body.items).toEqual([expect.objectContaining({ id: wo, status: 'ASSIGNED' })]);
    });

    test('somebody it was not given to cannot update it', async () => {
      expect((await work('IN_PROGRESS', s.arun)).status).toBe(404);
    });

    test('it goes back to its holder only once the work is checked', async () => {
      ok(await work('IN_PROGRESS'));
      ok(await work('DONE'));
      expect(await state()).toBe('IN_REPAIR');
      expect((await s.vp.post(`/work-orders/${wo}/verify`)).status).toBe(200);
      expect(await state()).toBe('ASSIGNED');
    });

    test('unfinished work cannot be verified', async () => {
      expect((await s.vp.post(`/work-orders/${wo}/verify`)).body.error.code).toBe('INVALID_TRANSITION');
    });
  });
});

describe('counting the stock', () => {
  const count = (lines: { itemId: string; counted: number }[], c: Client = store, note = 'Year-end count') => c.post('/stock-counts').send({ note, lines });

  test('the shelf is counted, and the books are corrected by the difference', async () => {
    const po = await approvedOrder();
    ok(await receive(po, 100));
    const res = ok(await count([{ itemId: paper, counted: 92 }]));
    expect(res.variances).toEqual([expect.objectContaining({ itemId: paper, before: 100, counted: 92, difference: -8 })]);
    expect(await onHand()).toBe(92);
    expect(await t.db.stockMovement.count({ where: { itemId: paper, reason: 'ADJUSTMENT' } })).toBe(1);
  });

  test('a count that agrees changes nothing', async () => {
    const po = await approvedOrder();
    ok(await receive(po, 100));
    expect(ok(await count([{ itemId: paper, counted: 100 }])).variances).toEqual([]);
    expect(await t.db.stockMovement.count({ where: { reason: 'ADJUSTMENT' } })).toBe(0);
  });

  test('equipment is not counted here, and an item cannot be listed twice', async () => {
    expect((await count([{ itemId: projector, counted: 1 }])).status).toBe(404);
    expect((await count([{ itemId: paper, counted: 1 }, { itemId: paper, counted: 2 }])).status).toBe(400);
  });

  test('a count cannot be negative, and a reason is kept', async () => {
    expect((await count([{ itemId: paper, counted: -1 }])).status).toBe(400);
    const po = await approvedOrder();
    ok(await receive(po, 10));
    ok(await count([{ itemId: paper, counted: 9 }], store, 'Spoiled by damp'));
    expect((await t.db.stockMovement.findFirstOrThrow({ where: { reason: 'ADJUSTMENT' } })).note).toBe('Spoiled by damp');
  });

  test('only the store can count', async () => {
    expect((await count([{ itemId: paper, counted: 1 }], s.meera)).status).toBe(403);
  });
});

describe('disposing of equipment', () => {
  let asset: string;
  const dispose = (c: Client = store, reason = 'Beyond repair') => c.post(`/assets/${asset}/dispose`).send({ reason });
  beforeEach(async () => {
    const po = await approvedOrder([{ itemId: projector, quantity: 1, unitPrice: 4_000_000 }]);
    ok(await store.post(`/purchase-orders/${po.id}/receipts`).set('Idempotency-Key', 'dispose-1').send({ receivedOn: today, lines: [{ orderLineId: po.lines[0]!.id, accepted: 1, rejected: 0 }] }));
    asset = (await store.get('/assets')).body.items[0].id;
  });

  test('is asked for, and happens only once the Principal agrees', async () => {
    ok(await dispose());
    expect((await t.db.asset.findUniqueOrThrow({ where: { id: asset } })).status).toBe('IN_STORE');
    await s.approve('ASSET_DISPOSAL');
    expect((await t.db.asset.findUniqueOrThrow({ where: { id: asset } })).status).toBe('DISPOSED');
  });

  test('a refusal leaves it where it was', async () => {
    ok(await dispose());
    const [req] = (await s.principal.get('/me/approvals')).body.items as { id: string }[];
    ok(await s.principal.post(`/approval-requests/${req!.id}/decisions`).send({ decision: 'REJECT', comment: 'Try repairing it' }));
    expect((await t.db.asset.findUniqueOrThrow({ where: { id: asset } })).status).toBe('IN_STORE');
  });

  test('something that is with somebody must come back first', async () => {
    const code = (await t.db.employee.findUniqueOrThrow({ where: { id: s.meeraId } })).id;
    ok(await store.post(`/assets/${asset}/assign`).send({ employeeId: code }));
    expect((await dispose()).body.error.code).toBe('NOT_DISPOSABLE');
  });

  test('a disposed asset cannot be given out, and cannot be disposed of twice', async () => {
    ok(await dispose());
    await s.approve('ASSET_DISPOSAL');
    expect((await store.post(`/assets/${asset}/assign`).send({ employeeId: s.meeraId })).status).toBe(422);
    expect((await dispose()).body.error.code).toBe('NOT_DISPOSABLE');
  });

  test('a reason is needed, and only the store can ask', async () => {
    expect((await store.post(`/assets/${asset}/dispose`).send({})).status).toBe(400);
    expect((await dispose(s.meera)).status).toBe(403);
  });
});
