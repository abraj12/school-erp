import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, type School } from '../support/school.js';
import { ScheduledReports } from '../../src/modules/engagement/reports.js';
import { stripJpegMetadata } from '../../src/modules/engagement/public-content.js';

let t: Ctx;
let s: School;
let parent: Client;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  parent = await s.parentOf(s.kiran, 'latha@example.test');
});

describe('messages between a parent and a teacher', () => {
  const start = (employeeId = s.meeraId, student = s.kiran) => parent.post('/me/conversations').send({ studentId: student, employeeId, body: 'Kiran finds fractions hard. Can we talk?' });
  const reply = (id: string, c: Client, body = 'Of course. Come on Friday at 3.') => c.post(`/me/conversations/${id}/messages`).send({ body });

  test('a parent is offered the teachers of their child and no others', async () => {
    expect((await parent.get(`/me/children/${s.kiran}/teachers`)).body.items).toEqual([{ id: s.meeraId, name: 'Meera', subjects: ['Mathematics'] }]);
  });

  test('they cannot write to a teacher who does not teach their child', async () => {
    expect((await start(s.arunId)).status).toBe(404);
  });

  test('nor about somebody else\'s child', async () => {
    expect((await start(s.meeraId, s.divya)).status).toBe(404);
  });

  describe('once a thread exists', () => {
    let id: string;
    beforeEach(async () => {
      id = ok(await start()).id;
    });

    test('the teacher sees it and can answer', async () => {
      expect((await s.meera.get('/me/conversations')).body.items).toEqual([expect.objectContaining({ id, student: 'Kiran' })]);
      expect((await reply(id, s.meera)).status).toBe(201);
      expect((await parent.get(`/me/conversations/${id}`)).body.messages).toHaveLength(2);
    });

    test('it does not exist for another teacher', async () => {
      expect((await s.arun.get(`/me/conversations/${id}`)).status).toBe(404);
      expect((await reply(id, s.arun)).status).toBe(404);
    });

    test('the notification says that there is a message and not what it says', async () => {
      const n = await t.db.notification.findFirstOrThrow({ where: { eventKey: 'message.received' } });
      expect(JSON.stringify(n.data)).not.toContain('fractions');
    });

    test('a teacher who no longer teaches the child can read it but not write', async () => {
      await t.db.teachingAssignment.updateMany({ where: { employeeId: s.meeraId }, data: { validUntil: new Date(day(-1)) } });
      expect((await s.meera.get(`/me/conversations/${id}`)).status).toBe(200);
      expect((await reply(id, s.meera)).body.error.code).toBe('NO_LONGER_TEACHES');
    });

    test('a parent whose access is withdrawn loses it at once', async () => {
      await t.db.studentGuardian.updateMany({ where: { studentId: s.kiran }, data: { portalAccess: false } });
      expect((await parent.get(`/me/conversations/${id}`)).status).toBe(404);
    });

    test('the Principal can read it only by giving a reason, which is logged', async () => {
      expect((await s.principal.post(`/conversations/${id}/review`).send({})).status).toBe(400);
      const res = await s.principal.post(`/conversations/${id}/review`).send({ reason: 'Parent reported a rude reply' });
      expect(res.status).toBe(200);
      expect(res.body.messages).toHaveLength(1);
      expect(await t.db.auditEvent.count({ where: { action: 'conversation.reviewed', reason: 'Parent reported a rude reply' } })).toBe(1);
    });

    test('the Principal can see which conversations exist without reading them, and nobody else can', async () => {
      const rows = (await s.principal.get('/conversations')).body.items;
      expect(rows).toEqual([expect.objectContaining({ id, student: 'Kiran', teacher: expect.stringContaining('Meera'), messages: 1 })]);
      expect(JSON.stringify(rows)).not.toContain('Is there anything we can do');
      expect(await t.db.auditEvent.count({ where: { action: 'conversation.reviewed' } })).toBe(0);
      expect((await s.meera.get('/conversations')).status).toBe(403);
      expect((await parent.get('/conversations')).status).toBe(403);
    });

    test('the count leaves out messages that have been hidden', async () => {
      const m = await t.db.message.findFirstOrThrow();
      ok(await s.principal.post(`/messages/${m.id}/hide`).send({ reason: 'Contains a phone number of another family' }));
      expect((await s.principal.get('/conversations')).body.items[0].messages).toBe(0);
    });

    test('a hidden message is gone for both sides', async () => {
      const m = await t.db.message.findFirstOrThrow();
      expect((await s.principal.post(`/messages/${m.id}/hide`).send({ reason: 'Contains a phone number of another family' })).status).toBe(200);
      expect((await s.meera.get(`/me/conversations/${id}`)).body.messages).toEqual([]);
    });
  });
});

describe('lessons to read at home', () => {
  const course = (c: Client = s.meera) => c.post('/courses').send({ classId: s.classId, subjectId: s.math, title: 'Fractions' });
  let id: string;
  let lesson: string;
  beforeEach(async () => {
    id = ok(await course()).id;
    lesson = ok(await s.meera.post(`/courses/${id}/lessons`).send({ title: 'Halves and quarters', body: 'Cut a roti in two.' })).id;
  });
  const see = () => parent.get(`/me/children/${s.kiran}/courses`);

  test('nothing shows until the teacher publishes', async () => {
    expect((await see()).body.items).toEqual([]);
    ok(await s.meera.post(`/courses/${id}/publish`).send({ published: true }));
    expect((await see()).body.items).toEqual([expect.objectContaining({ title: 'Fractions', lessons: [expect.objectContaining({ title: 'Halves and quarters', done: false })] })]);
  });

  test('a lesson ticked as done stays done for that child', async () => {
    ok(await s.meera.post(`/courses/${id}/publish`).send({ published: true }));
    ok(await parent.post(`/me/children/${s.kiran}/lessons/${lesson}/done`));
    expect((await see()).body.items[0].lessons[0].done).toBe(true);
  });

  test('a teacher of another subject cannot write into it', async () => {
    expect((await s.arun.post(`/courses/${id}/lessons`).send({ title: 'x', body: 'y' })).status).toBe(404);
    expect((await course(s.arun)).status).toBe(404);
  });
});

describe('online classes', () => {
  const schedule = (over: object = {}, c: Client = s.meera) => c.post('/online-classes').send({ sectionId: s.a, subjectId: s.math, title: 'Doubt session', startsAt: new Date(Date.now() + 86_400_000).toISOString(), link: 'https://meet.example.test/abc', ...over });

  test('a parent of the section sees the class and its link', async () => {
    ok(await schedule());
    expect((await parent.get(`/me/children/${s.kiran}/online-classes`)).body.items).toEqual([expect.objectContaining({ title: 'Doubt session', link: 'https://meet.example.test/abc' })]);
  });

  test.each(['javascript:alert(1)', 'http://meet.example.test/abc'])('a link like %s is refused', async (link) => {
    expect((await schedule({ link })).status).toBe(400);
  });

  test('a teacher cannot schedule one for a class they do not teach', async () => {
    expect((await schedule({ sectionId: s.b })).status).toBe(404);
  });
});

describe('question bank and online tests', () => {
  const q = (text: string, correct = 1) => s.meera.post('/questions').send({ subjectId: s.math, text, options: ['3', '4', '5'], correct });
  let q1: string;
  let q2: string;
  const approve = (id: string) => s.coordinator.post(`/questions/${id}/approve`);
  const create = (ids: string[]) => s.meera.post('/assessments').send({ sectionId: s.a, subjectId: s.math, title: 'Quick check', durationMin: 10, questionIds: ids });
  beforeEach(async () => {
    [q1, q2] = [ok(await q('2 + 2 = ?')).id, ok(await q('6 - 2 = ?')).id];
    ok(await approve(q1));
    ok(await approve(q2));
  });

  test('a question nobody has approved cannot go into a test', async () => {
    const fresh = ok(await q('1 + 2 = ?', 0)).id;
    expect((await create([q1, fresh])).body.error.code).toBe('QUESTIONS_NOT_APPROVED');
  });

  test('a teacher cannot approve questions', async () => {
    expect((await s.meera.post(`/questions/${q1}/approve`)).status).toBe(403);
  });

  describe('taking a test', () => {
    let id: string;
    let attempt: { id: string; questions: { id: string; text: string; options: string[] }[] };
    const start = () => parent.post(`/me/children/${s.kiran}/assessments/${id}/start`);
    const submit = (answers: number[]) => parent.post(`/me/assessment-attempts/${attempt.id}/submit`).send({ answers });
    const list = () => parent.get(`/me/children/${s.kiran}/assessments`);
    beforeEach(async () => {
      id = ok(await create([q1, q2])).id;
      ok(await s.meera.post(`/assessments/${id}/open`));
      attempt = ok(await start());
    });

    test('the right answers are not sent to the browser', async () => {
      expect(JSON.stringify(attempt)).not.toContain('correct');
      expect(attempt.questions).toHaveLength(2);
    });

    test('starting again returns the same attempt, with the clock still running', async () => {
      expect(ok(await start()).id).toBe(attempt.id);
    });

    test('it is marked by the server, and the score stays hidden until the teacher releases it', async () => {
      expect((await submit([1, 0])).body).toEqual({ submitted: true });
      expect((await list()).body.items[0]).toMatchObject({ state: 'SUBMITTED', score: null });
      ok(await s.meera.post(`/assessments/${id}/release`));
      expect((await list()).body.items[0]).toMatchObject({ state: 'SUBMITTED', score: 1, outOf: 2 });
    });

    test('answers after the time is up are refused', async () => {
      t.clock.advanceMinutes(12);
      expect((await submit([1, 1])).body.error.code).toBe('TIME_UP');
    });

    test('it cannot be submitted twice', async () => {
      ok(await submit([1, 1]));
      expect((await submit([1, 1])).body.error.code).toBe('ALREADY_SUBMITTED');
    });
  });
});

describe('laboratories', () => {
  let lab: string;
  const book = (from: string, to: string) => s.meera.post('/lab-bookings').send({ labId: lab, startsAt: `${day(2)}T${from}:00+05:30`, endsAt: `${day(2)}T${to}:00+05:30`, purpose: 'Class VII measurement practical' });
  beforeEach(async () => {
    lab = ok(await s.admin.post('/labs').send({ name: 'Physics lab' })).id;
  });

  test('a teacher books it', async () => {
    expect((await book('10:00', '11:00')).status).toBe(201);
  });

  test('two classes cannot have it at once', async () => {
    ok(await book('10:00', '11:00'));
    expect((await book('10:30', '11:30')).body.error.code).toBe('LAB_TAKEN');
    expect((await book('11:00', '12:00')).status).toBe(201);
  });
});

describe('staff reviews', () => {
  let hr: Client;
  let id: string;
  beforeEach(async () => {
    await t.createUser('hr@school.test', ['HR_MANAGER']);
    hr = await signIn(t, 'hr@school.test');
    id = ok(await hr.post('/staff-reviews').send({ employeeId: s.meeraId, period: '2026-27', reviewerEmployeeId: s.arunId })).id;
  });
  const self = () => s.meera.post(`/me/staff-reviews/${id}/self`).send({ text: 'I ran the maths club this year.' });
  const review = (c: Client = s.arun) => c.post(`/me/staff-reviews/${id}/review`).send({ text: 'Strong with struggling students.' });

  test('the person being reviewed writes first, then the reviewer', async () => {
    expect((await review()).body.error.code).toBe('INVALID_TRANSITION');
    expect((await self()).status).toBe(200);
    expect((await review()).status).toBe(200);
  });

  test('they do not see the reviewer\'s words until HR shares them', async () => {
    ok(await self());
    ok(await review());
    expect((await s.meera.get('/me/staff-reviews')).body.items[0].reviewText).toBeNull();
    ok(await hr.post(`/staff-reviews/${id}/share`));
    expect((await s.meera.get('/me/staff-reviews')).body.items[0].reviewText).toBe('Strong with struggling students.');
  });

  test('HR cannot read, or share to themselves, the review that is about them', async () => {
    const user = await t.db.user.findFirstOrThrow({ where: { loginIdentifier: 'hr@school.test' } });
    const dept = await t.db.department.findFirstOrThrow();
    const own = await t.db.employee.create({ data: { personId: user.personId, employeeCode: 'EMP-HR', departmentId: dept.id, designation: 'HR', category: 'NON_TEACHING', employment: 'PERMANENT', joinedOn: new Date(day(-500)) } });
    const about = await t.db.staffReview.create({ data: { employeeId: own.id, reviewerId: s.arunId, period: '2026-27', selfText: 'mine', reviewText: 'Needs to answer email faster', status: 'DONE' } });
    const row = (await hr.get('/staff-reviews')).body.items.find((r: { id: string }) => r.id === about.id);
    expect(row.reviewText).toBeNull();
    expect((await hr.post(`/staff-reviews/${about.id}/share`)).body.error.code).toBe('SELF_APPROVAL');
  });

  test('nobody is their own reviewer', async () => {
    expect((await hr.post('/staff-reviews').send({ employeeId: s.meeraId, period: '2027-28', reviewerEmployeeId: s.meeraId })).body.error.code).toBe('SELF_REVIEW');
  });

  test('only the named reviewer can write the review', async () => {
    ok(await self());
    expect((await review(s.meera)).status).toBe(404);
  });
});

describe('the public website', () => {
  const create = () => s.admin.post('/website/pages').send({ slug: 'about', title: 'About us', body: 'A school in Pune since 1984.' });
  const see = () => t.http().get('/api/v1/public/site/about');

  test('a draft page does not exist for the public', async () => {
    ok(await create());
    expect((await see()).status).toBe(404);
  });

  test('a published page does, without signing in', async () => {
    const { id } = ok(await create());
    ok(await s.admin.post(`/website/pages/${id}/publish`).send({ published: true }));
    expect((await see()).body).toEqual({ slug: 'about', title: 'About us', body: 'A school in Pune since 1984.', hasImage: false });
  });

  test('a teacher cannot edit it', async () => {
    expect((await s.meera.post('/website/pages').send({ slug: 'x', title: 'x', body: 'x' })).status).toBe(403);
  });
});

describe('photo gallery', () => {
  // A minimal JPEG: start, an EXIF block containing a location, a comment-free scan marker, end.
  const exif = Buffer.from('Exif\0\0GPS 18.5590 N 73.7860 E', 'latin1');
  const segment = (marker: number, data: Buffer) => Buffer.concat([Buffer.from([0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 0xff]), data]);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe1, exif), segment(0xda, Buffer.from([0x01])), Buffer.from([0x11, 0x22, 0xff, 0xd9])]);
  let album: string;
  const add = (data: Buffer = jpeg) => s.admin.post(`/albums/${album}/photos`).send({ data: data.toString('base64') });
  const publish = (consentConfirmed: boolean) => s.admin.post(`/albums/${album}/publish`).send({ consentConfirmed });
  beforeEach(async () => {
    album = ok(await s.admin.post('/albums').send({ title: 'Sports day' })).id;
  });

  test('where a photo was taken is removed before it is stored', () => {
    expect(stripJpegMetadata(jpeg).toString('latin1')).not.toContain('GPS');
  });

  test('and that is what is stored', async () => {
    expect((await add()).status).toBe(201);
    expect(Buffer.from((await t.db.galleryPhoto.findFirstOrThrow()).data).toString('latin1')).not.toContain('GPS');
  });

  describe('at the size of a real photo', () => {
    const ofSize = (bytes: number) => Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xda, Buffer.from([0x01])), Buffer.alloc(bytes, 0x11), Buffer.from([0xff, 0xd9])]);
    const body = { data: ofSize(600_000).toString('base64') };

    test('it uploads', async () => {
      expect((await add(ofSize(600_000))).status).toBe(201);
      expect((await t.db.galleryPhoto.findFirstOrThrow()).data.length).toBeGreaterThan(600_000);
    });

    test('somebody who is not signed in cannot send that much', async () => {
      expect((await t.http().post(`/api/v1/albums/${album}/photos`).send(body)).status).toBe(413);
    });

    test('nor can somebody who may not manage the gallery', async () => {
      expect((await s.meera.post(`/albums/${album}/photos`).send(body)).status).toBe(413);
    });

    test('and the higher limit is for photos only', async () => {
      expect((await s.admin.post('/albums').send({ title: 'x', ...body })).status).toBe(413);
    });
  });

  test('something that is not a JPEG is refused', async () => {
    expect((await add(Buffer.from('<script>alert(1)</script>'))).body.error.code).toBe('NOT_A_JPEG');
  });

  test('parents see nothing until the album is published', async () => {
    ok(await add());
    expect((await parent.get('/me/albums')).body.items).toEqual([]);
  });

  test('it cannot be published without confirming the families agreed', async () => {
    ok(await add());
    expect((await publish(false)).body.error.code).toBe('CONSENT_REQUIRED');
    expect((await publish(true)).status).toBe(200);
    expect((await parent.get('/me/albums')).body.items).toEqual([expect.objectContaining({ title: 'Sports day', photos: [expect.any(String)] })]);
  });

  test('a photo in an unpublished album cannot be fetched by guessing its address', async () => {
    const { id } = ok(await add());
    expect((await parent.get(`/me/photos/${id}`)).status).toBe(404);
  });
});

describe('achievements', () => {
  const record = () => s.meera.post('/achievements').send({ studentId: s.kiran, title: 'District maths olympiad, second place' });
  test('a parent sees it only after the Vice Principal approves', async () => {
    const { id } = ok(await record());
    expect((await parent.get(`/me/children/${s.kiran}/achievements`)).body.items).toEqual([]);
    expect((await s.vp.post(`/achievements/${id}/approve`)).status).toBe(200);
    expect((await parent.get(`/me/children/${s.kiran}/achievements`)).body.items).toEqual([expect.objectContaining({ title: 'District maths olympiad, second place' })]);
  });

  test('a teacher is offered the children they teach, and nobody else\'s', async () => {
    const names = ((await s.meera.get('/achievement-students')).body.items as { id: string }[]).map((x) => x.id);
    expect(names).toContain(s.kiran);
    expect(names).not.toContain(s.zoya);
    expect((await s.vp.get('/achievement-students')).status).toBe(403);
    expect((await parent.get('/achievement-students')).status).toBe(403);
  });

  test('a teacher can record one only for a child they teach', async () => {
    expect((await s.meera.post('/achievements').send({ studentId: s.zoya, title: 'x y z' })).status).toBe(404);
  });
});

describe('alumni', () => {
  const add = (studentId: string) => s.admin.post('/alumni').send({ studentId, consentNote: 'Signed form dated 3 April' });

  test('only somebody who has finished school can be added', async () => {
    expect((await add(s.kiran)).body.error.code).toBe('NOT_GRADUATED');
    await t.db.student.update({ where: { id: s.kiran }, data: { status: 'GRADUATED' } });
    expect((await add(s.kiran)).status).toBe(201);
    expect((await s.admin.get('/alumni')).body.items).toEqual([expect.objectContaining({ name: 'Kiran' })]);
  });
});

describe('WhatsApp', () => {
  test('is off until a person switches it on for themselves', async () => {
    expect((await parent.get('/me/whatsapp')).body).toEqual({ optedIn: false });
    expect((await parent.put('/me/whatsapp').send({ optedIn: true })).status).toBe(200);
    expect((await parent.get('/me/whatsapp')).body).toEqual({ optedIn: true });
  });
});

describe('reports that send themselves', () => {
  const schedule = (report: string, c: Client = s.principal) => c.post('/report-schedules').send({ report, weekday: new Date(`${day(0)}T00:00:00Z`).getUTCDay() });
  const run = () => t.app.get(ScheduledReports).runDue();
  const got = async (c: Client) => (await c.get('/me/notifications')).body.items.filter((n: { title: string }) => n.title.startsWith('Weekly report'));

  test('the Principal can have the fees position every week', async () => {
    expect((await schedule('FEES_OUTSTANDING')).status).toBe(201);
    await run();
    expect(await got(s.principal)).toHaveLength(1);
  });

  test('once per day, however often the worker looks', async () => {
    ok(await schedule('FEES_OUTSTANDING'));
    await run();
    await run();
    expect(await got(s.principal)).toHaveLength(1);
  });

  test('nobody can schedule a report they are not allowed to read', async () => {
    expect((await schedule('FEES_OUTSTANDING', s.meera)).status).toBe(403);
  });

  test('seeing attendance for your own classes is not enough for the whole-school report', async () => {
    const role = await t.db.role.findFirstOrThrow({ where: { key: 'TEACHER' } });
    const permission = await t.db.permission.findFirstOrThrow({ where: { key: 'reports.schedule' } });
    await t.db.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id, scope: 'ALL' } });
    expect((await schedule('ATTENDANCE_TODAY', s.meera)).status).toBe(403);
  });

  test('somebody who has since lost the permission stops receiving it', async () => {
    ok(await schedule('FEES_OUTSTANDING'));
    const user = await t.db.user.findFirstOrThrow({ where: { loginIdentifier: 'principal@school.test' } });
    await t.db.userRole.deleteMany({ where: { userId: user.id } });
    await run();
    expect(await t.db.notification.count({ where: { eventKey: 'report.scheduled' } })).toBe(0);
  });
});
