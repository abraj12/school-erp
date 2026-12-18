import { createHmac, randomUUID } from 'node:crypto';
import { startApp, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, type School } from '../support/school.js';
import { AI_PROVIDER, type AiProvider } from '../../src/modules/intelligence/ai.js';

let t: Ctx;
let s: School;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
});

describe('biometric and RFID devices', () => {
  let device: { id: string; secret: string };
  let card: string;
  const sign = (secret: string, m: { timestamp: number; eventId: string; cardNo: string; occurredAt: string }) =>
    createHmac('sha256', secret).update(`${m.timestamp}.${m.eventId}.${m.cardNo}.${m.occurredAt}`).digest('hex');
  const punch = (over: { eventId?: string; cardNo?: string; occurredAt?: string; timestamp?: number; secret?: string } = {}) => {
    const m = { timestamp: Math.floor(t.clock.now().getTime() / 1000), eventId: over.eventId ?? randomUUID(), cardNo: over.cardNo ?? card, occurredAt: over.occurredAt ?? t.clock.now().toISOString(), ...(over.timestamp !== undefined ? { timestamp: over.timestamp } : {}) };
    return t.http().post('/api/v1/ingest/device-events').send({ deviceId: device.id, ...m, signature: sign(over.secret ?? device.secret, m) });
  };
  beforeEach(async () => {
    device = ok(await s.admin.post('/attendance-devices').send({ name: 'Staff room reader', kind: 'STAFF_ATTENDANCE' }));
    ok(await s.admin.post('/id-cards/issue').send({ kind: 'STAFF', validUntil: day(200) }));
    const meera = await t.db.employee.findUniqueOrThrow({ where: { id: s.meeraId } });
    card = (await t.db.idCard.findFirstOrThrow({ where: { personId: meera.personId } })).cardNo;
  });

  test('the secret is shown once, when the device is added, and stored encrypted', async () => {
    expect(device.secret).toMatch(/^[\w-]{40,}$/);
    expect(JSON.stringify((await s.admin.get('/attendance-devices')).body)).not.toContain(device.secret);
    expect(Buffer.from((await t.db.attendanceDevice.findFirstOrThrow()).secretEncrypted).toString('latin1')).not.toContain(device.secret);
  });

  test('a signed punch marks the member of staff present', async () => {
    expect((await punch()).body).toEqual({ result: 'RECORDED' });
    expect(await t.db.staffAttendance.findFirstOrThrow({ where: { employeeId: s.meeraId } })).toMatchObject({ status: 'PRESENT', source: 'BIOMETRIC' });
  });

  describe('arrival, departure and lateness', () => {
    const at = (hhmm: string) => `${day(0)}T${hhmm}:00+05:30`;
    const row = async () => (await s.admin.get('/staff-attendance').query({ date: day(0) })).body.items.find((r: { employeeId: string }) => r.employeeId === s.meeraId);

    test('the first punch of the day is the arrival, and is on time before the start and its grace', async () => {
      ok(await punch({ occurredAt: at('08:09') }));
      expect(await row()).toMatchObject({ status: 'PRESENT', late: false, lastOut: null });
      expect((await row()).firstIn).toBe(new Date(at('08:09')).toISOString());
    });

    test('after the grace the day is marked late', async () => {
      ok(await punch({ occurredAt: at('08:11') }));
      expect(await row()).toMatchObject({ late: true });
    });

    test('the hours are the school\'s to set', async () => {
      expect((await s.admin.get('/staff-hours')).body).toEqual({ startsAt: '08:00', graceMinutes: 10 });
      ok(await s.admin.put('/staff-hours').send({ startsAt: '09:00', graceMinutes: 5 }));
      ok(await punch({ occurredAt: at('09:04') }));
      expect(await row()).toMatchObject({ late: false });
      expect((await s.meera.put('/staff-hours').send({ startsAt: '10:00', graceMinutes: 0 })).status).toBe(403);
      expect((await s.admin.put('/staff-hours').send({ startsAt: '25:00', graceMinutes: 5 })).status).toBe(400);
    });

    test('a later punch is the departure, the latest one counts, and a second tap at the door is not a departure', async () => {
      ok(await punch({ occurredAt: at('08:05') }));
      ok(await punch({ occurredAt: at('08:07') }));
      expect(await row()).toMatchObject({ lastOut: null });
      ok(await punch({ occurredAt: at('15:40') }));
      ok(await punch({ occurredAt: at('16:20') }));
      expect((await row()).lastOut).toBe(new Date(at('16:20')).toISOString());
      expect((await row()).firstIn).toBe(new Date(at('08:05')).toISOString());
    });

    test('punches that arrive out of order still give the earliest arrival', async () => {
      ok(await punch({ occurredAt: at('16:00') }));
      ok(await punch({ occurredAt: at('08:30') }));
      expect(await row()).toMatchObject({ late: true });
      expect((await row()).firstIn).toBe(new Date(at('08:30')).toISOString());
      expect((await row()).lastOut).toBe(new Date(at('16:00')).toISOString());
    });

    test('a day HR marked on leave is not touched by punches', async () => {
      await t.db.staffAttendance.create({ data: { employeeId: s.meeraId, date: new Date(day(0)), status: 'ON_LEAVE', source: 'LEAVE' } });
      ok(await punch({ occurredAt: at('08:30') }));
      expect(await row()).toMatchObject({ status: 'ON_LEAVE', firstIn: null, late: false });
    });
  });

  test('a message signed with the wrong secret is refused', async () => {
    expect((await punch({ secret: 'not-the-secret' })).status).toBe(401);
    expect(await t.db.staffAttendance.count()).toBe(0);
  });

  test('a message from long ago is refused, even with a good signature', async () => {
    expect((await punch({ timestamp: Math.floor(t.clock.now().getTime() / 1000) - 3600 })).status).toBe(401);
  });

  test('the same event delivered twice is recorded once', async () => {
    const eventId = randomUUID();
    ok(await punch({ eventId }));
    expect((await punch({ eventId })).body).toEqual({ result: 'DUPLICATE' });
    expect(await t.db.deviceEvent.count()).toBe(1);
  });

  test('a card nobody holds is logged and changes nothing', async () => {
    expect((await punch({ cardNo: 'EID/1999/99999' })).body).toEqual({ result: 'UNKNOWN_CARD' });
    expect(await t.db.staffAttendance.count()).toBe(0);
  });

  test('a card reported lost stops working', async () => {
    await t.db.idCard.updateMany({ where: { cardNo: card }, data: { status: 'LOST' } });
    expect((await punch()).body).toEqual({ result: 'UNKNOWN_CARD' });
  });

  test('a punch never overwrites what HR has recorded', async () => {
    await t.db.staffAttendance.create({ data: { employeeId: s.meeraId, date: new Date(day(0)), status: 'ON_LEAVE', source: 'LEAVE' } });
    ok(await punch());
    expect((await t.db.staffAttendance.findFirstOrThrow()).status).toBe('ON_LEAVE');
  });

  test('a device that has been switched off is refused', async () => {
    ok(await s.admin.post(`/attendance-devices/${device.id}/disable`));
    expect((await punch()).status).toBe(401);
  });

  test('a gate reader records the tap and leaves attendance alone', async () => {
    device = ok(await s.admin.post('/attendance-devices').send({ name: 'Main gate', kind: 'GATE' }));
    expect((await punch()).body).toEqual({ result: 'RECORDED' });
    expect(await t.db.staffAttendance.count()).toBe(0);
    expect((await s.admin.get('/device-events')).body.items[0]).toMatchObject({ device: 'Main gate', person: 'Meera' });
  });

  test('a teacher cannot add a device', async () => {
    expect((await s.meera.post('/attendance-devices').send({ name: 'x', kind: 'GATE' })).status).toBe(403);
  });
});

describe('attendance patterns', () => {
  async function mark(studentId: string, absences: number[]) {
    const enrollmentId = s.enrollment[studentId]!;
    const sectionId = studentId === s.zoya ? s.b : s.a;
    for (let i = 40; i >= 1; i--) {
      const date = new Date(day(-i));
      const r = await t.db.attendanceRegister.upsert({ where: { sectionId_date: { sectionId, date } }, create: { sectionId, date, status: 'SUBMITTED', submittedAt: new Date() }, update: {} });
      await t.db.attendanceRecord.create({ data: { registerId: r.id, enrollmentId, status: absences.includes(i) ? 'ABSENT' : 'PRESENT' } });
    }
  }
  const list = async (c: Client = s.vp) => (await c.get('/insights/attendance-patterns')).body.items as { student: string; patterns: string[] }[];
  const sameWeekday = (() => {
    const out: number[] = [];
    for (let i = 1; i <= 40 && out.length < 4; i++) if (new Date(day(-i)).getUTCDay() === 1) out.push(i);
    return out;
  })();

  test('nothing to say about a child who comes to school', async () => {
    await mark(s.kiran, []);
    expect(await list()).toEqual([]);
  });

  test('several days in a row', async () => {
    await mark(s.kiran, [5, 6, 7, 8, 9]);
    expect((await list())[0]).toMatchObject({ student: 'Kiran', patterns: expect.arrayContaining(['Absent 5 school days in a row.']) });
  });

  test('always the same day of the week', async () => {
    await mark(s.kiran, sameWeekday);
    expect((await list())[0]).toMatchObject({ student: 'Kiran', patterns: ['Absent on 4 Mondays in the last 6 weeks.'] });
  });

  test('a teacher sees only the classes they teach', async () => {
    await mark(s.kiran, [5, 6, 7, 8, 9]);
    await mark(s.zoya, [5, 6, 7, 8, 9]);
    expect((await list(s.meera)).map((x) => x.student)).toEqual(['Kiran']);
  });
});

describe('fee forecast', () => {
  const pay = (monthsAgo: number, amount: number, n: number) => {
    const d = new Date(`${day(0).slice(0, 7)}-15T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() - monthsAgo);
    return t.db.payment.create({ data: { studentId: s.kiran, amount, method: 'CASH', status: 'CAPTURED', receiptNo: `T/${n}`, receivedOn: d } });
  };

  test('says so when there is too little history to forecast from', async () => {
    expect((await s.principal.get('/insights/fee-forecast')).body).toMatchObject({ monthlyEstimate: null });
  });

  test('is the median of the complete months on record', async () => {
    await pay(1, 100_000, 1);
    await pay(2, 300_000, 2);
    await pay(3, 200_000, 3);
    expect((await s.principal.get('/insights/fee-forecast')).body).toMatchObject({ monthlyEstimate: 200_000, basedOnMonths: 3 });
  });

  test('is not for teachers', async () => {
    expect((await s.meera.get('/insights/fee-forecast')).status).toBe(403);
  });
});

describe('AI drafts', () => {
  const ask = () => s.principal.post('/ai/drafts').send({ kind: 'ATTENDANCE_SUMMARY', sectionId: s.a });
  const seen: string[] = [];
  const fake: AiProvider = {
    configured: true,
    complete: async (prompt) => {
      seen.push(prompt);
      return 'Attendance in this class has been steady.';
    },
  };
  let provider: AiProvider;
  let original: AiProvider['complete'];
  beforeEach(() => {
    provider = t.app.get<AiProvider>(AI_PROVIDER);
    original = provider.complete;
    seen.length = 0;
  });
  afterEach(() => {
    Object.assign(provider, { configured: false, complete: original });
  });

  test('are switched off until a provider has been chosen', async () => {
    const res = await ask();
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AI_NOT_CONFIGURED');
  });

  describe('with a provider connected', () => {
    beforeEach(() => {
      Object.assign(provider, fake);
    });

    test('no child\'s name or id is sent to it', async () => {
      ok(await ask());
      expect(seen).toHaveLength(1);
      expect(seen[0]).not.toMatch(/Kiran|Divya/);
      expect(seen[0]).not.toContain(s.kiran);
      expect(seen[0]).not.toContain(s.a);
    });

    test('the answer is a draft until a person approves it', async () => {
      const { id } = ok(await ask());
      expect((await s.principal.get('/ai/drafts')).body.items).toEqual([expect.objectContaining({ id, status: 'PENDING', text: 'Attendance in this class has been steady.' })]);
      expect((await s.principal.post(`/ai/drafts/${id}/decision`).send({ approve: true })).status).toBe(200);
      expect((await s.principal.get('/ai/drafts')).body.items[0].status).toBe('APPROVED');
    });

    test('there is a ceiling on how many can be asked for in a month', async () => {
      await t.db.aiDraft.createMany({ data: Array.from({ length: 200 }, () => ({ kind: 'ATTENDANCE_SUMMARY', text: 'x' })) });
      expect((await ask()).body.error.code).toBe('AI_BUDGET_REACHED');
    });
  });
});
