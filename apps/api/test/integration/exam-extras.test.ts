import { inflateSync } from 'node:zlib';
import { startApp, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let termId: string;
let mathCs: string;
let sciCs: string;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  termId = ok(await s.admin.post(`/academic-years/${s.yearId}/terms`).send({ name: 'Term 1', startsOn: day(-100), endsOn: day(100) })).id;
  const cs = async (subjectId: string) => ok(await s.vp.post('/class-subjects').send({ academicYearId: s.yearId, classId: s.classId, subjectId })).id as string;
  [mathCs, sciCs] = [await cs(s.math), await cs(s.science)];
});

describe('the monthly attendance register and the low-attendance report', () => {
  const mark = async (date: string, statuses: Record<string, string>) => {
    const reg = ok(await s.vp.post('/attendance/registers').send({ sectionId: s.a, date })).id as string;
    ok(await s.vp.put(`/attendance/registers/${reg}/records`).send({ records: Object.entries(statuses).map(([studentId, status]) => ({ enrollmentId: s.enrollment[studentId], status })) }));
    ok(await s.vp.post(`/attendance/registers/${reg}/submit`));
  };

  test('shows each student against each working day of the month, with their totals', async () => {
    const date = day(-3);
    await mark(date, { [s.kiran]: 'PRESENT', [s.divya]: 'ABSENT' });
    const view = ok(await s.vp.get('/attendance/monthly').query({ sectionId: s.a, month: date.slice(0, 7) }));
    expect(view.dates).toContain(date);
    const kiran = view.rows.find((r: { firstName: string }) => r.firstName === 'Kiran');
    const divya = view.rows.find((r: { firstName: string }) => r.firstName === 'Divya');
    expect(kiran.days[date]).toBe('PRESENT');
    expect(divya.days[date]).toBe('ABSENT');
    expect(kiran.present).toBe(1);
    expect(divya.absent).toBe(1);
    expect(view.rows).toHaveLength(2);
  });

  test('a day without a submitted register shows as not recorded', async () => {
    const date = day(-3);
    const view = ok(await s.vp.get('/attendance/monthly').query({ sectionId: s.a, month: date.slice(0, 7) }));
    expect(view.rows[0].days[date]).toBeNull();
  });

  test('a teacher sees the register of their own section only', async () => {
    const month = day(-3).slice(0, 7);
    expect((await s.meera.get('/attendance/monthly').query({ sectionId: s.a, month })).status).toBe(200);
    expect((await s.meera.get('/attendance/monthly').query({ sectionId: s.b, month })).status).toBe(404);
  });

  test('a month that is not a month is refused', async () => {
    expect((await s.vp.get('/attendance/monthly').query({ sectionId: s.a, month: '2026-13' })).status).toBe(400);
  });

  test('lists students below the threshold, lowest first, and agrees with the student history', async () => {
    await mark(day(-3), { [s.kiran]: 'PRESENT', [s.divya]: 'ABSENT' });
    await mark(day(-2), { [s.kiran]: 'ABSENT', [s.divya]: 'ABSENT' });
    const low = ok(await s.vp.get('/attendance/low').query({ academicYearId: s.yearId, below: 75, sectionId: s.a })).items as { studentId: string; percent: number; firstName: string }[];
    expect(low.map((r) => r.firstName)).toEqual(['Divya', 'Kiran']);
    for (const r of low) {
      const history = ok(await s.vp.get(`/students/${r.studentId}/attendance`).query({ academicYearId: s.yearId }));
      expect(r.percent).toBe(history.percent);
    }
  });

  test('a student exactly on the threshold is left out; one just under it is listed', async () => {
    await mark(day(-3), { [s.kiran]: 'PRESENT', [s.divya]: 'PRESENT' });
    const own = ok(await s.vp.get(`/students/${s.kiran}/attendance`).query({ academicYearId: s.yearId })).percent as number;
    const names = async (below: number) => (ok(await s.vp.get('/attendance/low').query({ academicYearId: s.yearId, below })).items as { firstName: string }[]).map((r) => r.firstName);
    expect(await names(own)).not.toContain('Kiran');
    expect(await names(own + 0.1)).toContain('Kiran');
  });

  test('can be narrowed to one section', async () => {
    const low = ok(await s.vp.get('/attendance/low').query({ academicYearId: s.yearId, below: 100, sectionId: s.b })).items as { firstName: string }[];
    expect(low.map((r) => r.firstName)).toEqual(['Zoya']);
  });

  test('a teacher cannot read the school-wide low-attendance report', async () => {
    expect((await s.meera.get('/attendance/low').query({ academicYearId: s.yearId })).status).toBe(403);
  });
});

describe('moderating marks and the rank list', () => {
  const exam = async (name = 'Unit test 1') =>
    ok(await s.coordinator.post('/exams').send({ academicYearId: s.yearId, termId, name, kind: 'UNIT', weightPct: 40 })).id as string;
  const paper = async (examId: string, classSubjectId: string, startsAt: string, maxMarks = 100) =>
    ok(await s.coordinator.post(`/exams/${examId}/papers`).send({ classSubjectId, date: day(5), startsAt, durationMin: 60, maxMarks, passMarks: 33 })).id as string;
  const move = async (examId: string, to: string, c: Client = s.coordinator) => ok(await c.post(`/exams/${examId}/transitions`).send({ to }));
  const enter = async (c: Client, paperId: string, sectionId: string, rows: [string, string, number?][]) =>
    ok(await c.put(`/exam-papers/${paperId}/marks`).send({
      sectionId, rows: rows.map(([studentId, status, marks]) => ({ enrollmentId: s.enrollment[studentId], status, ...(marks === undefined ? {} : { marks }) })),
    }));
  let examId: string;
  let mathPaper: string;
  let sciPaper: string;

  beforeEach(async () => {
    examId = await exam();
    mathPaper = await paper(examId, mathCs, '09:00');
    sciPaper = await paper(examId, sciCs, '11:00');
    for (const to of ['SCHEDULED', 'IN_PROGRESS', 'MARKS_ENTRY']) await move(examId, to);
    ok(await s.vp.post('/teaching-assignments').send({ employeeId: s.meeraId, sectionId: s.b, subjectId: s.math, validFrom: day(-5) }));
    ok(await s.vp.post('/teaching-assignments').send({ employeeId: s.arunId, sectionId: s.a, subjectId: s.science, validFrom: day(-5) }));
    await enter(s.meera, mathPaper, s.a, [[s.kiran, 'PRESENT', 90], [s.divya, 'PRESENT', 70]]);
    await enter(s.meera, mathPaper, s.b, [[s.zoya, 'PRESENT', 90]]);
    await enter(s.arun, sciPaper, s.a, [[s.kiran, 'PRESENT', 90], [s.divya, 'PRESENT', 70]]);
    await enter(s.arun, sciPaper, s.b, [[s.zoya, 'PRESENT', 90]]);
  });

  test('the moderator sees every mark of the exam to review, with the paper and student', async () => {
    await move(examId, 'MODERATION');
    const rows = ok(await s.coordinator.get(`/exams/${examId}/marks`)).items as { subject: string; firstName: string; marks: number; maxMarks: number; id: string; section: string }[];
    expect(rows).toHaveLength(6);
    expect(rows.find((r) => r.firstName === 'Kiran' && r.subject === 'Mathematics')).toMatchObject({ subject: 'Mathematics', marks: 90, maxMarks: 100, section: 'A' });
  });

  test('marks can be listed for one paper only', async () => {
    await move(examId, 'MODERATION');
    const rows = ok(await s.coordinator.get(`/exams/${examId}/marks`).query({ paperId: sciPaper })).items;
    expect(rows).toHaveLength(3);
  });

  test('a teacher cannot read the moderation list', async () => {
    expect((await s.meera.get(`/exams/${examId}/marks`)).status).toBe(403);
  });

  test('a mark changed from the list is saved with its note', async () => {
    await move(examId, 'MODERATION');
    const rows = ok(await s.coordinator.get(`/exams/${examId}/marks`)).items as { id: string; firstName: string; subject: string }[];
    const id = rows.find((r) => r.firstName === 'Divya' && r.subject === 'Mathematics')!.id;
    ok(await s.coordinator.post(`/marks/${id}/moderate`).send({ status: 'PRESENT', marks: 75, note: 'Re-checked the script.' }));
    const after = ok(await s.coordinator.get(`/exams/${examId}/marks`)).items as { id: string; marks: number; note: string }[];
    expect(after.find((r) => r.id === id)).toMatchObject({ marks: 75, note: 'Re-checked the script.' });
  });

  test('ranks are not available until the exam reaches moderation', async () => {
    const res = await s.coordinator.get(`/exams/${examId}/ranks`).query({ classId: s.classId });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('NOT_READY');
  });

  test('ranks the class by percentage across all its papers, sharing a rank on a tie', async () => {
    // Kiran and Zoya both finish on 90%, Divya on 70%.
    await move(examId, 'MODERATION');
    const rows = ok(await s.coordinator.get(`/exams/${examId}/ranks`).query({ classId: s.classId })).items as { rank: number; firstName: string; percent: number }[];
    expect(rows.map((r) => [r.firstName, r.rank])).toEqual(expect.arrayContaining([['Kiran', 1], ['Zoya', 1], ['Divya', 3]]));
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r.firstName === 'Divya')!.percent).toBe(70);
  });

  test('an exempt paper is not counted as zero: the student is ranked on the papers they sat', async () => {
    await move(examId, 'MODERATION');
    const rows = ok(await s.coordinator.get(`/exams/${examId}/marks`)).items as { id: string; firstName: string; subject: string }[];
    ok(await s.coordinator.post(`/marks/${rows.find((r) => r.firstName === 'Kiran' && r.subject === 'Mathematics')!.id}/moderate`).send({ status: 'EXEMPT', note: 'Medical exemption.' }));
    const ranks = ok(await s.coordinator.get(`/exams/${examId}/ranks`).query({ classId: s.classId })).items as { firstName: string; rank: number; maxTotal: number; percent: number }[];
    expect(ranks.find((r) => r.firstName === 'Kiran')).toMatchObject({ rank: 1, maxTotal: 100, percent: 90 });
  });

  test('a teacher cannot read the rank list', async () => {
    await move(examId, 'MODERATION');
    expect((await s.meera.get(`/exams/${examId}/ranks`).query({ classId: s.classId })).status).toBe(403);
  });
});

describe('exam seating and admit cards', () => {
  let examId: string;
  let rooms: string[];
  const room = async (code: string, capacity: number, buildingId: string) =>
    ok(await s.admin.post('/rooms').send({ buildingId, code, name: `Room ${code}`, floor: 0, kind: 'CLASSROOM', capacity })).id as string;
  const seat = (ids: string[], c: Client = s.coordinator) => c.post(`/exams/${examId}/seating`).send({ roomIds: ids });
  const move = async (to: string) => ok(await s.coordinator.post(`/exams/${examId}/transitions`).send({ to }));

  beforeEach(async () => {
    examId = ok(await s.coordinator.post('/exams').send({ academicYearId: s.yearId, termId, name: 'Unit test 1', kind: 'UNIT', weightPct: 40 })).id as string;
    ok(await s.coordinator.post(`/exams/${examId}/papers`).send({ classSubjectId: mathCs, date: day(5), startsAt: '09:00', durationMin: 60, maxMarks: 100, passMarks: 33 }));
    const building = ok(await s.admin.post('/buildings').send({ code: 'MAIN', name: 'Main block', kind: 'ACADEMIC' })).id as string;
    rooms = [await room('R1', 2, building), await room('R2', 2, building)];
  });

  test('puts students into the rooms in order, section by section, within each room\'s capacity', async () => {
    ok(await seat(rooms));
    const rows = ok(await s.coordinator.get(`/exams/${examId}/seating`)).items as { room: string; seatNo: number; firstName: string }[];
    expect(rows.map((r) => [r.room, r.seatNo, r.firstName])).toEqual([['R1', 1, 'Divya'], ['R1', 2, 'Kiran'], ['R2', 1, 'Zoya']]);
  });

  test('refuses when the chosen rooms cannot seat everyone, saying by how many', async () => {
    const res = await seat([rooms[0]!]);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('NOT_ENOUGH_SEATS');
    expect(res.body.error.message).toContain('3');
  });

  test('doing it again replaces the earlier plan', async () => {
    ok(await seat(rooms));
    ok(await seat([rooms[1]!, rooms[0]!]));
    const rows = ok(await s.coordinator.get(`/exams/${examId}/seating`)).items as { room: string }[];
    expect(rows).toHaveLength(3);
    expect(await t.db.examSeat.count({ where: { examId } })).toBe(3);
  });

  test('cannot be changed once marks are being entered', async () => {
    ok(await seat(rooms));
    for (const to of ['SCHEDULED', 'IN_PROGRESS', 'MARKS_ENTRY']) await move(to);
    expect((await seat(rooms)).body.error.code).toBe('SEATING_CLOSED');
  });

  test('a teacher cannot plan or read the seating', async () => {
    expect((await seat(rooms, s.meera)).status).toBe(403);
    expect((await s.meera.get(`/exams/${examId}/seating`)).status).toBe(403);
  });

  describe('admit cards', () => {
    const pdf = async (query: object) => {
      const res = await s.coordinator.get(`/exams/${examId}/admit-cards`).query(query).buffer(true).parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (d: Buffer) => chunks.push(d));
        r.on('end', () => done(null, Buffer.concat(chunks)));
      });
      return res;
    };
    const textOf = (body: Buffer) => {
      let out = '';
      for (const m of body.toString('latin1').matchAll(/stream\r?\n([\s\S]*?)\nendstream/g)) {
        let inflated: string;
        try {
          inflated = inflateSync(Buffer.from(m[1]!, 'latin1')).toString('latin1');
        } catch {
          continue;
        }
        for (const op of inflated.matchAll(/\[([^\]]*)\]\s*TJ/g)) {
          for (const hex of op[1]!.matchAll(/<([0-9a-fA-F]+)>/g)) out += Buffer.from(hex[1]!, 'hex').toString('latin1');
          out += '\n';
        }
      }
      return out;
    };

    test('are not issued while the exam is still a draft', async () => {
      const res = await pdf({ classId: s.classId });
      expect(res.status).toBe(422);
    });

    test('carry the student, the papers with date and time, and the room and seat', async () => {
      ok(await seat(rooms));
      await move('SCHEDULED');
      const res = await pdf({ classId: s.classId });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      const text = textOf(res.body as Buffer);
      for (const expected of ['Admit card', 'Unit test 1', 'Kiran', 'Divya', 'Zoya', 'Mathematics', '09:00', 'R1']) expect(text).toContain(expected);
    });

    test('can be printed for one section', async () => {
      ok(await seat(rooms));
      await move('SCHEDULED');
      const text = textOf((await pdf({ classId: s.classId, sectionId: s.b })).body as Buffer);
      expect(text).toContain('Zoya');
      expect(text).not.toContain('Kiran');
    });

    test('say the room is still to be announced when no seating has been planned', async () => {
      await move('SCHEDULED');
      expect(textOf((await pdf({ classId: s.classId })).body as Buffer)).toContain('to be announced');
    });
  });
});
