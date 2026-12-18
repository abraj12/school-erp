/** Batch 6: the guard scans a pass's code, and goods that leave or enter the campus have passes too. */
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { buildSchool, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let desk: Client;
let guard: Client;
let guardianId: string;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  await t.createUser('desk@school.test', ['RECEPTIONIST']);
  await t.createUser('guard@school.test', ['SECURITY_STAFF']);
  [desk, guard] = [await signIn(t, 'desk@school.test'), await signIn(t, 'guard@school.test')];
  await s.parentOf(s.kiran, 'latha@example.test');
  guardianId = (await t.db.studentGuardian.findFirstOrThrow({ where: { studentId: s.kiran } })).guardianId;
});

const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const childPass = async () => ok(await desk.post('/gate-passes').send({ kind: 'STUDENT_EARLY_EXIT', studentId: s.kiran, escortId: guardianId, reason: 'Dentist', validFrom: hours(-1), validUntil: hours(3) })) as { id: string };
const goods = (over: object = {}) => desk.post('/material-passes').send({ direction: 'OUT', description: 'Two projectors for repair', carriedBy: 'Service van, Sai Electronics', returnable: true, reason: 'Lamp replacement', validFrom: hours(-1), validUntil: hours(5), ...over });
const decide = (id: string, approve = true) => s.vp.post(`/material-passes/${id}/decision`).send({ approve });
const numberOf = async (table: 'gatePass' | 'materialPass', id: string) => (table === 'gatePass' ? await t.db.gatePass.findUniqueOrThrow({ where: { id } }) : await t.db.materialPass.findUniqueOrThrow({ where: { id } })).passNo;

describe('scanning a pass', () => {
  test('the number in the code finds the pass, with what the guard needs to decide', async () => {
    const { id } = await childPass();
    ok(await s.vp.post(`/gate-passes/${id}/decision`).send({ approve: true }));
    const found = ok(await guard.get('/gate/scan').query({ code: await numberOf('gatePass', id) }));
    expect(found).toMatchObject({ type: 'PERSON', pass: { id, person: 'Kiran', status: 'APPROVED' } });
  });

  test('a code the school did not issue finds nothing', async () => {
    expect((await guard.get('/gate/scan').query({ code: 'GP/2026/99999' })).status).toBe(404);
    expect((await guard.get('/gate/scan').query({ code: 'hello' })).status).toBe(404);
  });

  test('a pass that is not usable now is not shown to the gate: waiting, refused, expired or finished', async () => {
    const waiting = await childPass();
    expect((await guard.get('/gate/scan').query({ code: await numberOf('gatePass', waiting.id) })).status).toBe(404);
    const goodsWaiting = ok(await goods());
    expect((await guard.get('/gate/scan').query({ code: await numberOf('materialPass', goodsWaiting.id) })).status).toBe(404);
    ok(await decide(goodsWaiting.id, false));
    expect((await guard.get('/gate/scan').query({ code: await numberOf('materialPass', goodsWaiting.id) })).status).toBe(404);
    const late = ok(await goods({ validFrom: hours(-5), validUntil: hours(-1) }));
    ok(await decide(late.id));
    expect((await guard.get('/gate/scan').query({ code: await numberOf('materialPass', late.id) })).status).toBe(404);
  });

  test('only the people at the gate can scan', async () => {
    const { id } = await childPass();
    expect((await s.meera.get('/gate/scan').query({ code: await numberOf('gatePass', id) })).status).toBe(403);
  });

  test('whoever asked for a pass can get its code as a picture', async () => {
    const { id } = await childPass();
    const res = await desk.get(`/gate-passes/${id}/qr`).buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('image/png');
    expect((res.body as Buffer).subarray(1, 4).toString()).toBe('PNG');
  });
});

describe('goods leaving or entering the campus', () => {
  test('wait for approval, and the person who asked cannot approve their own', async () => {
    const { id } = ok(await goods());
    expect((await guard.post(`/gate/material-passes/${id}/out`)).body.error.code).toBe('INVALID_TRANSITION');
    expect((await desk.post(`/material-passes/${id}/decision`).send({ approve: true })).status).toBe(403);
    const mine = await s.vp.post('/material-passes').send({ direction: 'OUT', description: 'Chairs', carriedBy: 'Van', returnable: false, reason: 'Donation', validFrom: hours(-1), validUntil: hours(2) });
    expect((await s.vp.post(`/material-passes/${ok(mine).id}/decision`).send({ approve: true })).body.error.code).toBe('SELF_APPROVAL');
  });

  test('once approved the guard lets it out, and back in when it is returnable', async () => {
    const { id } = ok(await goods());
    ok(await decide(id));
    expect(ok(await guard.get('/gate/scan').query({ code: await numberOf('materialPass', id) }))).toMatchObject({ type: 'MATERIAL', pass: { id, description: 'Two projectors for repair', status: 'APPROVED' } });
    ok(await guard.post(`/gate/material-passes/${id}/out`));
    expect((await guard.post(`/gate/material-passes/${id}/out`)).body.error.code).toBe('INVALID_TRANSITION');
    ok(await guard.post(`/gate/material-passes/${id}/in`));
    expect((await desk.get('/material-passes')).body.items[0]).toMatchObject({ id, status: 'RETURNED' });
  });

  test('goods that are not coming back are closed when they leave', async () => {
    const { id } = ok(await goods({ returnable: false }));
    ok(await decide(id));
    ok(await guard.post(`/gate/material-passes/${id}/out`));
    expect((await desk.get('/material-passes')).body.items[0].status).toBe('CLOSED');
    expect((await guard.post(`/gate/material-passes/${id}/in`)).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('goods coming in are received at the gate, with nothing to take back out', async () => {
    const { id } = ok(await goods({ direction: 'IN', description: 'Lab chemicals delivery', returnable: false }));
    ok(await decide(id));
    ok(await guard.post(`/gate/material-passes/${id}/in`));
    expect((await desk.get('/material-passes')).body.items[0].status).toBe('CLOSED');
  });

  test('a pass outside its hours is not honoured', async () => {
    const { id } = ok(await goods({ validFrom: hours(2), validUntil: hours(4) }));
    ok(await decide(id));
    expect((await guard.post(`/gate/material-passes/${id}/out`)).body.error.code).toBe('PASS_NOT_VALID_NOW');
  });

  test('a refused pass stays refused', async () => {
    const { id } = ok(await goods());
    ok(await decide(id, false));
    expect((await guard.post(`/gate/material-passes/${id}/out`)).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('every step is in the audit trail', async () => {
    const { id } = ok(await goods());
    ok(await decide(id));
    ok(await guard.post(`/gate/material-passes/${id}/out`));
    expect(await t.db.auditEvent.count({ where: { entityType: 'material_pass', entityId: id } })).toBe(2);
  });

  test('teachers cannot ask for or see them', async () => {
    expect((await s.meera.get('/material-passes')).status).toBe(403);
  });
});
