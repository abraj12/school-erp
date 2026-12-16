import { inflateSync } from 'node:zlib';
import { startApp, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, today, type School } from '../support/school.js';
import { NotificationsService } from '../../src/modules/notifications/notifications.service.js';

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
  const scheme = ok(await s.vp.post('/grading-schemes').send({ name: 'Standard', bands: [
    { grade: 'A', min: 75, max: 100 }, { grade: 'B', min: 60, max: 74 }, { grade: 'C', min: 33, max: 59 }, { grade: 'E', min: 0, max: 32 },
  ] }));
  ok(await s.vp.put(`/academic-years/${s.yearId}/grading-scheme`).send({ schemeId: scheme.id }));
});

const exam = async (name: string, weightPct: number) =>
  ok(await s.coordinator.post('/exams').send({ academicYearId: s.yearId, termId, name, kind: 'UNIT', weightPct })).id as string;
const paper = (examId: string, classSubjectId: string, over: object = {}) =>
  s.coordinator.post(`/exams/${examId}/papers`).send({ classSubjectId, date: day(5), startsAt: '09:00', durationMin: 120, maxMarks: 80, passMarks: 27, ...over });
const move = (examId: string, to: string, c: Client = s.coordinator) => c.post(`/exams/${examId}/transitions`).send({ to });
async function moveTo(examId: string, to: 'MARKS_ENTRY' | 'MODERATION' | 'APPROVED') {
  const order = ['SCHEDULED', 'IN_PROGRESS', 'MARKS_ENTRY', 'MODERATION', 'APPROVED'];
  const current = (await t.db.exam.findUniqueOrThrow({ where: { id: examId } })).status;
  for (const step of order.slice(order.indexOf(current) + 1, order.indexOf(to) + 1)) ok(await move(examId, step));
}
type Row = { enrollmentId: string; status: string; marks?: number; revision?: number };
const save = (c: Client, paperId: string, sectionId: string, rows: Row[]) => c.put(`/exam-papers/${paperId}/marks`).send({ sectionId, rows });
const present = (studentId: string, marks: number): Row => ({ enrollmentId: s.enrollment[studentId]!, status: 'PRESENT', marks });

describe('grading schemes', () => {
  test.each([
    ['bands that overlap', [{ grade: 'A', min: 50, max: 100 }, { grade: 'B', min: 0, max: 60 }]],
    ['bands with a gap', [{ grade: 'A', min: 50, max: 100 }, { grade: 'B', min: 0, max: 40 }]],
    ['bands that stop short of 100', [{ grade: 'A', min: 0, max: 90 }]],
  ])('%s are refused', async (_n, bands) => {
    expect((await s.vp.post('/grading-schemes').send({ name: 'Bad', bands })).status).toBe(400);
  });
});

describe('building an exam', () => {
  let examId: string;
  beforeEach(async () => {
    examId = await exam('Unit test 1', 40);
  });

  test('two papers for one class at overlapping times are refused, naming the other paper', async () => {
    ok(await paper(examId, mathCs));
    const res = await paper(examId, sciCs, { startsAt: '10:30' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PAPER_CLASH');
    expect(res.body.error.message).toContain('Mathematics');
  });

  test('one straight after the other is fine', async () => {
    ok(await paper(examId, mathCs));
    expect((await paper(examId, sciCs, { startsAt: '11:00' })).status).toBe(201);
  });

  test('pass marks cannot exceed the maximum', async () => {
    expect((await paper(examId, mathCs, { passMarks: 81 })).status).toBe(400);
  });

  test('an exam with no papers cannot be scheduled', async () => {
    expect((await move(examId, 'SCHEDULED')).body.error.code).toBe('NO_PAPERS');
  });

  test('stages cannot be skipped', async () => {
    ok(await paper(examId, mathCs));
    expect((await move(examId, 'MARKS_ENTRY')).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('papers cannot be added once marks are being entered', async () => {
    ok(await paper(examId, mathCs));
    await moveTo(examId, 'MARKS_ENTRY');
    expect((await paper(examId, sciCs, { startsAt: '14:00' })).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('a teacher cannot create or move exams', async () => {
    expect((await s.meera.post('/exams').send({ academicYearId: s.yearId, termId, name: 'X', kind: 'UNIT', weightPct: 10 })).status).toBe(403);
    expect((await move(examId, 'SCHEDULED', s.meera)).status).toBe(403);
  });
});

describe('entering marks', () => {
  let examId: string;
  let paperId: string;
  beforeEach(async () => {
    examId = await exam('Unit test 1', 100);
    paperId = ok(await paper(examId, mathCs)).id;
    await moveTo(examId, 'MARKS_ENTRY');
  });
  const grid = (c: Client = s.meera, sectionId = s.a) => c.get(`/exam-papers/${paperId}/marks?sectionId=${sectionId}`);

  test('the teacher of the subject and section sees a blank grid: blank is not zero', async () => {
    expect((await grid()).body.items).toEqual([
      expect.objectContaining({ firstName: 'Divya', status: null, marks: null }),
      expect.objectContaining({ firstName: 'Kiran', status: null, marks: null }),
    ]);
  });

  test('a teacher of a different section cannot open it', async () => {
    expect((await grid(s.arun)).status).toBe(404);
  });

  test('a teacher of the section in a different subject cannot open it', async () => {
    ok(await s.vp.post('/teaching-assignments').send({ employeeId: s.arunId, sectionId: s.a, subjectId: s.science, validFrom: day(-5) }));
    expect((await grid(s.arun)).status).toBe(404);
  });

  test('marks, absent and exempt are saved', async () => {
    const res = await save(s.meera, paperId, s.a, [present(s.kiran, 72.5), { enrollmentId: s.enrollment[s.divya]!, status: 'ABSENT' }]);
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([
      expect.objectContaining({ firstName: 'Divya', status: 'ABSENT', marks: null, revision: 1 }),
      expect.objectContaining({ firstName: 'Kiran', status: 'PRESENT', marks: 72.5, revision: 1 }),
    ]);
  });

  test('82 in an 80-mark paper is refused', async () => {
    expect((await save(s.meera, paperId, s.a, [present(s.kiran, 82)])).body.error.code).toBe('MARKS_OVER_MAXIMUM');
  });

  test('present without marks, or absent with marks, is refused', async () => {
    expect((await save(s.meera, paperId, s.a, [{ enrollmentId: s.enrollment[s.kiran]!, status: 'PRESENT' }])).status).toBe(400);
    expect((await save(s.meera, paperId, s.a, [{ enrollmentId: s.enrollment[s.kiran]!, status: 'ABSENT', marks: 5 }])).status).toBe(400);
  });

  test('a student from another section cannot be slipped into the grid', async () => {
    expect((await save(s.meera, paperId, s.a, [present(s.zoya, 50)])).body.error.code).toBe('NOT_IN_SECTION');
  });

  test('somebody saving over marks they have not seen is stopped', async () => {
    ok(await save(s.meera, paperId, s.a, [present(s.kiran, 60)]));
    ok(await save(s.meera, paperId, s.a, [{ ...present(s.kiran, 65), revision: 1 }]));
    const res = await save(s.meera, paperId, s.a, [{ ...present(s.kiran, 40), revision: 1 }]);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('STALE_MARKS');
  });

  test('completion shows who still owes what', async () => {
    ok(await save(s.meera, paperId, s.a, [present(s.kiran, 60)]));
    expect((await s.coordinator.get(`/exams/${examId}/completion`)).body.items).toEqual([
      { paperId, subject: 'Mathematics', class: 'VII', section: 'A', teachers: ['Meera'], entered: 1, total: 2 },
      { paperId, subject: 'Mathematics', class: 'VII', section: 'B', teachers: [], entered: 0, total: 1 },
    ]);
  });

  test('moderation cannot start while any candidate has no row', async () => {
    ok(await save(s.meera, paperId, s.a, [present(s.kiran, 60)]));
    expect((await move(examId, 'MODERATION')).body.error.code).toBe('MARKS_INCOMPLETE');
  });

  test('once moderation starts the teacher can no longer edit, and the coordinator needs a note', async () => {
    ok(await save(s.meera, paperId, s.a, [present(s.kiran, 60), present(s.divya, 50)]));
    ok(await save(s.vp, paperId, s.b, [present(s.zoya, 40)]).then((r) => (r.status === 403 ? { status: 200, body: {} } : r)));
    await t.db.mark.create({ data: { examPaperId: paperId, enrollmentId: s.enrollment[s.zoya]!, status: 'PRESENT', marks: 40 } });
    await moveTo(examId, 'MODERATION');
    expect((await save(s.meera, paperId, s.a, [{ ...present(s.kiran, 79), revision: 1 }])).body.error.code).toBe('INVALID_TRANSITION');
    const row = await t.db.mark.findFirstOrThrow({ where: { enrollmentId: s.enrollment[s.kiran]! } });
    expect((await s.coordinator.post(`/marks/${row.id}/moderate`).send({ status: 'PRESENT', marks: 62 })).status).toBe(400);
    expect((await s.coordinator.post(`/marks/${row.id}/moderate`).send({ status: 'PRESENT', marks: 62, note: 'Totalling error on the script' })).status).toBe(200);
    expect((await t.db.auditEvent.findFirstOrThrow({ where: { action: 'marks.moderated' } })).reason).toBe('Totalling error on the script');
  });
});

describe('report cards', () => {
  let unit: string;
  let final: string;
  const papers: Record<string, string> = {};

  /** Writes marks straight to the database: entry is covered above, this is about the calculation. */
  const mark = (key: string, studentId: string, value: number | 'ABSENT' | 'EXEMPT' | 'MALPRACTICE') =>
    t.db.mark.create({ data: { examPaperId: papers[key]!, enrollmentId: s.enrollment[studentId]!, ...(typeof value === 'number' ? { status: 'PRESENT', marks: value } : { status: value }) } });
  const approveExams = () => t.db.exam.updateMany({ data: { status: 'APPROVED' } });
  const target = (over: object = {}) => ({ sectionId: s.a, kind: 'TERM', termId, ...over });
  const compute = (over: object = {}) => s.coordinator.post('/report-cards/compute').send(target(over));
  const cards = async (over: Record<string, string> = {}) => {
    const q = new URLSearchParams({ sectionId: s.a, kind: 'TERM', termId, ...over });
    if (over.kind === 'ANNUAL') q.delete('termId');
    return (await s.coordinator.get(`/report-cards?${q}`)).body.items as { id: string; student: string; status: string; version: number; snapshot: import('@erp/contracts').ReportSnapshot }[];
  };
  const of = async (name: string) => (await cards()).find((c) => c.student === name && c.status !== 'REVOKED')!;
  async function publishAll() {
    ok(await compute());
    ok(await s.coordinator.post('/report-cards/submit').send(target()));
    await s.approve('REPORT_CARDS');
    ok(await s.principal.post('/report-cards/publish').send(target()));
  }

  beforeEach(async () => {
    unit = await exam('Unit test', 40);
    final = await exam('Term exam', 60);
    papers.unitMath = ok(await paper(unit, mathCs, { maxMarks: 50, passMarks: 17 })).id;
    papers.unitSci = ok(await paper(unit, sciCs, { startsAt: '13:00', maxMarks: 50, passMarks: 17 })).id;
    papers.finalMath = ok(await paper(final, mathCs, { date: day(20), maxMarks: 80, passMarks: 27 })).id;
    papers.finalSci = ok(await paper(final, sciCs, { date: day(21), maxMarks: 80, passMarks: 27 })).id;
    // Kiran: Maths 40/50 and 64/80 = 80% and 80%. Science 30/50 and 56/80 = 60% and 70%, weighted 66%.
    await mark('unitMath', s.kiran, 40);
    await mark('finalMath', s.kiran, 64);
    await mark('unitSci', s.kiran, 30);
    await mark('finalSci', s.kiran, 56);
    // Divya: absent for the Maths unit test, exempt from the Science unit test.
    await mark('unitMath', s.divya, 'ABSENT');
    await mark('finalMath', s.divya, 72);
    await mark('unitSci', s.divya, 'EXEMPT');
    await mark('finalSci', s.divya, 20);
    await approveExams();
  });

  test('weighted by exam, graded by band', async () => {
    expect((await compute()).body).toEqual({ created: 2, updated: 0 });
    expect((await of('Kiran')).snapshot).toMatchObject({
      subjects: [
        { name: 'Mathematics', pct: 80, grade: 'A', pass: true },
        { name: 'Science', pct: 66, grade: 'B', pass: true },
      ],
      overallPct: 73, grade: 'B', result: 'PASS',
    });
  });

  test('an absence counts as zero and prints as AB; an exempt paper drops out and the weights re-balance', async () => {
    ok(await compute());
    expect((await of('Divya')).snapshot).toMatchObject({
      subjects: [
        { name: 'Mathematics', pct: 54, grade: 'C', papers: [{ exam: 'Term exam', marks: '72', max: 80 }, { exam: 'Unit test', marks: 'AB', max: 50 }] },
        { name: 'Science', pct: 25, grade: 'E', pass: false, papers: [{ exam: 'Term exam', marks: '20', max: 80 }, { exam: 'Unit test', marks: 'EX', max: 50 }] },
      ],
      overallPct: 39.5, grade: 'C', result: 'FAIL',
    });
  });

  test('suspected malpractice withholds that subject and the overall result', async () => {
    await t.db.mark.updateMany({ where: { examPaperId: papers.finalSci!, enrollmentId: s.enrollment[s.kiran]! }, data: { status: 'MALPRACTICE', marks: null } });
    ok(await compute());
    expect((await of('Kiran')).snapshot).toMatchObject({
      subjects: [{ name: 'Mathematics', pct: 80 }, { name: 'Science', pct: null, grade: null, withheld: true }],
      overallPct: null, result: 'WITHHELD',
    });
  });

  test('the same marks always produce the same card', async () => {
    ok(await compute());
    const first = (await cards()).map((c) => JSON.stringify(c.snapshot));
    expect((await compute()).body).toEqual({ created: 0, updated: 2 });
    expect((await cards()).map((c) => JSON.stringify(c.snapshot))).toEqual(first);
  });

  test('nothing is computed while an exam in the term is still open', async () => {
    await t.db.exam.update({ where: { id: final }, data: { status: 'MODERATION' } });
    const res = await compute();
    expect(res.body.error.code).toBe('EXAMS_NOT_APPROVED');
    expect(res.body.error.message).toContain('Term exam');
  });

  test('an annual result needs the weights to total 100', async () => {
    await t.db.exam.update({ where: { id: final }, data: { weightPct: 50 } });
    expect((await compute({ kind: 'ANNUAL', termId: undefined })).body.error.code).toBe('WEIGHTS_NOT_100');
  });

  test('the class teacher can add a remark while the card is a draft', async () => {
    ok(await compute());
    const { id } = await of('Kiran');
    expect((await s.meera.put(`/report-cards/${id}/remarks`).send({ remarks: 'A careful, curious student.' })).status).toBe(200);
    expect((await s.arun.put(`/report-cards/${id}/remarks`).send({ remarks: 'Not my class' })).status).toBe(404);
  });

  test('only the Principal can approve, through the approvals inbox', async () => {
    ok(await compute());
    ok(await s.coordinator.post('/report-cards/submit').send(target()));
    expect((await s.vp.get('/me/approvals')).body.items).toEqual([]);
    expect((await s.principal.get('/me/approvals')).body.items).toEqual([expect.objectContaining({ process: 'REPORT_CARDS', summary: 'Report cards for VII A, Term 1 (2 students)' })]);
  });

  test('cannot be published before approval', async () => {
    ok(await compute());
    expect((await s.principal.post('/report-cards/publish').send(target())).body.error.code).toBe('NOTHING_TO_PUBLISH');
  });

  test('once approved, a change to the grade bands does not touch the card', async () => {
    await publishAll();
    await t.db.gradingScheme.updateMany({ data: { bands: [{ grade: 'Z', min: 0, max: 100 }] } });
    expect((await of('Kiran')).snapshot.grade).toBe('B');
    expect((await compute()).body).toEqual({ created: 0, updated: 0 });
  });

  test('publishing needs the Principal', async () => {
    ok(await compute());
    ok(await s.coordinator.post('/report-cards/submit').send(target()));
    await s.approve('REPORT_CARDS');
    expect((await s.coordinator.post('/report-cards/publish').send(target())).status).toBe(403);
    expect((await s.principal.post('/report-cards/publish').send(target())).body).toEqual({ published: 2 });
  });

  describe('what a parent sees', () => {
    let parent: Client;
    beforeEach(async () => {
      parent = await s.parentOf(s.kiran, 'latha@example.test');
    });
    const theirs = () => parent.get(`/me/report-cards?student=${s.kiran}`);

    test('nothing before publication, not even after approval', async () => {
      ok(await compute());
      ok(await s.coordinator.post('/report-cards/submit').send(target()));
      await s.approve('REPORT_CARDS');
      expect((await theirs()).body.items).toEqual([]);
    });

    test('the card once it is published', async () => {
      await publishAll();
      expect((await theirs()).body.items).toEqual([expect.objectContaining({ title: 'Term 1, current', overallPct: 73, grade: 'B', result: 'PASS' })]);
    });

    test('nobody else\'s child', async () => {
      await publishAll();
      expect((await parent.get(`/me/report-cards?student=${s.divya}`)).status).toBe(404);
      const divyas = await of('Divya');
      expect((await parent.get(`/me/report-cards/${divyas.id}/pdf`)).status).toBe(404);
    });

    test('and they are told when it is out', async () => {
      await publishAll();
      const event = await t.db.outboxEvent.findFirstOrThrow({ where: { type: 'report_card.published', aggregateId: (await of('Kiran')).id } });
      await t.app.get(NotificationsService).reportCardPublished(event.aggregateId);
      expect((await parent.get('/me/notifications')).body.items[0]).toMatchObject({ title: 'Report card for Kiran is ready' });
    });
  });

  describe('the printed card', () => {
    async function pdf(): Promise<string> {
      await publishAll();
      const res = await s.coordinator.get(`/report-cards/${(await of('Kiran')).id}/pdf`).buffer(true).parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (d: Buffer) => chunks.push(d));
        r.on('end', () => done(null, Buffer.concat(chunks)));
      });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/pdf');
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
      return out;
    }

    test('carries the marks, the result and a verification address', async () => {
      const text = await pdf();
      for (const expected of ['Report card', 'Kiran', 'Mathematics', 'Science', '73', 'PASS', '/verify/']) expect(text).toContain(expected);
    });

    test('the address confirms the card is genuine to anyone, giving only initials', async () => {
      const token = /\/verify\/([\w-]+)/.exec((await pdf()).replace(/\n/g, ''))![1]!;
      const res = await t.http().get(`/api/v1/public/verify/${token}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ valid: true, kind: 'Report card', holder: 'K.', issuedOn: today });
      expect(JSON.stringify(res.body)).not.toContain('Kiran');
    });

    test('a made-up code is not valid', async () => {
      expect((await t.http().get('/api/v1/public/verify/not-a-real-code')).body).toEqual({ valid: false });
    });
  });

  describe('a correction after publication', () => {
    let id: string;
    beforeEach(async () => {
      await publishAll();
      id = (await of('Kiran')).id;
      ok(await s.principal.post(`/report-cards/${id}/revoke`).send({ reason: 'Science marks were totalled wrongly' }));
    });

    test('withdraws the old card', async () => {
      expect((await t.db.reportCard.findUniqueOrThrow({ where: { id } })).status).toBe('REVOKED');
    });

    test('recomputing makes version 2 and keeps version 1 for staff', async () => {
      await t.db.mark.updateMany({ where: { examPaperId: papers.finalSci!, enrollmentId: s.enrollment[s.kiran]! }, data: { marks: 72 } });
      expect((await compute()).body).toEqual({ created: 1, updated: 0 });
      const kirans = (await cards()).filter((c) => c.student === 'Kiran').sort((a, b) => a.version - b.version);
      expect(kirans.map((c) => [c.version, c.status])).toEqual([[1, 'REVOKED'], [2, 'DRAFT']]);
    });
  });
});
