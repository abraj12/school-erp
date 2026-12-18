/** Batch 8: a first-time set-up guide that knows what has been done. */
import { startApp, signIn, type Ctx } from '../support/app.js';
import { buildSchool, ok } from '../support/school.js';

let t: Ctx;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());

const profile = { name: 'Algions School', legalName: 'Algions AI Labs Private Limited', board: 'CBSE', phone: '02012345678', email: 'office@school.test', address: { line1: '1 Main Road', city: 'Pune', state: 'Maharashtra', postalCode: '411001' } };
const done = (items: { key: string; done: boolean }[]) => Object.fromEntries(items.map((i) => [i.key, i.done]));

describe('the set-up checklist', () => {
  test('starts with nothing done on a new system', async () => {
    await t.reset();
    await t.db.role.updateMany({ data: { mfaRequired: false } });
    await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
    const admin = await signIn(t, 'admin@school.test');
    const items = (await admin.get('/setup/status')).body.items as { key: string; done: boolean }[];
    expect(items.map((i) => i.key)).toEqual(['PROFILE', 'YEAR', 'CLASSES', 'SUBJECTS', 'GRADING', 'STAFF', 'STUDENTS', 'FEES']);
    expect(items.every((i) => !i.done)).toBe(true);
  });

  test('ticks each step as the school does it', async () => {
    const s = await buildSchool(t);
    let by = done((await s.admin.get('/setup/status')).body.items);
    expect(by).toMatchObject({ PROFILE: false, YEAR: true, CLASSES: true, SUBJECTS: true, STAFF: true, STUDENTS: true });
    ok(await s.admin.put('/school-profile').send(profile));
    by = done((await s.admin.get('/setup/status')).body.items);
    expect(by.PROFILE).toBe(true);
  });

  test('is for whoever manages the school', async () => {
    const s = await buildSchool(t);
    expect((await s.meera.get('/setup/status')).status).toBe(403);
  });
});
