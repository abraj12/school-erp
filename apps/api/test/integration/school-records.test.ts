import { randomUUID } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { startApp, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, today, type School } from '../support/school.js';
import { NotificationsService } from '../../src/modules/notifications/notifications.service.js';

let t: Ctx;
let s: School;
let parent: Client;
let class5: string;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  class5 = ok(await s.admin.post('/classes').send({ name: 'V', level: 5, stage: 'PRIMARY' })).id;
  parent = await s.parentOf(s.kiran, 'latha@example.test');
});

describe('school events', () => {
  const event = (audience: object, title = 'Science fair') => ({
    academicYearId: s.yearId, title, startsAt: `${day(10)}T10:00:00+05:30`, endsAt: `${day(10)}T13:00:00+05:30`, audience,
  });
  const create = async (audience: object, title?: string) => ok(await s.vp.post('/events').send(event(audience, title))).id as string;
  const publish = (id: string) => s.vp.post(`/events/${id}/publish`);
  const published = async (audience: object, title?: string) => {
    const id = await create(audience, title);
    ok(await publish(id));
    return id;
  };
  const calendar = async (c: Client = parent) => (await c.get(`/me/calendar?from=${today}&to=${day(60)}`)).body.items as { kind: string; title: string }[];

  test('a draft is on nobody\'s calendar', async () => {
    await create({ guardians: { all: true } });
    expect(await calendar()).toEqual([]);
  });

  test('a published event for all parents is on theirs', async () => {
    await published({ guardians: { all: true } });
    expect(await calendar()).toEqual([expect.objectContaining({ kind: 'EVENT', title: 'Science fair' })]);
  });

  test('an event for another class is not', async () => {
    await published({ guardians: { classIds: [class5] } });
    expect(await calendar()).toEqual([]);
  });

  test('a staff-only event never reaches a parent, and does reach a teacher', async () => {
    await published({ staff: true }, 'Staff training');
    expect(await calendar()).toEqual([]);
    expect(await calendar(s.meera)).toEqual([expect.objectContaining({ title: 'Staff training' })]);
  });

  test('holidays are on the same calendar without being entered twice', async () => {
    ok(await s.admin.post('/holidays').send({ academicYearId: s.yearId, kind: 'HOLIDAY', title: 'Founders day', from: day(20), to: day(20) }));
    expect(await calendar()).toEqual([expect.objectContaining({ kind: 'HOLIDAY', title: 'Founders day' })]);
  });

  test('so are the exams of their child\'s class, once the date sheet is scheduled', async () => {
    const termId = ok(await s.admin.post(`/academic-years/${s.yearId}/terms`).send({ name: 'Term 1', startsOn: day(-100), endsOn: day(100) })).id;
    const cs = ok(await s.vp.post('/class-subjects').send({ academicYearId: s.yearId, classId: s.classId, subjectId: s.math })).id;
    const examId = ok(await s.coordinator.post('/exams').send({ academicYearId: s.yearId, termId, name: 'Midterm', kind: 'MIDTERM', weightPct: 100 })).id;
    ok(await s.coordinator.post(`/exams/${examId}/papers`).send({ classSubjectId: cs, date: day(15), startsAt: '09:00', durationMin: 120, maxMarks: 80, passMarks: 27 }));
    expect(await calendar()).toEqual([]);
    ok(await s.coordinator.post(`/exams/${examId}/transitions`).send({ to: 'SCHEDULED' }));
    expect(await calendar()).toEqual([expect.objectContaining({ kind: 'EXAM', title: 'Midterm: Mathematics, VII' })]);
  });

  test('publishing tells the audience', async () => {
    const id = await published({ guardians: { all: true } });
    await t.app.get(NotificationsService).eventChanged(id);
    expect((await parent.get('/me/notifications')).body.items[0]).toMatchObject({ title: 'School event: Science fair' });
  });

  test('cancelling removes it and tells them', async () => {
    const id = await published({ guardians: { all: true } });
    expect((await s.vp.post(`/events/${id}/cancel`)).status).toBe(200);
    expect(await calendar()).toEqual([]);
    await t.app.get(NotificationsService).eventChanged(id);
    expect((await parent.get('/me/notifications')).body.items[0]).toMatchObject({ title: 'Cancelled: Science fair' });
  });

  test('an event cannot end before it starts', async () => {
    const res = await s.vp.post('/events').send({ ...event({ staff: true }), endsAt: `${day(10)}T09:00:00+05:30` });
    expect(res.status).toBe(400);
  });

  test('a teacher cannot publish events', async () => {
    const id = await create({ staff: true });
    expect((await s.meera.post(`/events/${id}/publish`)).status).toBe(403);
  });

  describe('subscribing from a phone calendar', () => {
    const feedPath = async () => {
      const { path } = ok(await parent.post('/me/calendar-feed'));
      return path as string;
    };

    test('the private link serves the parent\'s own calendar', async () => {
      await published({ guardians: { all: true } }, 'Annual day, with music');
      await published({ staff: true }, 'Staff training');
      const res = await t.http().get(await feedPath());
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/calendar/);
      expect(res.text).toContain('BEGIN:VCALENDAR');
      expect(res.text).toContain('SUMMARY:Annual day\\, with music');
      expect(res.text).not.toContain('Staff training');
    });

    test('a new link switches the old one off', async () => {
      const first = await feedPath();
      await feedPath();
      expect((await t.http().get(first)).status).toBe(404);
    });

    test('and it can be switched off altogether', async () => {
      const path = await feedPath();
      expect((await parent.delete('/me/calendar-feed')).status).toBe(204);
      expect((await t.http().get(path)).status).toBe(404);
    });
  });
});

describe('certificates', () => {
  const prepare = (kind = 'BONAFIDE', c: Client = s.vp, studentId = s.kiran) => c.post('/certificates').send({ kind, studentId, purpose: 'Passport application' });
  async function issued(kind = 'BONAFIDE') {
    const { id } = ok(await prepare(kind));
    await s.approve('CERTIFICATE');
    ok(await s.vp.post(`/certificates/${id}/issue`));
    return id as string;
  }
  async function pdf(c: Client, path: string) {
    const res = await c.get(path).buffer(true).parse((r, done) => {
      const chunks: Buffer[] = [];
      r.on('data', (d: Buffer) => chunks.push(d));
      r.on('end', () => done(null, Buffer.concat(chunks)));
    });
    if (res.status !== 200) return { status: res.status, text: '' };
    const raw = (res.body as Buffer).toString('latin1');
    let out = '';
    for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
      let body: string;
      try {
        body = inflateSync(Buffer.from(m[1]!, 'latin1')).toString('latin1');
      } catch {
        continue;
      }
      for (const op of body.matchAll(/\[([^\]]*)\]\s*TJ/g)) {
        for (const hex of op[1]!.matchAll(/<([0-9a-fA-F]+)>/g)) out += Buffer.from(hex[1]!, 'hex').toString('latin1');
        out += '\n';
      }
    }
    return { status: 200, text: out };
  }

  test('it waits for the Principal', async () => {
    expect((await prepare()).status).toBe(201);
    expect((await s.principal.get('/me/approvals')).body.items).toEqual([expect.objectContaining({ process: 'CERTIFICATE', summary: 'Bonafide certificate for Kiran: Passport application' })]);
  });

  test('it cannot be issued before approval', async () => {
    const { id } = ok(await prepare());
    expect((await s.vp.post(`/certificates/${id}/issue`)).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('once issued it has a serial number and prints with the student\'s details', async () => {
    const id = await issued();
    expect((await s.vp.get('/certificates')).body.items).toEqual([expect.objectContaining({ certificateNo: expect.stringMatching(/^BONAFIDE\/\d{4}\/00001$/), status: 'ISSUED', student: 'Kiran' })]);
    const { text } = await pdf(s.vp, `/certificates/${id}/pdf`);
    for (const expected of ['Bonafide certificate', 'Kiran', 'Class VII A', '/verify/']) expect(text.replace(/\s/g, '')).toContain(expected.replace(/\s/g, ''));
  });

  test('an issued certificate never changes, even if the record does', async () => {
    const id = await issued();
    await t.db.person.updateMany({ where: { firstName: 'Kiran' }, data: { firstName: 'Renamed' } });
    expect((await pdf(s.vp, `/certificates/${id}/pdf`)).text).toContain('Kiran');
  });

  test('a transfer certificate is blocked while fees are owed, and says how much', async () => {
    const year = s.yearId;
    await t.db.invoice.create({ data: { invoiceNo: 'INV/T/1', studentId: s.kiran, academicYearId: year, periodKey: 'x', issueDate: new Date(today), dueDate: new Date(today), total: 450000n } });
    const res = await prepare('TRANSFER');
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('CLEARANCE_BLOCKED');
    expect(res.body.error.message).toContain('₹4,500');
  });

  test('the printed code verifies as genuine, and as revoked after revocation', async () => {
    const id = await issued();
    const token = /\/verify\/([\w-]+)/.exec((await pdf(s.vp, `/certificates/${id}/pdf`)).text.replace(/\n/g, ''))![1]!;
    const check = () => t.http().get(`/api/v1/public/verify/${token}`);
    expect((await check()).body).toEqual({ valid: true, kind: 'Bonafide certificate', holder: 'K.', issuedOn: today });
    expect((await s.principal.post(`/certificates/${id}/revoke`).send({ reason: 'Issued with the wrong date of birth' })).status).toBe(200);
    expect((await check()).body).toEqual({ valid: false, revoked: true });
  });

  test('a parent downloads their own child\'s issued certificate', async () => {
    const id = await issued();
    expect((await parent.get(`/me/certificates?student=${s.kiran}`)).body.items).toEqual([expect.objectContaining({ id, title: 'Bonafide certificate' })]);
    expect((await pdf(parent, `/me/certificates/${id}/pdf`)).status).toBe(200);
  });

  test('and not before it is issued, nor anybody else\'s', async () => {
    const { id } = ok(await prepare());
    expect((await pdf(parent, `/me/certificates/${id}/pdf`)).status).toBe(404);
    expect((await parent.get(`/me/certificates?student=${s.divya}`)).status).toBe(404);
  });

  test('a teacher cannot prepare one', async () => {
    expect((await prepare('BONAFIDE', s.meera)).status).toBe(403);
  });
});

describe('school documents and circulars', () => {
  const create = async () => ok(await s.vp.post('/school-documents').send({ title: 'Uniform policy', category: 'POLICY', body: 'Navy blue on weekdays.' })).id as string;
  const submit = (id: string) => s.vp.post(`/school-documents/${id}/submit`);
  async function approved() {
    const id = await create();
    ok(await submit(id));
    await s.approve('SCHOOL_DOCUMENT');
    return id;
  }

  test('a new document gets a number and is not yet visible to staff', async () => {
    await create();
    expect((await s.vp.get('/school-documents')).body.items).toEqual([expect.objectContaining({ docNumber: expect.stringMatching(/^POLICY\/\d{4}\/001$/), status: 'DRAFT' })]);
    expect((await s.meera.get('/school-documents')).body.items).toEqual([]);
  });

  test('once the Principal approves it, staff can read it', async () => {
    const id = await approved();
    expect((await s.meera.get(`/school-documents/${id}`)).body).toMatchObject({ title: 'Uniform policy', body: 'Navy blue on weekdays.', version: 1 });
  });

  test('a revision stays invisible until it is approved in turn; staff keep reading the old text', async () => {
    const id = await approved();
    ok(await s.vp.post(`/school-documents/${id}/versions`).send({ body: 'Grey on weekdays.', changeNote: 'New colour from June' }));
    expect((await s.meera.get(`/school-documents/${id}`)).body).toMatchObject({ body: 'Navy blue on weekdays.', version: 1 });
    ok(await submit(id));
    await s.approve('SCHOOL_DOCUMENT');
    expect((await s.meera.get(`/school-documents/${id}`)).body).toMatchObject({ body: 'Grey on weekdays.', version: 2 });
  });

  test('a document under review cannot be revised underneath the reviewer', async () => {
    const id = await create();
    ok(await submit(id));
    expect((await s.vp.post(`/school-documents/${id}/versions`).send({ body: 'x', changeNote: 'sneaky' })).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('a teacher cannot write one', async () => {
    expect((await s.meera.post('/school-documents').send({ title: 'X', category: 'POLICY', body: 'x' })).status).toBe(403);
  });
});

describe('attendance taken offline on a phone', () => {
  const op = (over: object = {}) => ({
    clientId: randomUUID(), type: 'attendance.register', sectionId: s.a, date: today,
    records: [{ enrollmentId: s.enrollment[s.kiran], status: 'PRESENT' }, { enrollmentId: s.enrollment[s.divya], status: 'ABSENT' }],
    ...over,
  });
  const sync = (operations: object[], c: Client = s.meera) => c.post('/sync/operations').send({ operations });

  test('a queued register is saved and submitted when the phone reconnects', async () => {
    const o = op();
    expect((await sync([o])).body).toEqual({ results: [{ clientId: o.clientId, status: 'APPLIED' }] });
    expect(await t.db.attendanceRegister.findFirstOrThrow()).toMatchObject({ status: 'SUBMITTED' });
  });

  test('sending the same operation again, because the reply was lost, changes nothing', async () => {
    const o = op();
    ok(await sync([o]));
    expect((await sync([o])).body).toEqual({ results: [{ clientId: o.clientId, status: 'APPLIED' }] });
    expect(await t.db.attendanceRecord.count()).toBe(2);
    expect(await t.db.outboxEvent.count({ where: { type: 'attendance.changed' } })).toBe(1);
  });

  test('one bad operation is reported and does not hold up the others', async () => {
    const bad = op({ sectionId: s.b, records: [{ enrollmentId: s.enrollment[s.zoya], status: 'PRESENT' }] });
    const good = op();
    expect((await sync([bad, good])).body.results).toEqual([
      { clientId: bad.clientId, status: 'REJECTED', error: { code: 'NOT_FOUND', message: expect.any(String) } },
      { clientId: good.clientId, status: 'APPLIED' },
    ]);
  });

  test('the same rules apply as online: nobody can sync attendance for a class they do not teach', async () => {
    expect((await sync([op()], s.arun)).body.results[0].status).toBe('REJECTED');
    expect(await t.db.attendanceRecord.count()).toBe(0);
  });

  test('a parent cannot use it at all', async () => {
    expect((await sync([op()], parent)).status).toBe(403);
  });
});
