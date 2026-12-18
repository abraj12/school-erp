/** Batch 6: a complaint that is left past its deadline is escalated, once. */
import { ComplaintEscalation } from '../../src/modules/operations/complaint-escalation.js';
import { startApp, type Ctx, type Client } from '../support/app.js';
import { buildSchool, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let parent: Client;
let escalation: ComplaintEscalation;

beforeAll(async () => {
  t = await startApp();
  escalation = t.app.get(ComplaintEscalation);
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  parent = await s.parentOf(s.kiran, 'kiran.parent@school.test');
});

const raise = async (over: object = {}) =>
  ok(await parent.post('/me/complaints').send({ category: 'FACILITIES', subject: 'Water cooler', description: 'Private details about my child.', confidential: false, ...over })).id as string;
const days = (n: number) => t.clock.advanceMinutes(n * 24 * 60 + 1);
const personOf = async (email: string) => (await t.db.user.findFirstOrThrow({ where: { loginIdentifier: email } })).personId;
const alerts = async (email: string) => t.db.notification.findMany({ where: { recipientPersonId: await personOf(email), eventKey: 'complaint.escalated' } });

test('a complaint past its deadline is escalated once, with a note on the file', async () => {
  const id = await raise();
  days(8);
  expect(await escalation.run()).toBe(1);
  const c = await t.db.complaint.findUniqueOrThrow({ where: { id }, include: { complaintMessageComplaint: true } });
  expect(c.escalatedAt).not.toBeNull();
  expect(c.complaintMessageComplaint).toEqual([expect.objectContaining({ internal: true, fromStaff: true })]);
  expect(await escalation.run()).toBe(0);
});

test('nothing happens before the deadline, and a complaint that is dealt with is left alone', async () => {
  const early = await raise();
  days(3);
  expect(await escalation.run()).toBe(0);
  expect((await t.db.complaint.findUniqueOrThrow({ where: { id: early } })).escalatedAt).toBeNull();
  const dealt = await raise({ subject: 'Noisy corridor' });
  await t.db.complaint.update({ where: { id: dealt }, data: { status: 'RESOLVED' } });
  days(8);
  expect(await escalation.run()).toBe(1);
  expect((await t.db.complaint.findUniqueOrThrow({ where: { id: dealt } })).escalatedAt).toBeNull();
});

test('a safety complaint is escalated after a day', async () => {
  await raise({ category: 'SAFETY', subject: 'Loose wiring' });
  days(2);
  expect(await escalation.run()).toBe(1);
});

test('the Principal and the Vice Principal are told, with no details of the complaint', async () => {
  await raise();
  days(8);
  await escalation.run();
  for (const who of ['principal@school.test', 'vp@school.test']) {
    const [n] = await alerts(who);
    expect(n).toBeDefined();
    expect(JSON.stringify(n!.data)).toContain('GR/');
    expect(JSON.stringify(n!.data)).not.toContain('Private details');
  }
});

test('a confidential complaint goes only to people allowed to read it', async () => {
  await raise({ confidential: true, subject: 'Concern about a member of staff' });
  days(8);
  await escalation.run();
  expect(await alerts('principal@school.test')).toHaveLength(1);
  expect(await alerts('vp@school.test')).toHaveLength(0);
});
