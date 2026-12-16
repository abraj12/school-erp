/** A small working school for academic tests: a current year, two sections, two teachers, students and staff roles. */
import { signIn, PASSWORD, ORIGIN, type Ctx, type Client } from './app.js';

export function ok<T>(res: { status: number; body: T }): T {
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

export const day = (offset: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(Date.now() + offset * 86_400_000);
export const today = day(0);
export const weekdayOf = (date: string) => new Date(date).getUTCDay();

export interface School {
  admin: Client;
  vp: Client;
  principal: Client;
  coordinator: Client;
  /** Meera teaches Mathematics to VII A. */
  meera: Client;
  /** Arun teaches Science to VII B. */
  arun: Client;
  meeraId: string;
  arunId: string;
  yearId: string;
  classId: string;
  a: string;
  b: string;
  math: string;
  science: string;
  /** Kiran and Divya are in VII A; Zoya is in VII B. */
  kiran: string;
  divya: string;
  zoya: string;
  enrollment: Record<string, string>;
  /** Signs in as a parent with portal access to the given student. */
  parentOf(studentId: string, email: string): Promise<Client>;
  approve(process?: string): Promise<void>;
}

export async function buildSchool(t: Ctx): Promise<School> {
  await t.reset();
  await t.db.role.updateMany({ data: { mfaRequired: false } });
  await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
  await t.createUser('vp@school.test', ['VICE_PRINCIPAL']);
  await t.createUser('principal@school.test', ['PRINCIPAL']);
  await t.createUser('exams@school.test', ['EXAM_COORDINATOR']);
  const meeraUser = await t.createUser('meera@school.test', ['TEACHER']);
  const arunUser = await t.createUser('arun@school.test', ['TEACHER']);
  const [admin, vp, principal, coordinator, meera, arun] = [
    await signIn(t, 'admin@school.test'),
    await signIn(t, 'vp@school.test'),
    await signIn(t, 'principal@school.test'),
    await signIn(t, 'exams@school.test'),
    await signIn(t, 'meera@school.test'),
    await signIn(t, 'arun@school.test'),
  ];

  const yearId = ok(await admin.post('/academic-years').send({ name: 'current', startsOn: day(-120), endsOn: day(200) })).id as string;
  ok(await admin.put(`/academic-years/${yearId}/session-config`).send({ weeklyOff: [], leaveTreatment: 'EXCLUDED' }));
  const classId = ok(await admin.post('/classes').send({ name: 'VII', level: 7, stage: 'MIDDLE' })).id as string;
  const section = async (name: string) => ok(await admin.post('/sections').send({ academicYearId: yearId, classId, name, capacity: 40 })).id as string;
  const [a, b] = [await section('A'), await section('B')];
  const subject = async (code: string, name: string) => ok(await vp.post('/subjects').send({ code, name, kind: 'THEORY' })).id as string;
  const [math, science] = [await subject('MATH', 'Mathematics'), await subject('SCI', 'Science')];

  const departmentId = ok(await admin.post('/departments').send({ name: 'Academics', kind: 'ACADEMIC' })).id;
  const employee = async (userId: string, firstName: string) =>
    ok(await admin.post('/employees').send({ userId, firstName, departmentId, designation: 'TGT', category: 'TEACHING', employment: 'PERMANENT', joinedOn: day(-400) })).id as string;
  const [meeraId, arunId] = [await employee(meeraUser.id, 'Meera'), await employee(arunUser.id, 'Arun')];
  ok(await vp.post('/teaching-assignments').send({ employeeId: meeraId, sectionId: a, subjectId: math, validFrom: day(-60) }));
  ok(await vp.post('/teaching-assignments').send({ employeeId: arunId, sectionId: b, subjectId: science, validFrom: day(-60) }));

  const student = async (firstName: string, sectionId: string) => {
    const id = ok(await admin.post('/students').send({ firstName, admittedOn: day(-100) })).id as string;
    ok(await admin.post('/sections/allocations').send({ sectionId, studentIds: [id], joinedOn: day(-90) }));
    return id;
  };
  const [kiran, divya, zoya] = [await student('Kiran', a), await student('Divya', a), await student('Zoya', b)];
  const enrollment: Record<string, string> = {};
  for (const e of await t.db.enrollment.findMany()) enrollment[e.studentId] = e.id;

  return {
    admin, vp, principal, coordinator, meera, arun, meeraId, arunId, yearId, classId, a, b, math, science, kiran, divya, zoya, enrollment,
    async parentOf(studentId, email) {
      const g = ok(await admin.post(`/students/${studentId}/guardians`).send({ firstName: email.split('@')[0], email, relation: 'MOTHER', isPrimary: true }));
      t.mail.sent.length = 0;
      ok(await admin.post(`/students/${studentId}/guardians/${g.guardianId}/invite`));
      const token = /#token=([\w-]+)/.exec(t.mail.sent[0]!.text)![1]!;
      await t.http().post('/api/v1/auth/invite/accept').set('Origin', ORIGIN).send({ token, newPassword: PASSWORD });
      t.mail.sent.length = 0;
      return signIn(t, email);
    },
    async approve(process) {
      for (const r of (await principal.get('/me/approvals')).body.items as { id: string; process: string }[]) {
        if (process && r.process !== process) continue;
        ok(await principal.post(`/approval-requests/${r.id}/decisions`).send({ decision: 'APPROVE' }));
      }
    },
  };
}
