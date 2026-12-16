import { startApp, signIn, type Ctx, type Client } from '../support/app.js';

let t: Ctx;
let admin: Client;
let officer: Client;
let principal: Client;
let desk: Client;
let teacher: Client;
let yearId: string;
let classId: string;
let cycleId: string;

const day = (offset: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(Date.now() + offset * 86_400_000);
const today = day(0);

function ok<T>(res: { status: number; body: T }): T {
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  await t.reset();
  await t.db.role.updateMany({ data: { mfaRequired: false } });
  await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
  await t.createUser('officer@school.test', ['ADMISSION_OFFICER']);
  await t.createUser('principal@school.test', ['PRINCIPAL']);
  await t.createUser('desk@school.test', ['RECEPTIONIST']);
  await t.createUser('teacher@school.test', ['TEACHER']);
  admin = await signIn(t, 'admin@school.test');
  officer = await signIn(t, 'officer@school.test');
  principal = await signIn(t, 'principal@school.test');
  desk = await signIn(t, 'desk@school.test');
  teacher = await signIn(t, 'teacher@school.test');
  yearId = ok(await admin.post('/academic-years').send({ name: '2027-28', startsOn: day(100), endsOn: day(460) })).id;
  classId = ok(await admin.post('/classes').send({ name: 'I', level: 1, stage: 'PRIMARY' })).id;
  cycleId = ok(await admin.post('/admission-cycles').send({ academicYearId: yearId, name: 'Main intake', opensOn: day(-10), closesOn: day(30) })).id;
  ok(await admin.put(`/admission-cycles/${cycleId}/seats`).send({ seats: [{ classId, seats: 1 }] }));
});

const enquiry = (over: object = {}) => ({
  childName: 'Aarav Shah', classId, academicYearId: yearId,
  contactName: 'Neha Shah', contactPhone: '+919812345678', ...over,
});

describe('enquiries', () => {
  test('the front desk records a walk-in', async () => {
    const res = await desk.post('/enquiries').send({ ...enquiry(), source: 'WALK_IN' });
    expect(res.status).toBe(201);
    expect((await officer.get('/enquiries')).body.items).toEqual([
      expect.objectContaining({ childName: 'Aarav Shah', className: 'I', status: 'NEW', source: 'WALK_IN' }),
    ]);
  });

  test('the same phone, child and year attaches to the open enquiry instead of duplicating it', async () => {
    const a = ok(await desk.post('/enquiries').send({ ...enquiry(), source: 'WALK_IN' }));
    const b = ok(await desk.post('/enquiries').send({ ...enquiry({ childName: '  aarav shah ' }), source: 'PHONE' }));
    expect(b.id).toBe(a.id);
    expect(await t.db.enquiry.count()).toBe(1);
  });

  test('the same enquiry arriving twice at once is still one', async () => {
    const send = () => desk.post('/enquiries').send({ ...enquiry(), source: 'PHONE' });
    const [a, b] = await Promise.all([send(), send()]);
    expect(a.body.id).toBe(b.body.id);
    expect(await t.db.enquiry.count()).toBe(1);
  });

  test('after one is closed, the family can enquire again', async () => {
    const a = ok(await desk.post('/enquiries').send({ ...enquiry(), source: 'PHONE' }));
    ok(await officer.post(`/enquiries/${a.id}/transitions`).send({ to: 'CLOSED_LOST', lostReason: 'Moved city' }));
    const b = ok(await desk.post('/enquiries').send({ ...enquiry(), source: 'PHONE' }));
    expect(b.id).not.toBe(a.id);
  });

  test('closing as lost needs a reason', async () => {
    const a = ok(await desk.post('/enquiries').send({ ...enquiry(), source: 'PHONE' }));
    expect((await officer.post(`/enquiries/${a.id}/transitions`).send({ to: 'CLOSED_LOST' })).status).toBe(400);
  });

  test('a new enquiry cannot jump to a visit before anyone has made contact', async () => {
    const a = ok(await desk.post('/enquiries').send({ ...enquiry(), source: 'PHONE' }));
    expect((await officer.post(`/enquiries/${a.id}/transitions`).send({ to: 'VISIT_SCHEDULED' })).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('follow-up notes are kept in order', async () => {
    const a = ok(await desk.post('/enquiries').send({ ...enquiry(), source: 'PHONE' }));
    ok(await officer.post(`/enquiries/${a.id}/followups`).send({ dueOn: day(2), note: 'Call back about transport' }));
    expect((await officer.get(`/enquiries/${a.id}`)).body.followups).toEqual([
      expect.objectContaining({ dueOn: day(2), note: 'Call back about transport' }),
    ]);
  });

  test('a teacher cannot see enquiries, and the front desk cannot close them', async () => {
    const a = ok(await desk.post('/enquiries').send({ ...enquiry(), source: 'PHONE' }));
    expect((await teacher.get('/enquiries')).status).toBe(403);
    expect((await desk.post(`/enquiries/${a.id}/transitions`).send({ to: 'CONTACTED' })).status).toBe(403);
  });
});

describe('the public enquiry form', () => {
  const post = (body: object) => t.http().post('/api/v1/public/enquiries').send(body);

  test('creates a website enquiry and reveals nothing about it', async () => {
    const res = await post(enquiry());
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ received: true });
    expect((await t.db.enquiry.findFirstOrThrow()).source).toBe('WEBSITE');
  });

  test('a duplicate gets the identical answer', async () => {
    await post(enquiry());
    expect((await post(enquiry())).body).toEqual({ received: true });
  });

  test('a bot that fills the hidden field is told it succeeded and nothing is stored', async () => {
    expect((await post(enquiry({ company: 'SEO services' }))).status).toBe(202);
    expect(await t.db.enquiry.count()).toBe(0);
  });

  test('cannot set staff-only fields', async () => {
    await post(enquiry({ source: 'REFERRAL', status: 'APPLIED' }));
    expect(await t.db.enquiry.findFirstOrThrow()).toMatchObject({ source: 'WEBSITE', status: 'NEW' });
  });

  test('is rate limited per address', async () => {
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await post(enquiry({ childName: `Child ${i}` }))).status;
    expect(last).toBe(429);
  });

  test('offers only the classes and years a family can choose from', async () => {
    const res = await t.http().get('/api/v1/public/enquiry-options');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ classes: [{ id: classId, name: 'I' }], years: [{ id: yearId, name: '2027-28' }] });
  });
});

const applicant = (firstName = 'Aarav') => ({
  admissionCycleId: cycleId, classId,
  applicant: { firstName, lastName: 'Shah', dateOfBirth: '2021-06-10' },
  guardians: [{ firstName: 'Neha', lastName: 'Shah', phone: '+919812345678', relation: 'MOTHER' }],
});
const create = async (firstName = 'Aarav') => ok(await officer.post('/applications').send(applicant(firstName))).id as string;
const move = (c: Client, id: string, to: string, extra: object = {}) => c.post(`/applications/${id}/transitions`).send({ to, ...extra });
const underReview = async (firstName = 'Aarav') => {
  const id = await create(firstName);
  ok(await move(officer, id, 'SUBMITTED'));
  ok(await move(officer, id, 'UNDER_REVIEW'));
  return id;
};
const offered = async (firstName = 'Aarav') => {
  const id = await underReview(firstName);
  ok(await move(principal, id, 'OFFERED', { offerExpiresOn: day(7) }));
  return id;
};
const accepted = async () => {
  const id = await offered();
  ok(await move(officer, id, 'ACCEPTED'));
  return id;
};

describe('applications', () => {
  test('a new application is a draft with a generated number', async () => {
    const res = await officer.post('/applications').send(applicant());
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'DRAFT', applicationNo: expect.stringMatching(/^APP-\d{4}-00001$/) });
  });

  test('converting an enquiry carries the contact and class over and marks it applied', async () => {
    const e = ok(await desk.post('/enquiries').send({ ...enquiry(), source: 'WALK_IN' }));
    ok(await officer.post(`/enquiries/${e.id}/transitions`).send({ to: 'CONTACTED' }));
    const res = await officer.post(`/enquiries/${e.id}/convert`).send({ admissionCycleId: cycleId });
    expect(res.status).toBe(201);
    const app = (await officer.get(`/applications/${res.body.id}`)).body;
    expect(app).toMatchObject({ classId, applicant: { firstName: 'Aarav', lastName: 'Shah' }, guardians: [{ firstName: 'Neha', phone: '+919812345678' }] });
    expect((await officer.get(`/enquiries/${e.id}`)).body.status).toBe('APPLIED');
  });

  test('cannot be submitted after the cycle has closed', async () => {
    const id = await create();
    await t.db.admissionCycle.update({ where: { id: cycleId }, data: { opensOn: new Date(day(-40)), closesOn: new Date(day(-1)) } });
    expect((await move(officer, id, 'SUBMITTED')).body.error.code).toBe('CYCLE_CLOSED');
  });

  test.each(['UNDER_REVIEW', 'ACCEPTED', 'REJECTED'])('a draft cannot jump to %s', async (to) => {
    const id = await create();
    expect((await move(principal, id, to, { reason: 'because' })).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('REGISTERED cannot be reached through a plain transition', async () => {
    const id = await accepted();
    expect((await move(officer, id, 'REGISTERED')).status).toBe(400);
  });

  test('an officer cannot make an offer or reject', async () => {
    const id = await underReview();
    expect((await move(officer, id, 'OFFERED', { offerExpiresOn: day(7) })).status).toBe(403);
    expect((await move(officer, id, 'REJECTED', { reason: 'Under age' })).status).toBe(403);
  });

  test('a rejection needs a reason', async () => {
    const id = await underReview();
    expect((await move(principal, id, 'REJECTED')).body.error.code).toBe('REASON_REQUIRED');
  });

  test('an offer needs an expiry date that is not in the past', async () => {
    const id = await underReview();
    expect((await move(principal, id, 'OFFERED')).body.error.code).toBe('OFFER_EXPIRY_REQUIRED');
    expect((await move(principal, id, 'OFFERED', { offerExpiresOn: day(-1) })).body.error.code).toBe('OFFER_EXPIRY_REQUIRED');
  });

  test('tests and interviews are recorded on the application', async () => {
    const id = await underReview();
    ok(await officer.post(`/applications/${id}/assessments`).send({ kind: 'INTERVIEW', scheduledAt: `${day(3)}T10:00:00+05:30`, remarks: 'With both parents' }));
    expect((await officer.get(`/applications/${id}`)).body.assessments).toEqual([expect.objectContaining({ kind: 'INTERVIEW', remarks: 'With both parents' })]);
  });

  test('a teacher cannot see applications', async () => {
    expect((await teacher.get('/applications')).status).toBe(403);
  });
});

describe('seats', () => {
  test('the last seat can be offered once', async () => {
    await offered('Aarav');
    const second = await underReview('Ishaan');
    const res = await move(principal, second, 'OFFERED', { offerExpiresOn: day(7) });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SEATS_EXHAUSTED');
  });

  test('two offers for the last seat at the same moment: exactly one succeeds', async () => {
    const [a, b] = [await underReview('Aarav'), await underReview('Ishaan')];
    const codes = (await Promise.all([a, b].map((id) => move(principal, id, 'OFFERED', { offerExpiresOn: day(7) })))).map((r) => r.status).sort();
    expect(codes).toEqual([200, 409]);
  });

  test('the Principal can go over with a recorded reason', async () => {
    await offered('Aarav');
    const second = await underReview('Ishaan');
    const res = await move(principal, second, 'OFFERED', { offerExpiresOn: day(7), seatOverride: true, reason: 'Sibling of a current student' });
    expect(res.status).toBe(200);
  });

  test('going over needs the reason', async () => {
    await offered('Aarav');
    const second = await underReview('Ishaan');
    expect((await move(principal, second, 'OFFERED', { offerExpiresOn: day(7), seatOverride: true })).body.error.code).toBe('REASON_REQUIRED');
  });

  test('a withdrawn offer frees its seat', async () => {
    const first = await offered('Aarav');
    ok(await move(officer, first, 'WITHDRAWN', { reason: 'Chose another school' }));
    const second = await underReview('Ishaan');
    expect((await move(principal, second, 'OFFERED', { offerExpiresOn: day(7) })).status).toBe(200);
  });

  test('an offer past its expiry date frees its seat and cannot be accepted', async () => {
    const first = await offered('Aarav');
    await t.db.application.update({ where: { id: first }, data: { offerExpiresOn: new Date(day(-1)) } });
    expect((await officer.get(`/applications/${first}`)).body.status).toBe('EXPIRED');
    expect((await move(officer, first, 'ACCEPTED')).body.error.code).toBe('OFFER_EXPIRED');
    const second = await underReview('Ishaan');
    expect((await move(principal, second, 'OFFERED', { offerExpiresOn: day(7) })).status).toBe(200);
  });

  test('a class with no seats configured cannot receive offers', async () => {
    ok(await admin.put(`/admission-cycles/${cycleId}/seats`).send({ seats: [] }));
    const id = await underReview();
    expect((await move(principal, id, 'OFFERED', { offerExpiresOn: day(7) })).body.error.code).toBe('SEATS_EXHAUSTED');
  });

  test('the cycle shows how many seats are taken', async () => {
    await offered();
    expect((await officer.get('/admission-cycles')).body.items[0].seats).toEqual([{ classId, className: 'I', seats: 1, taken: 1 }]);
  });
});

describe('registering the student', () => {
  const consent = { method: 'PAPER_FORM', noticeVersion: '2027-v1' };
  const register = (id: string, body: object = { admittedOn: today, consent }) => officer.post(`/applications/${id}/register`).send(body);

  test('creates the student, the guardian link and the consent record in one step', async () => {
    const id = await accepted();
    const res = await register(id);
    expect(res.status).toBe(201);
    expect(res.body.admissionNo).toMatch(/^ADM-\d{4}-00001$/);
    const student = (await admin.get(`/students/${res.body.studentId}`)).body;
    expect(student).toMatchObject({
      firstName: 'Aarav', lastName: 'Shah', dateOfBirth: '2021-06-10',
      guardians: [expect.objectContaining({ firstName: 'Neha', phone: '+919812345678', relation: 'MOTHER', isPrimary: true })],
    });
    expect(await t.db.consent.count({ where: { noticeVersion: '2027-v1', method: 'PAPER_FORM' } })).toBe(1);
    expect((await officer.get(`/applications/${id}`)).body).toMatchObject({ status: 'REGISTERED', studentId: res.body.studentId });
  });

  test('is refused without guardian consent', async () => {
    const id = await accepted();
    expect((await register(id, { admittedOn: today })).status).toBe(400);
    expect(await t.db.student.count()).toBe(0);
  });

  test('is refused until the application is accepted', async () => {
    const id = await offered();
    expect((await register(id)).body.error.code).toBe('NOT_ACCEPTED');
  });

  test('is refused while a required document is unverified, and names it', async () => {
    const type = ok(await admin.post('/document-types').send({ key: 'BIRTH_CERTIFICATE', name: 'Birth certificate', appliesTo: 'STUDENT', required: true }));
    const id = await accepted();
    const res = await register(id);
    expect(res.body.error.code).toBe('DOCUMENTS_OUTSTANDING');
    expect(res.body.error.message).toContain('Birth certificate');
    ok(await officer.put(`/applications/${id}/documents/${type.id}`).send({ verification: 'VERIFIED' }));
    expect((await register(id)).status).toBe(201);
  });

  test('a rejected document does not count', async () => {
    const type = ok(await admin.post('/document-types').send({ key: 'BIRTH_CERTIFICATE', name: 'Birth certificate', appliesTo: 'STUDENT', required: true }));
    const id = await accepted();
    ok(await officer.put(`/applications/${id}/documents/${type.id}`).send({ verification: 'REJECTED' }));
    expect((await register(id)).body.error.code).toBe('DOCUMENTS_OUTSTANDING');
  });

  test('pressing the button twice makes one student', async () => {
    const id = await accepted();
    const codes = (await Promise.all([register(id), register(id)])).map((r) => r.status).sort();
    expect(codes).toEqual([201, 422]);
    expect(await t.db.student.count()).toBe(1);
  });

  test('a sibling is linked to the existing guardian when the officer confirms the match', async () => {
    const elder = ok(await admin.post('/students').send({ firstName: 'Diya', admittedOn: today })).id;
    const g = ok(await admin.post(`/students/${elder}/guardians`).send({ firstName: 'Neha', phone: '+919812345678', relation: 'MOTHER' }));
    const id = await accepted();
    expect((await officer.get(`/applications/${id}`)).body.guardianMatches).toEqual([
      { index: 0, guardianId: g.guardianId, name: 'Neha' },
    ]);
    const res = ok(await register(id, { admittedOn: today, consent, linkGuardians: [{ index: 0, guardianId: g.guardianId }] }));
    expect(await t.db.guardian.count()).toBe(1);
    expect((await admin.get(`/students/${res.studentId}`)).body.siblings).toEqual([expect.objectContaining({ id: elder })]);
  });

  test('a failure part way leaves no person, student or consent behind', async () => {
    const id = await accepted();
    const before = await t.db.person.count();
    const res = await register(id, { admittedOn: today, consent, linkGuardians: [{ index: 0, guardianId: '00000000-0000-7000-8000-000000000000' }] });
    expect(res.status).toBe(404);
    expect(await t.db.person.count()).toBe(before);
    expect(await t.db.student.count()).toBe(0);
    expect(await t.db.consent.count()).toBe(0);
  });
});
