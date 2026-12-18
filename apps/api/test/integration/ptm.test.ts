/** Batch 5: parent-teacher meeting slots. */
import { startApp, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let kiranParent: Client;
let divyaParent: Client;
let zoyaParent: Client;
let eventId: string;
const date = day(5);
const at = (hhmm: string) => `${date}T${hhmm}:00+05:30`;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  kiranParent = await s.parentOf(s.kiran, 'kiran.parent@school.test');
  divyaParent = await s.parentOf(s.divya, 'divya.parent@school.test');
  zoyaParent = await s.parentOf(s.zoya, 'zoya.parent@school.test');
  eventId = ok(await s.vp.post('/ptm-events').send({ academicYearId: s.yearId, name: 'Term 1 meetings', date })).id;
});

const publish = (c: Client, over: object = {}) => c.post(`/me/ptm-events/${eventId}/slots`).send({ startsAt: at('10:00'), minutes: 10, count: 3, ...over });
type Slot = { id: string; startsAt: string; free: boolean; mine: boolean };
type Teacher = { employeeId: string; name: string; slots: Slot[] };
const openFor = async (c: Client, studentId: string): Promise<Teacher[]> => {
  const events = ok(await c.get(`/me/children/${studentId}/ptm`)).items as { id: string; teachers: Teacher[] }[];
  return events.find((e) => e.id === eventId)?.teachers ?? [];
};

describe('setting up a meeting day', () => {
  test('the Vice Principal creates it; a teacher cannot', async () => {
    expect((await s.meera.post('/ptm-events').send({ academicYearId: s.yearId, name: 'Mine', date })).status).toBe(403);
    expect(ok(await s.vp.get('/ptm-events')).items).toEqual([expect.objectContaining({ id: eventId, name: 'Term 1 meetings', date })]);
  });

  test('a teacher publishes back-to-back slots', async () => {
    const res = ok(await publish(s.meera));
    expect(res.created).toBe(3);
    const mine = ok(await s.meera.get(`/me/ptm-events/${eventId}`)).slots as { startsAt: string }[];
    expect(mine.map((x) => new Date(x.startsAt).toISOString())).toEqual([at('10:00'), at('10:10'), at('10:20')].map((x) => new Date(x).toISOString()));
  });

  test('slots that overlap the teacher\'s own are refused', async () => {
    ok(await publish(s.meera));
    const res = await publish(s.meera, { startsAt: at('10:15'), count: 1 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SLOT_CLASH');
  });

  test('slots must fall on the day of the meetings', async () => {
    const res = await publish(s.meera, { startsAt: `${day(6)}T10:00:00+05:30` });
    expect(res.body.error.code).toBe('WRONG_DAY');
  });

  test('someone who is not a teacher cannot publish slots', async () => {
    expect((await publish(s.vp)).status).toBe(403);
  });
});

describe('booking', () => {
  beforeEach(async () => {
    ok(await publish(s.meera));
    ok(await publish(s.arun));
  });
  const book = (c: Client, slotId: string, studentId: string) => c.post(`/me/ptm-slots/${slotId}/book`).send({ studentId });

  test('a parent sees only the teachers of their own child', async () => {
    const teachers = await openFor(kiranParent, s.kiran);
    expect(teachers.map((x) => x.name)).toEqual(['Meera']);
    expect(teachers[0]!.slots).toHaveLength(3);
  });

  test('a parent books a slot, and it shows as taken to others without saying who', async () => {
    const [first] = (await openFor(kiranParent, s.kiran))[0]!.slots;
    ok(await book(kiranParent, first!.id, s.kiran));
    const kiranView = (await openFor(kiranParent, s.kiran))[0]!.slots[0]!;
    expect(kiranView).toMatchObject({ free: false, mine: true });
    const divyaView = (await openFor(divyaParent, s.divya))[0]!.slots[0]!;
    expect(divyaView).toEqual({ id: first!.id, startsAt: first!.startsAt, endsAt: expect.any(String), free: false, mine: false });
  });

  test('a slot cannot be booked twice', async () => {
    const [first] = (await openFor(kiranParent, s.kiran))[0]!.slots;
    ok(await book(kiranParent, first!.id, s.kiran));
    const res = await book(divyaParent, first!.id, s.divya);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SLOT_TAKEN');
  });

  test('two parents booking the same slot at once: one wins', async () => {
    const [first] = (await openFor(kiranParent, s.kiran))[0]!.slots;
    const results = await Promise.all([book(kiranParent, first!.id, s.kiran), book(divyaParent, first!.id, s.divya)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  test('a child gets one slot per teacher; releasing it allows another', async () => {
    const slots = (await openFor(kiranParent, s.kiran))[0]!.slots;
    const first = ok(await book(kiranParent, slots[0]!.id, s.kiran));
    expect((await book(kiranParent, slots[1]!.id, s.kiran)).body.error.code).toBe('ALREADY_BOOKED');
    ok(await kiranParent.post(`/me/ptm-slots/${slots[0]!.id}/release`));
    expect(first.id).toBe(slots[0]!.id);
    ok(await book(kiranParent, slots[1]!.id, s.kiran));
  });

  test('a parent cannot book with a teacher who does not teach their child, or for a child that is not theirs', async () => {
    const arunSlot = (await t.db.ptmSlot.findFirstOrThrow({ where: { employeeId: s.arunId } })).id;
    expect((await book(kiranParent, arunSlot, s.kiran)).status).toBe(404);
    const meeraSlot = (await t.db.ptmSlot.findFirstOrThrow({ where: { employeeId: s.meeraId } })).id;
    expect((await book(zoyaParent, meeraSlot, s.kiran)).status).toBe(404);
  });

  test('a parent cannot release somebody else\'s booking', async () => {
    const [first] = (await openFor(kiranParent, s.kiran))[0]!.slots;
    ok(await book(kiranParent, first!.id, s.kiran));
    expect((await divyaParent.post(`/me/ptm-slots/${first!.id}/release`)).status).toBe(404);
  });

  test('nothing can be booked once the day has passed', async () => {
    const [first] = (await openFor(kiranParent, s.kiran))[0]!.slots;
    await t.db.ptmEvent.update({ where: { id: eventId }, data: { date: new Date(day(-1)) } });
    expect((await book(kiranParent, first!.id, s.kiran)).body.error.code).toBe('EVENT_OVER');
  });
});

describe('cancelling and notes', () => {
  let slotId: string;
  beforeEach(async () => {
    ok(await publish(s.meera));
    slotId = (await openFor(kiranParent, s.kiran))[0]!.slots[0]!.id;
    ok(await kiranParent.post(`/me/ptm-slots/${slotId}/book`).send({ studentId: s.kiran }));
  });

  test('when the teacher cancels a booked slot the parent is told and can book another', async () => {
    ok(await s.meera.post(`/me/ptm-slots/${slotId}/cancel`));
    const note = (ok(await kiranParent.get('/me/notifications')).items as { title: string }[]).find((n) => n.title.includes('cancelled'));
    expect(note).toBeDefined();
    const slots = (await openFor(kiranParent, s.kiran))[0]!.slots;
    expect(slots.map((x) => x.id)).not.toContain(slotId);
    ok(await kiranParent.post(`/me/ptm-slots/${slots[0]!.id}/book`).send({ studentId: s.kiran }));
  });

  test('a booking cannot be given up once the meeting has started, or after notes were written', async () => {
    t.clock.advanceMinutes(60 * 24 * 5 + 11 * 60);
    expect((await kiranParent.post(`/me/ptm-slots/${slotId}/release`)).body.error.code).toBe('MEETING_HELD');
    t.clock.reset();
    ok(await s.meera.put(`/me/ptm-slots/${slotId}/notes`).send({ notes: 'Spoke about homework.' }));
    expect((await kiranParent.post(`/me/ptm-slots/${slotId}/release`)).body.error.code).toBe('MEETING_HELD');
    expect((await t.db.ptmSlot.findUniqueOrThrow({ where: { id: slotId } })).notes).toBe('Spoke about homework.');
  });

  test('another teacher cannot cancel it', async () => {
    expect((await s.arun.post(`/me/ptm-slots/${slotId}/cancel`)).status).toBe(404);
  });

  test('the teacher keeps notes after the meeting, which the parent cannot see', async () => {
    ok(await s.meera.put(`/me/ptm-slots/${slotId}/notes`).send({ notes: 'Agreed a reading plan.' }));
    const mine = ok(await s.meera.get(`/me/ptm-events/${eventId}`)).slots as { id: string; notes: string | null; student: string | null }[];
    expect(mine.find((x) => x.id === slotId)).toMatchObject({ notes: 'Agreed a reading plan.', student: 'Kiran' });
    expect(JSON.stringify(ok(await kiranParent.get(`/me/children/${s.kiran}/ptm`)))).not.toContain('reading plan');
    expect((await s.arun.put(`/me/ptm-slots/${slotId}/notes`).send({ notes: 'x' })).status).toBe(404);
  });

  test('notes cannot be added to a slot nobody booked', async () => {
    const free = (await t.db.ptmSlot.findFirstOrThrow({ where: { id: { not: slotId } } })).id;
    expect((await s.meera.put(`/me/ptm-slots/${free}/notes`).send({ notes: 'x' })).status).toBe(422);
  });
});
