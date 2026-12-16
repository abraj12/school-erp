import { startApp, type Ctx } from '../support/app.js';
import { buildSchool, type School } from '../support/school.js';

let t: Ctx;
let s: School;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
});

describe('what I teach', () => {
  test('a teacher is told their own classes and subjects', async () => {
    expect((await s.meera.get('/me/teaching')).body.items).toEqual([
      { sectionId: s.a, classId: s.classId, class: 'VII', section: 'A', subjectId: s.math, subject: 'Mathematics' },
    ]);
  });

  test('somebody who teaches nothing gets an empty list', async () => {
    expect((await s.principal.get('/me/teaching')).body.items).toEqual([]);
  });
});

describe('a teacher opening report cards to add remarks', () => {
  const list = (sectionId: string) => s.meera.get(`/report-cards?sectionId=${sectionId}&kind=ANNUAL`);
  beforeEach(async () => {
    for (const id of [s.kiran, s.zoya]) {
      await t.db.reportCard.create({ data: { enrollmentId: s.enrollment[id]!, kind: 'ANNUAL', snapshot: {} } });
    }
  });

  test('sees the cards of a section they teach', async () => {
    const res = await list(s.a);
    expect(res.status).toBe(200);
    expect(res.body.items.map((c: { student: string }) => c.student)).toEqual(['Kiran']);
  });

  test('and not those of a section they do not', async () => {
    expect((await list(s.b)).status).toBe(404);
  });

  test('the Vice Principal still sees any section', async () => {
    expect((await s.vp.get(`/report-cards?sectionId=${s.b}&kind=ANNUAL`)).body.items).toHaveLength(1);
  });
});
