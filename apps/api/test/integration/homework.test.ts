import { startApp, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let parent: Client;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
});

const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const body = (over: object = {}) => ({ sectionId: s.a, subjectId: s.math, title: 'Fractions worksheet', instructions: 'Questions 1 to 10', dueAt: inMinutes(120), maxMarks: 10, online: true, ...over });
const create = async (over: object = {}, c: Client = s.meera) => ok(await c.post('/homework').send(body(over))).id as string;
const published = async (over: object = {}) => {
  const id = await create(over);
  ok(await s.meera.post(`/homework/${id}/publish`));
  return id;
};

describe('setting homework', () => {
  test('a teacher sets it for a subject and section they teach', async () => {
    expect((await s.meera.post('/homework').send(body())).status).toBe(201);
  });

  test('not for another section', async () => {
    expect((await s.meera.post('/homework').send(body({ sectionId: s.b }))).status).toBe(404);
  });

  test('not for a subject they do not teach to that section', async () => {
    expect((await s.meera.post('/homework').send(body({ subjectId: s.science }))).status).toBe(404);
  });

  test('it cannot be published with a due time that has passed', async () => {
    const id = await create({ dueAt: inMinutes(-5) });
    expect((await s.meera.post(`/homework/${id}/publish`)).body.error.code).toBe('DUE_DATE_PASSED');
  });

  test('a teacher sees only the homework of their own sections; the Vice Principal sees all', async () => {
    await create();
    ok(await s.arun.post('/homework').send(body({ sectionId: s.b, subjectId: s.science, title: 'Cells' })));
    expect((await s.meera.get('/homework')).body.items.map((h: { title: string }) => h.title)).toEqual(['Fractions worksheet']);
    expect((await s.vp.get('/homework')).body.items).toHaveLength(2);
  });

  test('another teacher cannot publish or open it', async () => {
    const id = await create();
    expect((await s.arun.post(`/homework/${id}/publish`)).status).toBe(404);
    expect((await s.arun.get(`/homework/${id}/matrix`)).status).toBe(404);
  });
});

describe('a parent handing it in for their child', () => {
  beforeEach(async () => {
    parent = await s.parentOf(s.kiran, 'latha@example.test');
  });
  const mine = () => parent.get(`/me/homework?student=${s.kiran}`);
  const submit = (id: string, student = s.kiran, text = 'My answers') => parent.post(`/me/homework/${id}/submissions`).send({ student, text });

  test('drafts are invisible', async () => {
    await create();
    expect((await mine()).body.items).toEqual([]);
  });

  test('published homework shows as pending', async () => {
    await published();
    expect((await mine()).body.items).toEqual([expect.objectContaining({ title: 'Fractions worksheet', subject: 'Mathematics', state: 'PENDING', online: true })]);
  });

  test('handed in before the deadline is on time', async () => {
    const id = await published();
    expect((await submit(id)).body).toEqual({ attempt: 1, late: false });
    expect((await mine()).body.items[0].state).toBe('SUBMITTED');
  });

  test('one second after the deadline is refused when late work is off', async () => {
    const id = await published({ dueAt: inMinutes(10) });
    t.clock.advanceMinutes(10.05);
    expect((await submit(id)).body.error.code).toBe('DEADLINE_PASSED');
  });

  test('and accepted but flagged when late work is allowed', async () => {
    const id = await published({ dueAt: inMinutes(10), allowLate: true });
    t.clock.advanceMinutes(15);
    expect((await submit(id)).body).toEqual({ attempt: 1, late: true });
  });

  test('it cannot be handed in twice', async () => {
    const id = await published();
    ok(await submit(id));
    expect((await submit(id)).body.error.code).toBe('ALREADY_SUBMITTED');
  });

  test('notebook homework is not handed in online', async () => {
    const id = await published({ online: false });
    expect((await submit(id)).body.error.code).toBe('NOT_ONLINE');
  });

  test('not for another family\'s child', async () => {
    const id = await published();
    expect((await submit(id, s.divya)).status).toBe(404);
  });

  test('not homework set for a different section', async () => {
    const id = ok(await s.arun.post('/homework').send(body({ sectionId: s.b, subjectId: s.science }))).id;
    ok(await s.arun.post(`/homework/${id}/publish`));
    expect((await submit(id)).status).toBe(404);
  });

  describe('once handed in', () => {
    let id: string;
    let submissionId: string;
    beforeEach(async () => {
      id = await published();
      ok(await submit(id));
      submissionId = (await t.db.homeworkSubmission.findFirstOrThrow()).id;
    });

    test('the teacher sees it in the class list beside the students who have not', async () => {
      expect((await s.meera.get(`/homework/${id}/matrix`)).body.items).toEqual([
        expect.objectContaining({ firstName: 'Divya', submission: null }),
        expect.objectContaining({ firstName: 'Kiran', submission: expect.objectContaining({ status: 'SUBMITTED', text: 'My answers' }) }),
      ]);
    });

    test('marks and feedback reach the parent at once', async () => {
      expect((await s.meera.post(`/homework-submissions/${submissionId}/evaluate`).send({ marks: 8, feedback: 'Neat work' })).status).toBe(200);
      expect((await mine()).body.items[0]).toMatchObject({ state: 'EVALUATED', marks: 8, maxMarks: 10, feedback: 'Neat work' });
    });

    test('marks above the maximum are refused', async () => {
      expect((await s.meera.post(`/homework-submissions/${submissionId}/evaluate`).send({ marks: 11 })).body.error.code).toBe('MARKS_OVER_MAXIMUM');
    });

    test('returned for rework, it can be handed in again as a second attempt', async () => {
      ok(await s.meera.post(`/homework-submissions/${submissionId}/return`).send({ feedback: 'Please show your working' }));
      expect((await mine()).body.items[0]).toMatchObject({ state: 'RETURNED', feedback: 'Please show your working' });
      expect((await submit(id, s.kiran, 'With working')).body).toEqual({ attempt: 2, late: false });
      expect(await t.db.homeworkSubmission.count()).toBe(2);
    });

    test('another teacher cannot evaluate it', async () => {
      expect((await s.arun.post(`/homework-submissions/${submissionId}/evaluate`).send({ marks: 1 })).status).toBe(404);
    });
  });
});

describe('notebook homework', () => {
  test('the teacher ticks it off for a student', async () => {
    const id = await published({ online: false });
    expect((await s.meera.post(`/homework/${id}/tick`).send({ enrollmentId: s.enrollment[s.divya], marks: 9 })).status).toBe(200);
    expect((await s.meera.get(`/homework/${id}/matrix`)).body.items[0].submission).toMatchObject({ status: 'EVALUATED', marks: 9 });
  });

  test('not for a student in another section', async () => {
    const id = await published({ online: false });
    expect((await s.meera.post(`/homework/${id}/tick`).send({ enrollmentId: s.enrollment[s.zoya] })).status).toBe(404);
  });
});

describe('study material', () => {
  const material = (over: object = {}) => ({ classId: s.classId, sectionId: s.a, subjectId: s.math, kind: 'LINK', title: 'Fractions explained', url: 'https://example.test/fractions', ...over });
  const share = async (over: object = {}, c: Client = s.meera) => ok(await c.post('/study-materials').send(material(over))).id as string;
  const publish = (id: string) => s.meera.post(`/study-materials/${id}/publish`).send({ published: true });
  beforeEach(async () => {
    parent = await s.parentOf(s.kiran, 'latha@example.test');
  });
  const seen = async () => (await parent.get(`/me/study-materials?student=${s.kiran}`)).body.items.map((m: { title: string }) => m.title);

  test('is private until published', async () => {
    const id = await share();
    expect(await seen()).toEqual([]);
    expect((await publish(id)).status).toBe(200);
    expect(await seen()).toEqual(['Fractions explained']);
  });

  test('for one section is invisible to the other', async () => {
    ok(await s.vp.post('/teaching-assignments').send({ employeeId: s.meeraId, sectionId: s.b, subjectId: s.math, validFrom: day(-5) }));
    const id = await share({ sectionId: s.b, title: 'For 7B only' });
    ok(await publish(id));
    expect(await seen()).toEqual([]);
  });

  test('for the whole class reaches every section', async () => {
    const id = await share({ sectionId: undefined, title: 'For all of VII' });
    ok(await publish(id));
    expect(await seen()).toEqual(['For all of VII']);
  });

  test.each(['javascript:alert(1)', 'http://example.test/x', 'file:///etc/passwd'])('a link to %s is refused', async (url) => {
    expect((await s.meera.post('/study-materials').send(material({ url }))).status).toBe(400);
  });

  test('a teacher cannot share into a subject they do not teach', async () => {
    expect((await s.arun.post('/study-materials').send(material())).status).toBe(404);
  });
});

describe('students who need attention', () => {
  const list = async (c: Client = s.vp) => (await c.get('/analytics/attention-list')).body.items as { student: string; reasons: string[] }[];
  async function absentFor(studentId: string, days: number) {
    const enrollmentId = s.enrollment[studentId]!;
    const sectionId = studentId === s.zoya ? s.b : s.a;
    await t.db.enrollment.update({ where: { id: enrollmentId }, data: { joinedOn: new Date(day(-10)) } });
    for (let i = 10; i >= 1; i--) {
      const date = new Date(day(-i));
      const r = await t.db.attendanceRegister.upsert({ where: { sectionId_date: { sectionId, date } }, create: { sectionId, date, status: 'SUBMITTED', submittedAt: new Date() }, update: {} });
      await t.db.attendanceRecord.create({ data: { registerId: r.id, enrollmentId, status: i <= days ? 'ABSENT' : 'PRESENT' } });
    }
  }
  const card = (studentId: string, failing: string[], status: 'PUBLISHED' | 'DRAFT' = 'PUBLISHED') =>
    t.db.reportCard.create({ data: { enrollmentId: s.enrollment[studentId]!, kind: 'ANNUAL', status, snapshot: { subjects: failing.map((name) => ({ name, pass: false })) } } });

  test('nobody, when nothing is wrong', async () => {
    expect(await list()).toEqual([]);
  });

  test('attendance below the school minimum, with the figures that triggered it', async () => {
    await absentFor(s.kiran, 4);
    expect(await list()).toEqual([expect.objectContaining({ student: 'Kiran', reasons: ['Attendance is 60%, below the school minimum of 75%.'] })]);
  });

  test('two or more failed subjects on the latest report card, named', async () => {
    await card(s.divya, ['Mathematics', 'Science']);
    expect(await list()).toEqual([expect.objectContaining({ student: 'Divya', reasons: ['Did not pass Mathematics and Science on the latest report card.'] })]);
  });

  test('one failed subject is not enough', async () => {
    await card(s.divya, ['Science']);
    expect(await list()).toEqual([]);
  });

  test('a report card that is still a draft does not count', async () => {
    await card(s.divya, ['Mathematics', 'Science'], 'DRAFT');
    expect(await list()).toEqual([]);
  });

  test('a teacher sees only students in the sections they teach', async () => {
    await absentFor(s.kiran, 4);
    await absentFor(s.zoya, 4);
    expect((await list(s.meera)).map((x) => x.student)).toEqual(['Kiran']);
    expect((await list(s.arun)).map((x) => x.student)).toEqual(['Zoya']);
    expect((await list()).map((x) => x.student).sort()).toEqual(['Kiran', 'Zoya']);
  });
});
