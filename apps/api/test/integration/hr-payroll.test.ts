import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let hr: Client;
let accountant: Client;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  await t.createUser('hr@school.test', ['HR_MANAGER']);
  await t.createUser('accounts@school.test', ['ACCOUNTANT']);
  [hr, accountant] = [await signIn(t, 'hr@school.test'), await signIn(t, 'accounts@school.test')];
});

/** The last completed calendar month, as YYYY-MM, and helpers for dates inside it. */
const now = new Date(`${day(0)}T00:00:00Z`);
const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
const month = first.toISOString().slice(0, 7);
const daysIn = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)).getUTCDate();
const on = (d: number) => `${month}-${String(d).padStart(2, '0')}`;

describe('staff attendance', () => {
  const mark = (status: string, date = on(10), c = hr) => c.put('/staff-attendance').send({ date, records: [{ employeeId: s.meeraId, status }] });

  test('HR records a day and sees it', async () => {
    expect((await mark('ABSENT')).status).toBe(200);
    expect((await hr.get(`/staff-attendance?date=${on(10)}`)).body.items).toContainEqual(expect.objectContaining({ employeeId: s.meeraId, status: 'ABSENT' }));
  });

  test('a day in the future is refused', async () => {
    expect((await mark('PRESENT', day(2))).body.error.code).toBe('DATE_IN_FUTURE');
  });

  test('a teacher cannot record staff attendance', async () => {
    expect((await mark('PRESENT', on(10), s.meera)).status).toBe(403);
  });

  test('once the month is locked nothing in it changes', async () => {
    ok(await hr.post('/staff-month-locks').send({ month }));
    expect((await mark('PRESENT')).body.error.code).toBe('MONTH_LOCKED');
  });

  test('a month that has not ended cannot be locked', async () => {
    expect((await hr.post('/staff-month-locks').send({ month: day(0).slice(0, 7) })).body.error.code).toBe('MONTH_NOT_OVER');
  });

  test('HR cannot record their own attendance, which decides their own pay', async () => {
    const user = await t.db.user.findFirstOrThrow({ where: { loginIdentifier: 'hr@school.test' } });
    const dept = await t.db.department.findFirstOrThrow();
    const own = await t.db.employee.create({ data: { personId: user.personId, employeeCode: 'EMP-HR', departmentId: dept.id, designation: 'HR', category: 'NON_TEACHING', employment: 'PERMANENT', joinedOn: new Date(day(-500)) } });
    const res = await hr.put('/staff-attendance').send({ date: on(10), records: [{ employeeId: own.id, status: 'PRESENT' }] });
    expect(res.body.error.code).toBe('SELF_APPROVAL');
  });

  test('a day of approved leave is not overwritten from the register', async () => {
    await t.db.staffAttendance.create({ data: { employeeId: s.meeraId, date: new Date(on(10)), status: 'ON_LEAVE', source: 'LEAVE' } });
    expect((await mark('PRESENT')).body.error.code).toBe('ON_APPROVED_LEAVE');
  });

  describe('asking for a correction', () => {
    const ask = () => s.meera.post('/me/regularisations').send({ date: on(10), requested: 'ON_DUTY', reason: 'I was at the district science fair' });
    beforeEach(async () => {
      ok(await mark('ABSENT'));
    });

    test('takes effect only when HR approves it', async () => {
      const { id } = ok(await ask());
      expect((await s.meera.get(`/me/staff-attendance?month=${month}`)).body.items).toEqual([{ date: on(10), status: 'ABSENT' }]);
      expect((await hr.post(`/staff-regularisations/${id}/decision`).send({ approve: true })).status).toBe(200);
      expect((await s.meera.get(`/me/staff-attendance?month=${month}`)).body.items).toEqual([{ date: on(10), status: 'ON_DUTY' }]);
    });

    test('a refusal leaves the day as it was', async () => {
      const { id } = ok(await ask());
      ok(await hr.post(`/staff-regularisations/${id}/decision`).send({ approve: false }));
      expect((await s.meera.get(`/me/staff-attendance?month=${month}`)).body.items[0].status).toBe('ABSENT');
    });

    test('somebody who is not on the staff list cannot ask', async () => {
      expect((await accountant.post('/me/regularisations').send({ date: on(10), requested: 'PRESENT', reason: 'x y z' })).status).toBe(404);
    });
  });
});

describe('staff leave', () => {
  let casual: string;
  // A Monday with the next 17 days inside this calendar year, whatever today is: balances are per year.
  const offset = (() => {
    const fits = (o: number) => new Date(day(o)).getUTCDay() === 1 && day(o).slice(0, 4) === day(0).slice(0, 4) && day(o + 16).slice(0, 4) === day(0).slice(0, 4);
    for (let o = 7; o < 30; o++) if (fits(o)) return o;
    for (let o = -17; ; o--) if (fits(o)) return o;
  })();
  const ask = (days: number, over: object = {}, c: Client = s.meera) =>
    c.post('/me/leave-requests').send({ leaveTypeId: casual, fromDate: day(offset), toDate: day(offset + days - 1), reason: 'Family wedding', ...over });
  const decide = (id: string, approve = true, c: Client = hr) => c.post(`/staff-leave-requests/${id}/decision`).send({ approve });
  beforeEach(async () => {
    casual = ok(await hr.post('/leave-types').send({ code: 'CL', name: 'Casual leave', paid: true, annualQuota: 5 })).id;
  });
  const balance = async () => (await s.meera.get('/me/leave')).body.balances.find((b: { code: string }) => b.code === 'CL').remaining;

  test('a person sees their allowance', async () => {
    expect(await balance()).toBe(5);
  });

  test('asking does not use any of it; approval does', async () => {
    const { id, days } = ok(await ask(3));
    expect(days).toBe(3);
    expect(await balance()).toBe(5);
    expect((await decide(id)).status).toBe(200);
    expect(await balance()).toBe(2);
  });

  test('approved days appear in staff attendance as leave', async () => {
    const { id } = ok(await ask(2));
    ok(await decide(id));
    expect(await t.db.staffAttendance.count({ where: { employeeId: s.meeraId, status: 'ON_LEAVE', source: 'LEAVE' } })).toBe(2);
  });

  test('a Sunday is not counted', async () => {
    expect(ok(await ask(7)).days).toBe(6);
  });

  test('half a day is half a day', async () => {
    expect(ok(await ask(1, { halfDay: true })).days).toBe(0.5);
  });

  test('more than the allowance cannot be approved', async () => {
    const { id } = ok(await ask(6));
    expect((await decide(id)).body.error.code).toBe('LEAVE_BALANCE');
  });

  test('two requests approved at the same moment cannot spend the same days', async () => {
    const a = ok(await ask(3));
    const b = ok(await s.meera.post('/me/leave-requests').send({ leaveTypeId: casual, fromDate: day(offset + 14), toDate: day(offset + 16), reason: 'House move' }));
    const results = await Promise.all([decide(a.id), decide(b.id)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
    expect(await balance()).toBe(2);
  });

  test('dates that overlap leave already asked for are refused', async () => {
    ok(await ask(3));
    expect((await ask(2)).body.error.code).toBe('LEAVE_OVERLAP');
  });

  test('a request cannot be decided twice', async () => {
    const { id } = ok(await ask(1));
    ok(await decide(id, false));
    expect((await decide(id)).body.error.code).toBe('ALREADY_DECIDED');
  });

  test('HR cannot approve their own leave', async () => {
    const user = await t.db.user.findFirstOrThrow({ where: { loginIdentifier: 'hr@school.test' } });
    const dept = await t.db.department.findFirstOrThrow();
    await t.db.employee.create({ data: { personId: user.personId, employeeCode: 'EMP-HR', departmentId: dept.id, designation: 'HR', category: 'NON_TEACHING', employment: 'PERMANENT', joinedOn: new Date(day(-500)) } });
    const { id } = ok(await ask(1, {}, hr));
    expect((await decide(id)).body.error.code).toBe('SELF_APPROVAL');
  });
});

describe('duty roster', () => {
  const duty = (from: string, to: string, employeeId = s.meeraId) =>
    s.vp.post('/duties').send({ employeeId, duty: 'GATE', startsAt: `${day(3)}T${from}:00+05:30`, endsAt: `${day(3)}T${to}:00+05:30`, location: 'Main gate' });

  test('a person sees the duties they have been given', async () => {
    ok(await duty('07:30', '08:30'));
    expect((await s.meera.get('/me/duties')).body.items).toEqual([expect.objectContaining({ duty: 'GATE', location: 'Main gate' })]);
    expect((await s.arun.get('/me/duties')).body.items).toEqual([]);
  });

  test('nobody is in two places at once', async () => {
    ok(await duty('07:30', '08:30'));
    expect((await duty('08:00', '09:00')).body.error.code).toBe('DUTY_CLASH');
    expect((await duty('08:30', '09:00')).status).toBe(201);
  });
});

describe('recruitment', () => {
  let id: string;
  const to = (status: string) => hr.post(`/job-applications/${id}/transitions`).send({ to: status });
  const hire = () => hr.post(`/job-applications/${id}/hire`).send({ designation: 'PGT Physics', category: 'TEACHING', employment: 'PROBATION', joinedOn: day(5) });
  const checks = () => hr.put(`/job-applications/${id}/checks`).send({ policeVerified: true, qualificationsVerified: true });
  async function offered() {
    ok(await to('SHORTLISTED'));
    ok(await to('INTERVIEW'));
    ok(await hr.post(`/job-applications/${id}/offer`));
    await s.approve('JOB_OFFER');
  }
  beforeEach(async () => {
    const departmentId = (await t.db.department.findFirstOrThrow()).id;
    const openingId = ok(await hr.post('/job-openings').send({ title: 'Physics teacher', departmentId, positions: 1, description: 'Classes XI and XII' })).id;
    id = ok(await hr.post('/job-applications').send({ openingId, firstName: 'Sanjay', lastName: 'Menon', email: 'sanjay@example.test' })).id;
  });

  test('an offer waits for the Principal', async () => {
    ok(await to('SHORTLISTED'));
    ok(await to('INTERVIEW'));
    ok(await hr.post(`/job-applications/${id}/offer`));
    expect((await to('ACCEPTED')).body.error.code).toBe('INVALID_TRANSITION');
    expect((await s.principal.get('/me/approvals')).body.items).toEqual([expect.objectContaining({ process: 'JOB_OFFER', summary: 'Offer for Physics teacher to Sanjay Menon' })]);
  });

  test('HR cannot mark somebody as offered without that approval', async () => {
    ok(await to('SHORTLISTED'));
    expect((await to('OFFERED')).status).toBe(400);
  });

  test('nobody is hired before police verification and qualifications are checked', async () => {
    await offered();
    ok(await to('ACCEPTED'));
    expect((await hire()).body.error.code).toBe('CHECKS_INCOMPLETE');
  });

  test('hiring creates the staff record, once', async () => {
    await offered();
    ok(await to('ACCEPTED'));
    ok(await checks());
    const res = await hire();
    expect(res.status).toBe(201);
    expect(await t.db.employee.findUniqueOrThrow({ where: { id: res.body.employeeId }, include: { person: true } })).toMatchObject({ designation: 'PGT Physics', person: { firstName: 'Sanjay', email: 'sanjay@example.test' } });
    expect((await hire()).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('the Principal can refuse', async () => {
    ok(await to('SHORTLISTED'));
    ok(await to('INTERVIEW'));
    ok(await hr.post(`/job-applications/${id}/offer`));
    const req = (await s.principal.get('/me/approvals')).body.items[0];
    ok(await s.principal.post(`/approval-requests/${req.id}/decisions`).send({ decision: 'REJECT', comment: 'No budget' }));
    expect((await hr.get('/job-applications')).body.items[0].status).toBe('REJECTED');
  });
});

describe('staff documents', () => {
  const add = (over: object = {}) => hr.post(`/employees/${s.meeraId}/documents`).send({ kind: 'Police verification', reference: 'PV/2024/118', expiresOn: day(20), ...over });

  test('a document is unverified until HR verifies it', async () => {
    const { id } = ok(await add());
    expect((await hr.get(`/employees/${s.meeraId}/documents`)).body.items).toEqual([expect.objectContaining({ status: 'PENDING' })]);
    ok(await hr.post(`/staff-documents/${id}/decision`).send({ verified: true }));
    expect((await hr.get(`/employees/${s.meeraId}/documents`)).body.items[0].status).toBe('VERIFIED');
  });

  test('HR is shown what expires in the next month', async () => {
    ok(await add());
    ok(await add({ kind: 'B.Ed. certificate', expiresOn: day(400) }));
    expect((await hr.get('/staff-documents/expiring')).body.items).toEqual([expect.objectContaining({ kind: 'Police verification', employee: 'Meera' })]);
  });

  test('they are not visible to other staff', async () => {
    expect((await s.arun.get(`/employees/${s.meeraId}/documents`)).status).toBe(403);
  });
});

describe('payroll', () => {
  let basic: string;
  let pf: string;
  let employerPf: string;
  const structure = (employeeId: string, amounts: [number, number, number]) =>
    hr.put(`/employees/${employeeId}/salary-structure`).send({ effectiveFrom: day(-400), components: [{ componentId: basic, amount: amounts[0] }, { componentId: pf, amount: amounts[1] }, { componentId: employerPf, amount: amounts[2] }] });
  const lock = () => hr.post('/staff-month-locks').send({ month });
  const create = () => hr.post('/payroll-runs').send({ month });
  const step = (id: string, what: string, c: Client) => c.post(`/payroll-runs/${id}/${what}`);
  const slip = async (id: string, name: string) => (await hr.get(`/payroll-runs/${id}`)).body.payslips.find((p: { employee: string }) => p.employee === name);
  beforeEach(async () => {
    const component = async (code: string, name: string, kind: string) => ok(await hr.post('/salary-components').send({ code, name, kind, prorated: true })).id as string;
    [basic, pf, employerPf] = [await component('BASIC', 'Basic pay', 'EARNING'), await component('PF', 'Provident fund', 'DEDUCTION'), await component('PF_ER', 'Provident fund, school share', 'EMPLOYER_CONTRIBUTION')];
    ok(await structure(s.meeraId, [3_000_000, 180_000, 180_000]));
    ok(await structure(s.arunId, [2_400_000, 144_000, 144_000]));
  });
  async function draft() {
    ok(await lock());
    return ok(await create()).id as string;
  }
  async function approved() {
    const id = await draft();
    ok(await step(id, 'prepare', hr));
    ok(await step(id, 'verify', accountant));
    await s.approve('PAYROLL');
    return id;
  }

  describe('the calculation', () => {
    test('waits until the month\'s attendance is locked', async () => {
      expect((await create()).body.error.code).toBe('MONTH_NOT_LOCKED');
    });

    test('a full month pays the full structure', async () => {
      expect(await slip(await draft(), 'Meera')).toMatchObject({ gross: 3_000_000, deductions: 180_000, employerCost: 180_000, net: 2_820_000, lopDays: 0 });
    });

    test('an absence and a half day come off in proportion to the days in the month', async () => {
      ok(await hr.put('/staff-attendance').send({ date: on(10), records: [{ employeeId: s.meeraId, status: 'ABSENT' }] }));
      ok(await hr.put('/staff-attendance').send({ date: on(11), records: [{ employeeId: s.meeraId, status: 'HALF_DAY' }] }));
      const paid = (daysIn - 1.5) / daysIn;
      const [gross, deductions] = [Math.round(3_000_000 * paid), Math.round(180_000 * paid)];
      expect(await slip(await draft(), 'Meera')).toMatchObject({ lopDays: 1.5, gross, deductions, net: gross - deductions });
    });

    test('unpaid leave comes off; paid leave does not', async () => {
      const unpaid = ok(await hr.post('/leave-types').send({ code: 'LWP', name: 'Leave without pay', paid: false, annualQuota: 30 })).id;
      const paid = ok(await hr.post('/leave-types').send({ code: 'EL', name: 'Earned leave', paid: true, annualQuota: 30 })).id;
      const row = (leaveTypeId: string, from: number, to: number) => ({ employeeId: s.meeraId, leaveTypeId, fromDate: new Date(on(from)), toDate: new Date(on(to)), days: to - from + 1, reason: 'x', status: 'APPROVED' as const });
      await t.db.staffLeaveRequest.createMany({ data: [row(unpaid, 5, 6), row(paid, 12, 13)] });
      for (const d of [5, 6, 12, 13]) await t.db.staffAttendance.create({ data: { employeeId: s.meeraId, date: new Date(on(d)), status: 'ON_LEAVE', source: 'LEAVE' } });
      const sundays = [5, 6].filter((d) => new Date(on(d)).getUTCDay() === 0).length;
      expect((await slip(await draft(), 'Meera')).lopDays).toBe(2 - sundays);
    });

    test('somebody who joined on the 16th is paid from the 16th', async () => {
      await t.db.employee.update({ where: { id: s.meeraId }, data: { joinedOn: new Date(on(16)) } });
      expect((await slip(await draft(), 'Meera')).gross).toBe(Math.round((3_000_000 * (daysIn - 15)) / daysIn));
    });

    test('somebody who joined after the month is not in it', async () => {
      await t.db.employee.update({ where: { id: s.meeraId }, data: { joinedOn: new Date(day(1)) } });
      expect(await slip(await draft(), 'Meera')).toBeUndefined();
    });

    test('a one-off adjustment is added in full', async () => {
      ok(await hr.post('/payroll-adjustments').send({ employeeId: s.meeraId, componentId: basic, month, amount: 100_000, note: 'Exam duty' }));
      expect((await slip(await draft(), 'Meera')).gross).toBe(3_100_000);
    });

    test('somebody with no salary recorded stops the run, by name', async () => {
      await t.db.salaryStructure.deleteMany({ where: { employeeId: s.arunId } });
      ok(await lock());
      const res = await create();
      expect(res.body.error.code).toBe('SALARY_MISSING');
      expect(res.body.error.message).toContain('Arun');
    });

    test('deductions larger than pay stop the run', async () => {
      ok(await hr.post('/payroll-adjustments').send({ employeeId: s.meeraId, componentId: pf, month, amount: 9_000_000, note: 'typo' }));
      ok(await lock());
      expect((await create()).body.error.code).toBe('NEGATIVE_PAY');
    });

    test('there is one run per month', async () => {
      await draft();
      expect((await create()).body.error.code).toBe('RUN_EXISTS');
    });
  });

  describe('three different people', () => {
    test('the person who prepared it cannot verify it', async () => {
      const id = await draft();
      await t.db.payrollRun.update({ where: { id }, data: { status: 'PREPARED', preparedBy: (await t.db.user.findFirstOrThrow({ where: { loginIdentifier: 'accounts@school.test' } })).id } });
      expect((await step(id, 'verify', accountant)).body.error.code).toBe('SEPARATION_OF_DUTIES');
    });

    test('the person who prepared it cannot approve it', async () => {
      const id = await draft();
      ok(await step(id, 'prepare', hr));
      ok(await step(id, 'verify', accountant));
      const principal = await t.db.user.findFirstOrThrow({ where: { loginIdentifier: 'principal@school.test' } });
      await t.db.payrollRun.update({ where: { id }, data: { preparedBy: principal.id } });
      const req = (await s.principal.get('/me/approvals')).body.items[0];
      expect((await s.principal.post(`/approval-requests/${req.id}/decisions`).send({ decision: 'APPROVE' })).body.error.code).toBe('SEPARATION_OF_DUTIES');
    });

    test('it cannot be posted before the Principal approves', async () => {
      const id = await draft();
      ok(await step(id, 'prepare', hr));
      ok(await step(id, 'verify', accountant));
      expect((await step(id, 'post', accountant)).body.error.code).toBe('INVALID_TRANSITION');
    });

    test('if the Principal sends it back, it is a draft again with their reason', async () => {
      const id = await draft();
      ok(await step(id, 'prepare', hr));
      ok(await step(id, 'verify', accountant));
      const req = (await s.principal.get('/me/approvals')).body.items[0];
      ok(await s.principal.post(`/approval-requests/${req.id}/decisions`).send({ decision: 'REJECT', comment: 'Arun was on duty on the 10th' }));
      expect((await hr.get(`/payroll-runs/${id}`)).body).toMatchObject({ status: 'DRAFT', returnComment: 'Arun was on duty on the 10th' });
    });

    test('HR cannot verify or post', async () => {
      const id = await draft();
      expect((await step(id, 'verify', hr)).status).toBe(403);
      expect((await step(id, 'post', hr)).status).toBe(403);
    });
  });

  describe('money', () => {
    const bank = (employeeId: string) => hr.put(`/employees/${employeeId}/bank-account`).send({ holder: 'Meera', accountNumber: '123456789012', ifsc: 'HDFC0001234' });
    const verifyBank = (employeeId: string) => accountant.post(`/employees/${employeeId}/bank-account/verify`);
    const balances = async () => {
      const rows = await t.db.journalLine.findMany({ include: { ledgerAccount: true } });
      const out: Record<string, number> = {};
      for (const l of rows) out[l.ledgerAccount.code] = (out[l.ledgerAccount.code] ?? 0) + Number(l.debit) - Number(l.credit);
      return out;
    };

    test('posting puts the whole cost in the books, to the paisa', async () => {
      const id = await approved();
      expect((await step(id, 'post', accountant)).status).toBe(200);
      expect(await balances()).toEqual({ SALARY_EXPENSE: 5_400_000 + 324_000, STATUTORY_PAYABLE: -648_000, SALARY_PAYABLE: -5_076_000 });
    });

    test('account numbers are stored encrypted and shown as the last four digits', async () => {
      ok(await bank(s.meeraId));
      expect((await hr.get(`/employees/${s.meeraId}/bank-account`)).body).toEqual({ last4: '9012', verified: false });
      const row = await t.db.employeeBankAccount.findFirstOrThrow();
      expect(Buffer.from(row.dataEncrypted).toString('latin1')).not.toContain('123456789012');
    });

    test('whoever typed the bank details cannot be the one to verify them', async () => {
      ok(await bank(s.meeraId));
      const me = await t.db.user.findFirstOrThrow({ where: { loginIdentifier: 'accounts@school.test' } });
      await t.db.employeeBankAccount.updateMany({ data: { enteredBy: me.id } });
      expect((await verifyBank(s.meeraId)).body.error.code).toBe('SEPARATION_OF_DUTIES');
    });

    test('the bank file holds only people whose details are verified, and only that much is paid out', async () => {
      ok(await bank(s.meeraId));
      ok(await verifyBank(s.meeraId));
      ok(await bank(s.arunId));
      const id = await approved();
      ok(await step(id, 'post', accountant));
      const file = await accountant.get(`/payroll-runs/${id}/bank-file.csv`);
      expect(file.status).toBe(200);
      expect(file.text).toContain('123456789012,HDFC0001234,28200.00');
      expect(file.text.trim().split('\n')).toHaveLength(2);
      expect((await accountant.get(`/payroll-runs/${id}`)).body.notInBankFile).toEqual(['Arun']);
      expect((await step(id, 'pay', accountant)).body).toEqual({ status: 'PAID', paid: 2_820_000 });
      expect((await balances()).SALARY_PAYABLE).toBe(-2_256_000);
    });

    test('changing bank details takes the person out of the file until verified again', async () => {
      ok(await bank(s.meeraId));
      ok(await verifyBank(s.meeraId));
      ok(await bank(s.meeraId));
      expect((await hr.get(`/employees/${s.meeraId}/bank-account`)).body.verified).toBe(false);
    });
  });

  describe('payslips', () => {
    test('a person sees theirs only once it has been paid, and nobody else\'s', async () => {
      const id = await approved();
      ok(await step(id, 'post', accountant));
      expect((await s.meera.get('/me/payslips')).body.items).toEqual([]);
      ok(await step(id, 'pay', accountant));
      expect((await s.meera.get('/me/payslips')).body.items).toEqual([expect.objectContaining({ month, net: 2_820_000 })]);
    });

    test('a teacher cannot open a payroll run', async () => {
      const id = await draft();
      expect((await s.meera.get(`/payroll-runs/${id}`)).status).toBe(403);
    });

    test('nor can the school administrator', async () => {
      const id = await draft();
      expect((await s.admin.get(`/payroll-runs/${id}`)).status).toBe(403);
    });
  });
});
