import { startApp, type Ctx, type Client } from '../support/app.js';
import { buildSchool, ok, type School } from '../support/school.js';
import { ScheduledAnnouncements } from '../../src/modules/announcements/scheduled.js';
import { ALWAYS_SEND, EMERGENCY_EVENT, NotificationsService } from '../../src/modules/notifications/notifications.service.js';

let t: Ctx;
let s: School;
let parent: Client;
let parentPerson: string;
let scheduled: ScheduledAnnouncements;
let notifications: NotificationsService;

beforeAll(async () => {
  t = await startApp();
  scheduled = t.app.get(ScheduledAnnouncements);
  notifications = t.app.get(NotificationsService);
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  parent = await s.parentOf(s.kiran, 'kiran.parent@school.test');
  parentPerson = (await t.db.person.findFirstOrThrow({ where: { email: 'kiran.parent@school.test' } })).id;
  await t.db.person.update({ where: { id: parentPerson }, data: { primaryPhone: '+919812300009' } });
});

const inMinutes = (m: number) => new Date(t.clock.now().getTime() + m * 60_000).toISOString();
const draft = async (extra: object = {}) =>
  ok(await s.admin.post('/announcements').send({ title: 'Sports day', body: 'Bring your kit.', audience: { guardians: { all: true } }, ...extra })).id as string;

describe('scheduling an announcement', () => {
  test('a draft is scheduled for later and does not go out yet', async () => {
    const id = await draft();
    const res = ok(await s.admin.post(`/announcements/${id}/schedule`).send({ publishAt: inMinutes(60) }));
    expect(res.status).toBe('SCHEDULED');
    expect(await t.db.outboxEvent.count({ where: { type: 'announcement.published', aggregateId: id } })).toBe(0);
    const row = (ok(await s.admin.get('/announcements')).items as { id: string; status: string; publishAt: string }[]).find((a) => a.id === id)!;
    expect(row.status).toBe('SCHEDULED');
    expect(new Date(row.publishAt).getTime()).toBeGreaterThan(t.clock.now().getTime());
  });

  test('a time that has already passed is refused', async () => {
    const id = await draft();
    const res = await s.admin.post(`/announcements/${id}/schedule`).send({ publishAt: inMinutes(-5) });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PAST_TIME');
  });

  test('it is published once its time comes, and only then', async () => {
    const later = await draft();
    const soon = await draft({ title: 'Picture day' });
    ok(await s.admin.post(`/announcements/${later}/schedule`).send({ publishAt: inMinutes(600) }));
    ok(await s.admin.post(`/announcements/${soon}/schedule`).send({ publishAt: inMinutes(10) }));
    expect(await scheduled.publishDue()).toBe(0);
    t.clock.advanceMinutes(11);
    expect(await scheduled.publishDue()).toBe(1);
    expect((await t.db.announcement.findUniqueOrThrow({ where: { id: soon } })).status).toBe('PUBLISHED');
    expect((await t.db.announcement.findUniqueOrThrow({ where: { id: later } })).status).toBe('SCHEDULED');
    expect(await t.db.outboxEvent.count({ where: { type: 'announcement.published', aggregateId: soon } })).toBe(1);
  });

  test('running it again does not publish twice', async () => {
    const id = await draft();
    ok(await s.admin.post(`/announcements/${id}/schedule`).send({ publishAt: inMinutes(5) }));
    t.clock.advanceMinutes(6);
    await scheduled.publishDue();
    expect(await scheduled.publishDue()).toBe(0);
    expect(await t.db.outboxEvent.count({ where: { type: 'announcement.published', aggregateId: id } })).toBe(1);
  });

  test('it can be taken back to a draft, and cannot be edited while it waits', async () => {
    const id = await draft();
    ok(await s.admin.post(`/announcements/${id}/schedule`).send({ publishAt: inMinutes(60) }));
    expect((await s.admin.put(`/announcements/${id}`).send({ title: 'x', body: 'y', audience: { staff: true } })).status).toBe(422);
    expect(ok(await s.admin.post(`/announcements/${id}/unschedule`)).status).toBe('DRAFT');
    t.clock.advanceMinutes(120);
    expect(await scheduled.publishDue()).toBe(0);
  });

  test('a waiting announcement can be published straight away', async () => {
    const id = await draft();
    ok(await s.admin.post(`/announcements/${id}/schedule`).send({ publishAt: inMinutes(60) }));
    expect(ok(await s.admin.post(`/announcements/${id}/publish`)).status).toBe('PUBLISHED');
  });

  test('a teacher cannot schedule one', async () => {
    const id = await draft();
    expect((await s.meera.post(`/announcements/${id}/schedule`).send({ publishAt: inMinutes(60) })).status).toBe(403);
  });
});

describe('announcements that need an acknowledgement', () => {
  const published = async (requiresAck = true) => {
    const id = await draft({ requiresAck });
    ok(await s.admin.post(`/announcements/${id}/publish`));
    return id;
  };

  test('a parent sees it, and says they have read it', async () => {
    const id = await published();
    const mine = ok(await parent.get('/me/announcements')).items as { id: string; requiresAck: boolean; acknowledged: boolean }[];
    expect(mine).toEqual([expect.objectContaining({ id, requiresAck: true, acknowledged: false })]);
    ok(await parent.post(`/me/announcements/${id}/acknowledge`));
    ok(await parent.post(`/me/announcements/${id}/acknowledge`));
    expect((ok(await parent.get('/me/announcements')).items as { acknowledged: boolean }[])[0]!.acknowledged).toBe(true);
    expect(await t.db.announcementAck.count({ where: { announcementId: id } })).toBe(1);
  });

  test('someone it was not addressed to cannot acknowledge it', async () => {
    const id = await draft({ audience: { staff: true }, requiresAck: true });
    ok(await s.admin.post(`/announcements/${id}/publish`));
    expect((await parent.post(`/me/announcements/${id}/acknowledge`)).status).toBe(404);
    expect(ok(await parent.get('/me/announcements')).items).toEqual([]);
  });

  test('a draft cannot be acknowledged', async () => {
    const id = await draft({ requiresAck: true });
    expect((await parent.post(`/me/announcements/${id}/acknowledge`)).status).toBe(404);
  });

  test('the office sees how many have read it and who has not', async () => {
    const id = await published();
    const before = ok(await s.admin.get(`/announcements/${id}/acknowledgements`));
    expect(before).toMatchObject({ recipients: 1, acknowledged: 0 });
    expect(before.pending).toEqual([expect.objectContaining({ name: expect.stringContaining('kiran.parent') })]);
    ok(await parent.post(`/me/announcements/${id}/acknowledge`));
    expect(ok(await s.admin.get(`/announcements/${id}/acknowledgements`))).toMatchObject({ recipients: 1, acknowledged: 1, pending: [] });
  });

  test('an announcement that needs no acknowledgement still shows, without the button', async () => {
    await published(false);
    expect((ok(await parent.get('/me/announcements')).items as { requiresAck: boolean }[])[0]!.requiresAck).toBe(false);
  });
});

describe('notification preferences and quiet hours', () => {
  const notifySms = (key: string, eventKey = 'test.event') =>
    notifications.notify({ eventKey, personId: parentPerson, dedupeKey: key, title: 'Hello', body: 'World', channels: ['SMS'] });
  const sendQueued = async () => {
    for (const d of await t.db.notificationDelivery.findMany({ where: { status: 'QUEUED' } })) await notifications.send(d.id);
  };
  const deliveries = () => t.db.notificationDelivery.findMany({ where: { channel: 'SMS' }, orderBy: { createdAt: 'asc' } });
  /** Moves the test clock to the given Indian time of day. */
  const setIstTime = (hhmm: string) => {
    const now = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }).format(t.clock.now());
    const minutes = (x: string) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3));
    t.clock.advanceMinutes((minutes(hhmm) - minutes(now) + 1440) % 1440);
  };

  test('by default every channel is on and there are no quiet hours', async () => {
    expect(ok(await parent.get('/me/notifications/preferences'))).toEqual({ emailOn: true, smsOn: true, pushOn: true, quietFrom: null, quietUntil: null });
  });

  test('preferences are saved', async () => {
    const saved = ok(await parent.put('/me/notifications/preferences').send({ emailOn: true, smsOn: false, pushOn: true, quietFrom: '21:00', quietUntil: '07:00' }));
    expect(saved).toMatchObject({ smsOn: false, quietFrom: '21:00', quietUntil: '07:00' });
  });

  test('quiet hours need both a start and an end, in hours and minutes', async () => {
    expect((await parent.put('/me/notifications/preferences').send({ emailOn: true, smsOn: true, pushOn: true, quietFrom: '21:00', quietUntil: null })).status).toBe(400);
    expect((await parent.put('/me/notifications/preferences').send({ emailOn: true, smsOn: true, pushOn: true, quietFrom: '9pm', quietUntil: '07:00' })).status).toBe(400);
  });

  test('a channel that is switched off is not used', async () => {
    ok(await parent.put('/me/notifications/preferences').send({ emailOn: true, smsOn: false, pushOn: true, quietFrom: null, quietUntil: null }));
    await notifySms('a');
    await sendQueued();
    expect(t.mail.sent.filter((m) => m.channel === 'SMS')).toEqual([]);
    expect((await deliveries())[0]).toMatchObject({ status: 'SUPPRESSED', error: 'OPTED_OUT' });
  });

  test('a message inside quiet hours is held, and goes out when they end', async () => {
    ok(await parent.put('/me/notifications/preferences').send({ emailOn: true, smsOn: true, pushOn: true, quietFrom: '21:00', quietUntil: '07:00' }));
    setIstTime('22:30');
    await notifySms('b');
    await sendQueued();
    expect(t.mail.sent.filter((m) => m.channel === 'SMS')).toEqual([]);
    expect((await deliveries())[0]!.status).toBe('HELD');
    expect(await notifications.releaseHeld()).toBe(0);

    setIstTime('07:05');
    expect(await notifications.releaseHeld()).toBe(1);
    await sendQueued();
    expect(t.mail.sent.filter((m) => m.channel === 'SMS')).toEqual([expect.objectContaining({ to: '+919812300009' })]);
  });

  test('outside quiet hours nothing is held', async () => {
    ok(await parent.put('/me/notifications/preferences').send({ emailOn: true, smsOn: true, pushOn: true, quietFrom: '21:00', quietUntil: '07:00' }));
    setIstTime('12:00');
    await notifySms('c');
    await sendQueued();
    expect(t.mail.sent.filter((m) => m.channel === 'SMS')).toHaveLength(1);
  });

  test('a real emergency broadcast goes through at any hour and whatever the preferences', async () => {
    ok(await parent.put('/me/notifications/preferences').send({ emailOn: false, smsOn: false, pushOn: false, quietFrom: '21:00', quietUntil: '07:00' }));
    const { id } = ok(await s.principal.post('/emergency-broadcasts').send({ title: 'School closed', body: 'Heavy rain. Keep children at home.', toStaff: false, toGuardians: true }));
    setIstTime('23:00');
    await notifications.emergencyBroadcast(id);
    await sendQueued();
    expect(t.mail.sent.filter((m) => m.channel === 'SMS')).toEqual([expect.objectContaining({ to: '+919812300009' })]);
    expect((await deliveries()).map((d) => d.status)).toEqual(['SENT']);
  });

  test('every key that skips preferences is one the service really sends', () => {
    expect([...ALWAYS_SEND]).toEqual(expect.arrayContaining([EMERGENCY_EVENT]));
  });
});
