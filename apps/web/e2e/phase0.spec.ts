import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { generate } from 'otplib';
import writeExcelFile from 'write-excel-file/node';

test.describe.configure({ mode: 'serial' });

const password = 'a long enough passphrase';
let secret = '';
let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext()).newPage();
});
test.afterAll(() => page.context().close());

async function noSeriousA11yViolations() {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
}

test('a signed-out visitor is sent to sign-in', async () => {
  await page.goto('/app');
  await expect(page).toHaveURL(/\/login/);
  await noSeriousA11yViolations();
});

test('wrong details show a message that does not reveal whether the account exists', async () => {
  await page.getByLabel('Email or phone').fill('nobody@school.test');
  await page.getByLabel('Password').fill('not the password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('form').getByRole('alert')).toContainText('Those details did not match');
});

test('the first administrator accepts the invitation', async () => {
  const link = await (await fetch('http://localhost:3199')).text();
  await page.goto(link);
  await page.getByLabel('New password').fill(password);
  await page.getByRole('button', { name: 'Set password' }).click();
  await expect(page).toHaveURL(/\/login/);
});

test('an administrator must set up two-step sign-in before anything else', async () => {
  await page.getByLabel('Email or phone').fill('admin@school.test');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/setup-mfa/);
  await page.goto('/app/admin/users');
  await expect(page).toHaveURL(/\/setup-mfa/);

  secret = (await page.getByTestId('totp-secret').innerText()).trim();
  await page.getByLabel('6-digit code').fill(await generate({ secret }));
  await page.getByRole('button', { name: 'Turn on two-step sign-in' }).click();
  await expect(page.getByTestId('recovery-codes').locator('li')).toHaveCount(10);
  await page.getByRole('button', { name: 'I have saved these codes' }).click();
  await expect(page).toHaveURL(/\/app$/);
});

test('the administrator invites a colleague', async () => {
  await page.getByRole('link', { name: 'Users' }).click();
  await page.getByRole('button', { name: 'Invite person' }).click();
  await page.getByLabel('Email', { exact: true }).fill('meera@school.test');
  await page.getByLabel('First name').fill('Meera');
  await page.getByLabel('Last name').fill('Iyer');
  await page.getByRole('button', { name: 'Send invitation' }).click();
  const row = page.getByRole('row', { name: /Meera Iyer/ });
  await expect(row).toContainText('Invited');
  await noSeriousA11yViolations();
});

test('the administrator records the school profile', async () => {
  await page.getByRole('link', { name: 'School profile' }).click();
  await expect(page.getByLabel('School name')).toBeVisible();
  await page.getByLabel('School name').fill('Example Public School');
  await page.getByLabel('Registered name').fill('Example Education Trust');
  await page.getByLabel('Board').fill('CBSE');
  await page.getByLabel('Address').fill('1 School Road');
  await page.getByLabel('City').fill('Pune');
  await page.getByLabel('State').fill('Maharashtra');
  await page.getByLabel('PIN code').fill('411001');
  await page.getByLabel('Office phone').fill('+912012345678');
  await page.getByLabel('Office email').fill('office@example.test');
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByRole('status')).toContainText('Saved');
  await page.reload();
  await expect(page.getByLabel('School name')).toHaveValue('Example Public School');
  const png = await page.screenshot();
  await page.getByLabel('Add the logo').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: png });
  await expect(page.getByRole('img', { name: 'The school logo' })).toBeVisible({ timeout: 45_000 });
  await axe(page);
});

test('both actions appear in the audit log', async () => {
  await page.getByRole('link', { name: 'Audit log' }).click();
  await expect(page.getByRole('cell', { name: 'user.invited' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'school_profile.created' })).toBeVisible();
  await expect(page.getByText('No tampering detected')).toBeVisible();
});

test('signing in again asks for a code', async () => {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel('Email or phone').fill('admin@school.test');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // The next time-step: the one used during set-up cannot be replayed.
  await page.getByLabel('6-digit code').fill(await generate({ secret, epoch: Math.floor(Date.now() / 1000) + 30 }));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page).toHaveURL(/\/app$/);
});

// Phase 1, continuing as the signed-in administrator.

test('an academic year, a class and a section are set up', async () => {
  await page.getByRole('link', { name: 'Academics' }).click();
  await page.getByRole('button', { name: 'Add academic year' }).click();
  await page.getByLabel('Name').fill('2027-28');
  await page.getByLabel('Starts on').fill('2027-04-01');
  await page.getByLabel('Ends on').fill('2028-03-31');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('row', { name: /2027-28/ })).toContainText('Planned');

  await page.getByRole('button', { name: 'Add class' }).click();
  await page.getByLabel('Name').fill('VII');
  await page.getByLabel('Level').fill('7');
  await page.getByLabel('Stage').selectOption('MIDDLE');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('row', { name: /VII/ })).toContainText('Middle');

  await page.getByRole('button', { name: 'Add section' }).click();
  await page.getByLabel('Class').selectOption({ label: 'VII' });
  await page.getByLabel('Name').fill('A');
  await page.getByLabel('Seats').fill('40');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('row', { name: /VII A/ })).toContainText('0 of 40');
  await noSeriousA11yViolations();
});

test('a student is registered and receives an admission number', async () => {
  await page.getByRole('link', { name: 'Students' }).click();
  await page.getByRole('button', { name: 'Register student' }).click();
  await page.getByLabel('First name').fill('Kiran');
  await page.getByLabel('Last name').fill('Rao');
  await page.getByLabel('Admitted on').fill('2027-04-05');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'Kiran Rao' })).toBeVisible();
  await expect(page.getByText(/ADM-\d{4}-00001/)).toBeVisible();
});

test('the student is allocated to a section and given a guardian', async () => {
  await page.getByRole('button', { name: 'Allocate to a section' }).click();
  await page.getByLabel('Section', { exact: true }).selectOption({ label: 'VII A (0 of 40)' });
  await page.getByLabel('Joins on').fill('2027-04-06');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('row', { name: /2027-28/ })).toContainText('VII A');

  await page.getByRole('button', { name: 'Add guardian' }).click();
  await page.getByLabel('First name').fill('Suresh');
  await page.getByLabel('Relation').selectOption('FATHER');
  await page.getByLabel('Mobile number').fill('+919876500000');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('row', { name: /Suresh/ })).toContainText('Father');
  await noSeriousA11yViolations();
});

test('the office finds the student by guardian phone', async () => {
  await page.getByRole('link', { name: 'Students' }).click();
  await page.getByLabel('Search students').fill('98765');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByRole('link', { name: 'Kiran Rao' })).toBeVisible();
  await page.getByLabel('Search students').fill('nobody-by-this-name');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByText('No students match.')).toBeVisible();
});

// Daily attendance, from office set-up to a teacher submitting a register.

const inIndia = (offsetDays: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(Date.now() + offsetDays * 86_400_000);
// The default weekly off is Sunday.
const schoolDay = new Date(inIndia(0)).getUTCDay() === 0 ? inIndia(-1) : inIndia(0);

test('the office records a teacher and assigns them to a section of the current year', async () => {
  await page.getByRole('link', { name: 'Academics' }).click();
  await page.getByRole('button', { name: 'Add academic year' }).click();
  await page.getByLabel('Name').fill('This year');
  await page.getByLabel('Starts on').fill(inIndia(-120));
  await page.getByLabel('Ends on').fill(inIndia(120));
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('row', { name: /This year/ })).toBeVisible();
  await page.getByLabel('Academic year').selectOption({ label: 'This year' });
  await page.getByRole('button', { name: 'Add section' }).click();
  await page.getByLabel('Name').fill('C');
  await page.getByLabel('Seats').fill('40');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('row', { name: /VII C/ })).toBeVisible();

  await page.getByRole('link', { name: 'Students' }).click();
  await page.getByRole('button', { name: 'Register student' }).click();
  await page.getByLabel('First name').fill('Divya');
  await page.getByLabel('Admitted on').fill(inIndia(-100));
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Allocate to a section' }).click();
  await page.getByLabel('Section', { exact: true }).selectOption({ label: 'VII C (0 of 40)' });
  await page.getByLabel('Joins on').fill(inIndia(-90));
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('row', { name: /This year/ })).toContainText('VII C');

  await page.getByRole('link', { name: 'Staff', exact: true }).click();
  await page.getByRole('button', { name: 'Add department' }).click();
  await page.getByLabel('Name').fill('Mathematics');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Add staff member' }).click();
  await page.getByLabel('Sign-in account').selectOption({ label: 'meera@school.test' });
  await page.getByLabel('First name').fill('Meera');
  await page.getByLabel('Last name').fill('Iyer');
  await page.getByLabel('Designation').fill('TGT Mathematics');
  await page.getByLabel('Joined on').fill(inIndia(-400));
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('row', { name: /EMP-00001/ })).toContainText('Meera Iyer');
  await page.getByRole('button', { name: 'Add subject' }).click();
  await page.getByLabel('Code').fill('MATH');
  await page.getByLabel('Name', { exact: true }).fill('Mathematics');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Assign a teacher' }).click();
  await page.getByLabel('Class and section').selectOption({ label: 'VII C (This year)' });
  await page.getByLabel('From').fill(inIndia(-60));
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('row', { name: /VII C/ })).toContainText('Meera Iyer');
  await noSeriousA11yViolations();

  await page.getByRole('link', { name: 'Users' }).click();
  const row = page.getByRole('row', { name: /meera@school.test/ });
  await row.getByRole('button', { name: 'Add role' }).click();
  await page.getByLabel('Role', { exact: true }).selectOption({ label: 'Teacher' });
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(row).toContainText('Teacher');
});

test('the teacher signs in, sees only their section, and submits the register', async ({ browser }) => {
  const context = await browser.newContext();
  const teacher = await context.newPage();
  try {
    const link = await (await fetch('http://localhost:3199/last-invite')).text();
    await teacher.goto(link);
    await teacher.getByLabel('New password').fill(password);
    await teacher.getByRole('button', { name: 'Set password' }).click();
    await teacher.getByLabel('Email or phone').fill('meera@school.test');
    await teacher.getByLabel('Password').fill(password);
    await teacher.getByRole('button', { name: 'Sign in' }).click();
    await expect(teacher).toHaveURL(/\/app$/);
    await expect(teacher.getByRole('link', { name: 'Students' })).toHaveCount(0);
    await expect(teacher.getByRole('link', { name: 'Users' })).toHaveCount(0);

    await teacher.getByRole('link', { name: 'Attendance', exact: true }).click();
    await teacher.getByLabel('Date').fill(schoolDay);
    await expect(teacher.getByRole('button', { name: /Take attendance for/ })).toHaveCount(1);
    await teacher.getByRole('button', { name: 'Take attendance for VII C' }).click();
    await teacher.getByLabel('Attendance for Divya').selectOption('ABSENT');
    await teacher.getByRole('button', { name: 'Submit register' }).click();
    await expect(teacher.getByRole('status')).toContainText('Register saved.');
    await teacher.getByRole('button', { name: 'Back to sections' }).click();
    await expect(teacher.getByText('Submitted')).toBeVisible();
  } finally {
    await context.close();
  }
});

// The rest of Phase 1, across roles: office, Vice Principal, a family on the public site, and a parent.

async function invitedPerson(browser: Browser): Promise<{ context: BrowserContext; tab: Page }> {
  const context = await browser.newContext();
  const tab = await context.newPage();
  const link = await (await fetch('http://localhost:3199/last-invite')).text();
  await tab.goto(link);
  await tab.getByLabel('New password').fill(password);
  await tab.getByRole('button', { name: 'Set password' }).click();
  await expect(tab).toHaveURL(/\/login/);
  return { context, tab };
}
async function signInAs(tab: Page, email: string) {
  await tab.getByLabel('Email or phone').fill(email);
  await tab.getByLabel('Password').fill(password);
  await tab.getByRole('button', { name: 'Sign in' }).click();
}

test('the office declares a holiday', async () => {
  await page.getByRole('link', { name: 'Calendar' }).click();
  await page.getByLabel('Academic year').selectOption({ label: 'This year' });
  await page.getByRole('button', { name: 'Add holiday' }).click();
  await page.getByLabel('Name').fill('Founders day');
  await page.getByLabel('First day').fill(inIndia(30));
  await page.getByLabel('Last day').fill(inIndia(30));
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('row', { name: /Founders day/ })).toContainText('Holiday');
  await noSeriousA11yViolations();
});

test('the office sees the submitted register on the board', async () => {
  await page.getByRole('link', { name: 'Attendance', exact: true }).click();
  await page.getByLabel('Date').fill(schoolDay);
  const row = page.getByRole('row', { name: /VII C.*Submitted/ });
  await expect(row).toContainText('Submitted');
  await expect(row.getByRole('cell').last()).toHaveText('1');

  // The month at a glance, and who is falling behind.
  await page.getByLabel('Month').fill(schoolDay.slice(0, 7));
  const month = page.getByRole('table', { name: /Attendance of VII C/ });
  await expect(month.getByRole('row', { name: /Divya/ })).toContainText('A');
  await expect(page.getByRole('row', { name: /Divya.*VII C/ }).last()).toContainText('%');
  await noSeriousA11yViolations();
});

test('the absence shows on the student record', async () => {
  await page.getByRole('link', { name: 'Students' }).click();
  await page.getByRole('link', { name: 'Divya' }).click();
  await expect(page.getByRole('heading', { name: 'Attendance, This year' })).toBeVisible();
  await expect(page.locator('dl')).toContainText('Absent1');
});

test('an announcement to staff reaches the teacher', async ({ browser }) => {
  await page.getByRole('link', { name: 'Announcements' }).click();
  await page.getByRole('button', { name: 'Write announcement' }).click();
  await page.getByLabel('Title').fill('Staff meeting on Friday');
  await page.getByLabel('Message').fill('We meet in the hall at 3pm.');
  await page.getByLabel('All staff').check();
  await page.getByRole('button', { name: 'Save draft' }).click();
  const row = page.getByRole('row', { name: /Staff meeting on Friday/ });
  await row.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByRole('dialog')).toContainText('This will be sent to 1 person.');
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(row).toContainText('Published');
  await noSeriousA11yViolations();

  const context = await browser.newContext();
  const teacher = await context.newPage();
  try {
    await teacher.goto('/login');
    await signInAs(teacher, 'meera@school.test');
    await expect(teacher.getByRole('heading', { name: 'Your classes today' })).toBeVisible();
    await teacher.getByRole('link', { name: 'Notifications' }).click();
    // The link navigates client-side: reloading before the URL changes would reload the home page instead.
    await expect(teacher).toHaveURL(/\/app\/notifications$/);
    // Delivered by the background worker, so allow it a moment.
    await expect(async () => {
      await teacher.reload();
      await expect(teacher.getByText('Staff meeting on Friday')).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 45_000 });
  } finally {
    await context.close();
  }
});

test('a room is created and a booking approved', async () => {
  await page.getByRole('link', { name: 'Rooms' }).click();
  await page.getByRole('button', { name: 'Add building' }).click();
  await page.getByLabel('Code').fill('MAIN');
  await page.getByLabel('Name').fill('Main block');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Add room' }).click();
  await page.getByLabel('Code').fill('H1');
  await page.getByLabel('Name').fill('Assembly hall');
  await page.getByLabel('Type').selectOption('HALL');
  await page.getByLabel('Capacity').fill('300');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Request a booking' }).click();
  await page.getByLabel('Purpose').fill('Science fair');
  await page.getByLabel('Starts').fill(`${inIndia(14)}T10:00`);
  await page.getByLabel('Ends').fill(`${inIndia(14)}T13:00`);
  await page.getByRole('button', { name: 'Save' }).click();
  const row = page.getByRole('row', { name: /Science fair/ });
  await row.getByRole('button', { name: 'Approve' }).click();
  await expect(row).toContainText('Approved');
  await noSeriousA11yViolations();
});

test('a family enquires on the public form without signing in', async ({ browser }) => {
  await page.getByRole('link', { name: 'Admissions' }).click();
  await page.getByRole('button', { name: 'Add admission cycle' }).click();
  await page.getByLabel('Name').fill('Main intake');
  await page.getByLabel('Academic year').selectOption({ label: '2027-28' });
  await page.getByLabel('Opens on').fill(inIndia(-5));
  await page.getByLabel('Closes on').fill(inIndia(60));
  await page.getByRole('button', { name: 'Save' }).click();
  const cycle = page.getByRole('row', { name: /Main intake/ });
  await cycle.getByRole('button', { name: 'Set seats' }).click();
  await page.getByLabel('VII').fill('5');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(cycle).toContainText('VII: 0 of 5 taken');

  const context = await browser.newContext();
  const family = await context.newPage();
  try {
    await family.goto('/enquire');
    await family.getByLabel("Child's name").fill('Aarav Shah');
    await family.getByLabel('Class').selectOption({ label: 'VII' });
    await family.getByLabel('Academic year').selectOption({ label: '2027-28' });
    await family.getByLabel('Your name').fill('Neha Shah');
    await family.getByLabel('Mobile number').fill('+919812345678');
    await family.getByLabel('Email (optional)').fill('neha@example.test');
    await family.getByRole('button', { name: 'Send enquiry' }).click();
    await expect(family.getByRole('status')).toContainText('Thank you');
  } finally {
    await context.close();
  }

  await page.reload();
  const row = page.getByRole('row', { name: /Aarav Shah/ });
  await expect(row).toContainText('Website');
  await row.getByRole('button', { name: 'Mark contacted' }).click();
  await expect(row).toContainText('Contacted');
  await row.getByRole('button', { name: 'Start application' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('link', { name: /APP-\d{4}-00001/ })).toBeVisible();
  await noSeriousA11yViolations();
});

test('the office submits the application but only the Vice Principal can offer the place', async ({ browser }) => {
  await page.getByRole('link', { name: /APP-\d{4}-00001/ }).click();
  await page.getByRole('button', { name: 'Submit application' }).click();
  await page.getByRole('button', { name: 'Start review' }).click();
  await expect(page.getByText(/Under review/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Offer a place' })).toHaveCount(0);
  const applicationUrl = page.url();

  await page.getByRole('link', { name: 'Users' }).click();
  await page.getByRole('button', { name: 'Invite person' }).click();
  await page.getByLabel('Email', { exact: true }).fill('vikram@school.test');
  await page.getByLabel('First name').fill('Vikram');
  await page.getByLabel('Last name').fill('Nair');
  await page.getByRole('button', { name: 'Send invitation' }).click();
  const row = page.getByRole('row', { name: /vikram@school.test/ });
  await row.getByRole('button', { name: 'Add role' }).click();
  await page.getByLabel('Role', { exact: true }).selectOption({ label: 'Vice Principal' });
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(row).toContainText('Vice Principal');

  const { context, tab: vp } = await invitedPerson(browser);
  try {
    await signInAs(vp, 'vikram@school.test');
    await expect(vp).toHaveURL(/\/setup-mfa/);
    const vpSecret = (await vp.getByTestId('totp-secret').innerText()).trim();
    await vp.getByLabel('6-digit code').fill(await generate({ secret: vpSecret }));
    await vp.getByRole('button', { name: 'Turn on two-step sign-in' }).click();
    await vp.getByRole('button', { name: 'I have saved these codes' }).click();
    await expect(vp).toHaveURL(/\/app$/);
    await vp.goto(applicationUrl);
    await vp.getByRole('button', { name: 'Offer a place' }).click();
    await vp.getByLabel('Offer valid until').fill(inIndia(10));
    await vp.getByRole('dialog').getByRole('button', { name: 'Offer a place' }).click();
    await expect(vp.getByText(/Offered/)).toBeVisible();
  } finally {
    await context.close();
  }
  await page.goto(applicationUrl);
});

test('the accepted applicant is registered as a student with consent recorded', async () => {
  await page.getByRole('button', { name: 'Record acceptance' }).click();
  await page.getByRole('button', { name: 'Register as student' }).click();
  await page.getByLabel('Admission date').fill(inIndia(0));
  await page.getByLabel('Privacy notice version').fill('2027-v1');
  await page.getByRole('dialog').getByRole('button', { name: 'Register as student' }).click();
  await expect(page).toHaveURL(/\/app\/students\//);
  await expect(page.getByRole('heading', { name: 'Aarav Shah' })).toBeVisible();
  await expect(page.getByRole('row', { name: /Neha Shah/ })).toContainText('neha@example.test');
});

test('the parent is invited and sees their child, and only the portal', async ({ browser }) => {
  // The seeded guardian from the enquiry is primary but has no portal access yet.
  await page.getByRole('button', { name: 'Invite Neha Shah to the parent portal' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Invitation sent' })).toBeVisible();

  const { context, tab: parent } = await invitedPerson(browser);
  try {
    await signInAs(parent, 'neha@example.test');
    await expect(parent).toHaveURL(/\/portal$/);
    await expect(parent.getByRole('heading', { name: 'Aarav Shah' })).toBeVisible();
    await expect(parent.getByText('Divya')).toHaveCount(0);
    await parent.goto('/app/students');
    await expect(parent).toHaveURL(/\/portal$/);
    const { violations } = await new AxeBuilder({ page: parent }).withTags(['wcag2a', 'wcag2aa']).analyze();
    expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
  } finally {
    await context.close();
  }
});

test('recording a teacher as having left removes their access', async ({ browser }) => {
  await page.getByRole('link', { name: 'Staff', exact: true }).click();
  const row = page.getByRole('row', { name: /EMP-00001/ });
  await row.getByRole('button', { name: 'Record exit' }).click();
  await page.getByLabel('Last working day').fill(inIndia(0));
  await page.getByLabel('Reason').fill('Resigned');
  await page.getByRole('dialog').getByRole('button', { name: 'Record exit' }).click();
  await expect(row.getByRole('button', { name: 'Record exit' })).toHaveCount(0);

  const context = await browser.newContext();
  const former = await context.newPage();
  try {
    await former.goto('/login');
    await signInAs(former, 'meera@school.test');
    await expect(former.locator('form').getByRole('alert')).toContainText('Those details did not match');
  } finally {
    await context.close();
  }
});

// Phase 2: a month of school money, across the Accountant, the Principal, the office and a parent.

let accountant: { context: BrowserContext; tab: Page };
let principal: { context: BrowserContext; tab: Page };

async function staffMember(browser: Browser, email: string, firstName: string, role: string) {
  await page.getByRole('link', { name: 'Users' }).click();
  await page.getByRole('button', { name: 'Invite person' }).click();
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('First name').fill(firstName);
  await page.getByLabel('Last name').fill('Test');
  await page.getByRole('button', { name: 'Send invitation' }).click();
  const row = page.getByRole('row', { name: new RegExp(email) });
  await row.getByRole('button', { name: 'Add role' }).click();
  await page.getByLabel('Role', { exact: true }).selectOption({ label: role });
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(row).toContainText(role);
  const person = await invitedPerson(browser);
  await signInAs(person.tab, email);
  await expect(person.tab).toHaveURL(/\/setup-mfa/);
  const key = (await person.tab.getByTestId('totp-secret').innerText()).trim();
  await person.tab.getByLabel('6-digit code').fill(await generate({ secret: key }));
  await person.tab.getByRole('button', { name: 'Turn on two-step sign-in' }).click();
  await person.tab.getByRole('button', { name: 'I have saved these codes' }).click();
  await expect(person.tab).toHaveURL(/\/app$/);
  return person;
}
/** Follows a menu link and waits to arrive. Navigation is client-side, so a reload straight after a bare click can reload the old page. */
async function nav(tab: Page, name: string) {
  const link = tab.getByRole('link', { name, exact: true });
  const href = await link.getAttribute('href');
  await link.click();
  if (href) await expect(tab).toHaveURL((url) => url.pathname === href);
}
async function axe(tab: Page) {
  const { violations } = await new AxeBuilder({ page: tab }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
}

test('the Accountant drafts the fees for Class VII and sends them for approval', async ({ browser }) => {
  accountant = await staffMember(browser, 'anita@school.test', 'Anita', 'Accountant');
  const a = accountant.tab;
  await nav(a, 'Fee set-up');
  await a.getByRole('button', { name: 'Add fee head' }).click();
  await a.getByLabel('Name').fill('Tuition');
  await a.getByLabel('Short code').fill('TUITION');
  await a.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(a.getByRole('row', { name: /TUITION/ })).toBeVisible();
  await a.getByRole('button', { name: 'Add fee structure' }).click();
  await a.getByLabel('Name').fill('Class VII fees');
  await a.getByLabel('Academic year').selectOption({ label: 'This year' });
  await a.getByLabel('For', { exact: true }).selectOption({ label: 'VII' });
  await a.getByLabel('Amount (₹)').fill('1000');
  await a.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  const row = a.getByRole('row', { name: /Class VII fees/ });
  await expect(row).toContainText('Draft');
  await row.getByRole('button', { name: 'Send for approval' }).click();
  await expect(row).toContainText('Waiting for approval');
  await axe(a);
});

test('the Principal approves them from the approvals inbox', async ({ browser }) => {
  principal = await staffMember(browser, 'rao@school.test', 'Latha', 'Principal');
  const p = principal.tab;
  await nav(p, 'Approvals');
  const item = p.getByRole('listitem').filter({ hasText: 'Fee structure: Class VII fees' });
  await item.getByRole('button', { name: 'Approve' }).click();
  await expect(p.getByText('Nothing is waiting for you.')).toBeVisible();
  await axe(p);
});

test('the Accountant previews and issues the month\'s invoices', async () => {
  const a = accountant.tab;
  await nav(a, 'Invoices');
  await a.getByRole('button', { name: 'Generate invoices' }).click();
  await a.getByLabel('Academic year').selectOption({ label: 'This year' });
  await a.getByLabel('Month').fill(inIndia(0).slice(0, 7));
  await a.getByRole('button', { name: 'Preview' }).click();
  await expect(a.getByRole('dialog')).toContainText('1 invoice, ₹1,000.00 in total.');
  await a.getByRole('button', { name: 'Issue invoices' }).click();
  const row = a.getByRole('row', { name: /Divya/ }).first();
  await expect(row).toContainText('Unpaid');
  await expect(row).toContainText('₹1,000.00');
  await axe(a);
});

test('cash taken at the counter gets a receipt and part-pays the invoice', async () => {
  const a = accountant.tab;
  await nav(a, 'Payments');
  await a.getByRole('button', { name: 'Record payment' }).click();
  const student = a.getByLabel('Student');
  await student.selectOption({ label: (await student.locator('option', { hasText: 'Divya' }).innerText()).trim() });
  await a.getByLabel('Amount (₹)').fill('400');
  await a.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  const receipt = a.getByRole('link', { name: /RCP\// });
  await expect(receipt).toBeVisible();
  await receipt.click();
  await expect(a.getByRole('heading', { name: 'Fee receipt' })).toBeVisible();
  await expect(a.getByText('Towards invoice')).toBeVisible();
  await expect(a.getByText('₹400.00').first()).toBeVisible();
  await nav(a, 'Invoices');
  await expect(a.getByRole('row', { name: /Divya/ }).first()).toContainText('Part paid');
});

test('the parent sees what is left to pay, and the receipt', async ({ browser }) => {
  await nav(page, 'Students');
  await page.getByRole('link', { name: 'Divya' }).click();
  await page.getByRole('button', { name: 'Add guardian' }).click();
  await page.getByLabel('First name').fill('Ramesh');
  await page.getByLabel('Relation').selectOption('FATHER');
  await page.getByLabel('Email').fill('ramesh@example.test');
  await page.getByLabel('Mobile number').fill('+919812300001');
  await page.getByLabel('Primary contact').check();
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Invite Ramesh to the parent portal' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Invitation sent' })).toBeVisible();

  const { context, tab } = await invitedPerson(browser);
  try {
    await signInAs(tab, 'ramesh@example.test');
    await expect(tab).toHaveURL(/\/portal$/);
    await expect(tab.getByText('₹600.00').first()).toBeVisible();
    await expect(tab.getByText(/Receipt RCP\/.*₹400\.00/)).toBeVisible();
    await expect(tab.getByText('Online payment is not available yet. Please pay at the school office.')).toBeVisible();
    await expect(tab.getByRole('button', { name: /online/ })).toHaveCount(0);
    await axe(tab);
  } finally {
    await context.close();
  }
});

test('an expense claim is approved by the Principal and paid by the Accountant', async () => {
  const a = accountant.tab;
  await nav(a, 'Expenses');
  await a.getByRole('button', { name: 'Add category' }).click();
  await a.getByLabel('Name').fill('Stationery');
  await a.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await a.getByRole('button', { name: 'New claim' }).click();
  await a.getByLabel('Paid to').fill('Sharma Books');
  await a.getByLabel('Amount (₹)').fill('250');
  await a.getByLabel('What was it for?').fill('Chart paper');
  await a.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  const row = a.getByRole('row', { name: /Sharma Books/ });
  await row.getByRole('button', { name: 'Send for approval' }).click();
  await expect(row).toContainText('Waiting for approval');

  const p = principal.tab;
  await nav(p, 'Approvals');
  await p.reload();
  await p.getByRole('listitem').filter({ hasText: 'Sharma Books' }).getByRole('button', { name: 'Approve' }).click();
  await expect(p.getByText('Nothing is waiting for you.')).toBeVisible();

  await a.reload();
  await row.getByRole('button', { name: 'Record as paid' }).click();
  await a.getByLabel('Paid from').selectOption('CASH');
  await a.getByLabel('Reference').fill('Voucher 14');
  await a.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(row).toContainText('Paid');
  await axe(a);
});

test('the books balance, and show where every rupee went', async () => {
  const a = accountant.tab;
  await nav(a, 'Accounts');
  await expect(a.getByText('The books balance.')).toBeVisible();
  await expect(a.getByRole('row', { name: /Cash in hand/ }).first()).toContainText('₹150.00');
  await expect(a.getByRole('row', { name: /Fees receivable/ }).first()).toContainText('₹600.00');
  await expect(a.getByRole('row', { name: /Stationery/ }).first()).toContainText('₹250.00');
  await axe(a);
});

test('the Principal\'s home page shows the day\'s collections', async () => {
  const p = principal.tab;
  await nav(p, 'Home');
  await expect(p.getByRole('link', { name: /Collected today/ })).toContainText('₹400.00');
  await expect(p.getByRole('link', { name: /Fees outstanding/ })).toContainText('₹600.00');
  await axe(p);
});

async function approveAsPrincipal(text: string) {
  const p = principal.tab;
  await nav(p, 'Approvals');
  await p.reload();
  await p.getByRole('listitem').filter({ hasText: text }).getByRole('button', { name: 'Approve' }).click();
  await expect(p.getByText('Nothing is waiting for you.')).toBeVisible();
}
const save = (tab: Page) => tab.getByRole('dialog').getByRole('button', { name: 'Save' }).click();

test('a receipt downloads as a PDF', async () => {
  const a = accountant.tab;
  await nav(a, 'Payments');
  await a.getByRole('link', { name: /RCP\// }).click();
  const [download] = await Promise.all([a.waitForEvent('download'), a.getByRole('link', { name: 'Download PDF' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^receipt-RCP-.*\.pdf$/);
});

test('the month-end checks agree and the statements show the surplus', async () => {
  const a = accountant.tab;
  await nav(a, 'Accounts');
  await expect(a.getByRole('row', { name: /Fees receivable equals unpaid invoices/ })).toContainText('Agrees');
  await expect(a.getByText('Does not agree')).toHaveCount(0);
  await expect(a.getByTestId('surplus')).toHaveText('₹750.00');
});

test('a journal voucher is posted only after the Principal approves it', async () => {
  const a = accountant.tab;
  await a.getByRole('button', { name: 'Journal voucher' }).click();
  await a.getByLabel('Debit this account').selectOption({ label: 'Stationery' });
  await a.getByLabel('Credit this account').selectOption({ label: 'Cash in hand' });
  await a.getByLabel('Amount (₹)').fill('10');
  await a.getByLabel('Description').fill('Pens bought from petty cash');
  await save(a);
  await expect(a.getByRole('status').filter({ hasText: 'Sent to the Principal' })).toBeVisible();
  await expect(a.getByRole('row', { name: /Cash in hand/ }).first()).toContainText('₹150.00');
  await approveAsPrincipal('Pens bought from petty cash');
  await a.reload();
  await expect(a.getByRole('row', { name: /Cash in hand/ }).first()).toContainText('₹140.00');
});

test('a bank credit nobody recognises is flagged and then explained', async () => {
  const a = accountant.tab;
  await a.getByRole('link', { name: 'Bank reconciliation' }).click();
  await a.getByRole('button', { name: 'Add bank statement lines' }).click();
  await a.getByRole('textbox', { name: 'Statement lines' }).fill(`${inIndia(0)}, INT0042, 123.45, Quarterly interest`);
  await save(a);
  const row = a.getByRole('row', { name: /INT0042/ });
  await expect(row).toContainText('Not matched');
  await row.getByRole('button', { name: 'Explain' }).click();
  await a.getByLabel('What is this money?').fill('Interest from the bank');
  await save(a);
  await expect(row).toContainText('Explained');
  await axe(a);
});

test('a budget shows what has been spent against it', async () => {
  const a = accountant.tab;
  await nav(a, 'Expenses');
  await a.getByRole('button', { name: 'Set a budget' }).click();
  await a.getByLabel(/Budget for/).fill('5000');
  await save(a);
  const row = a.getByRole('row', { name: /Stationery.*5,000/ });
  await expect(row).toContainText('₹250.00');
});

test('a fee agreed with one family needs the Principal', async () => {
  const a = accountant.tab;
  await nav(a, 'Fee set-up');
  await a.getByRole('button', { name: 'Set a different fee for a student' }).click();
  const student = a.getByRole('dialog').getByLabel('Student');
  await student.selectOption({ label: (await student.locator('option', { hasText: 'Divya' }).innerText()).trim() });
  await a.getByRole('dialog').getByLabel('Academic year').selectOption({ label: 'This year' });
  await a.getByLabel('Amount each time it is charged').fill('700');
  await a.getByRole('dialog').getByLabel('Reason').fill('Agreed by the management committee');
  await save(a);
  const row = a.getByRole('row', { name: /Divya/ });
  await expect(row).toContainText('Waiting for approval');
  await approveAsPrincipal('Tuition for Divya');
  await a.reload();
  await expect(row).toContainText('Approved');
  await axe(a);
});

test('an invoice raised by mistake and already paid is cancelled, and the money is kept for the family', async () => {
  const a = accountant.tab;
  await nav(a, 'Invoices');
  await a.getByRole('button', { name: 'One-off invoice' }).click();
  const student = a.getByRole('dialog').getByLabel('Student');
  await student.selectOption({ label: (await student.locator('option', { hasText: 'Aarav' }).innerText()).trim() });
  await a.getByLabel('Amount (₹)').fill('500');
  await a.getByLabel('What is it for?').fill('Science centre visit');
  await a.getByRole('dialog').getByRole('button', { name: 'Issue invoices' }).click();
  const row = a.getByRole('row', { name: /Aarav/ });
  await expect(row).toContainText('Unpaid');

  await nav(a, 'Payments');
  await a.getByRole('button', { name: 'Record payment' }).click();
  const payer = a.getByRole('dialog').getByLabel('Student');
  await payer.selectOption({ label: (await payer.locator('option', { hasText: 'Aarav' }).innerText()).trim() });
  await a.getByLabel('Amount (₹)').fill('500');
  await save(a);
  await nav(a, 'Invoices');
  await expect(row).toContainText('Paid');

  await row.getByRole('button', { name: 'Ask to cancel' }).click();
  await a.getByLabel('Reason').fill('Trip was called off');
  await expect(a.getByLabel(/held as advance/)).toBeChecked();
  await a.getByRole('button', { name: 'Send request' }).click();
  await approveAsPrincipal('money already applied will be held as advance');
  await a.reload();
  await expect(row).toContainText('Cancelled');
  await nav(a, 'Accounts');
  await expect(a.getByRole('row', { name: /Student advances/ }).first()).toContainText('₹500.00');
  await expect(a.getByText('Does not agree')).toHaveCount(0);
  await accountant.context.close();
});

// Phase 3: one class through a term, across the office, the Principal, a teacher and a parent.

let teacher: { context: BrowserContext; tab: Page };
let parent: { context: BrowserContext; tab: Page };
const dialog = (tab: Page) => tab.getByRole('dialog');
const row = (tab: Page, name: RegExp) => tab.getByRole('row', { name });

test('a teacher joins and is given Mathematics for VII C', async ({ browser }) => {
  await nav(page, 'Users');
  await page.getByRole('button', { name: 'Invite person' }).click();
  await page.getByLabel('Email', { exact: true }).fill('kavya@school.test');
  await page.getByLabel('First name').fill('Kavya');
  await page.getByLabel('Last name').fill('Nair');
  await page.getByRole('button', { name: 'Send invitation' }).click();
  const account = row(page, /kavya@school.test/);
  await account.getByRole('button', { name: 'Add role' }).click();
  await page.getByLabel('Role', { exact: true }).selectOption({ label: 'Teacher' });
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(account).toContainText('Teacher');

  await nav(page, 'Staff');
  await page.getByRole('button', { name: 'Add staff member' }).click();
  await page.getByLabel('Sign-in account').selectOption({ label: 'kavya@school.test' });
  await page.getByLabel('First name').fill('Kavya');
  await page.getByLabel('Last name').fill('Nair');
  await page.getByLabel('Designation').fill('TGT Mathematics');
  await page.getByLabel('Joined on').fill(inIndia(-30));
  await save(page);
  await expect(row(page, /EMP-00002/)).toContainText('Kavya Nair');
  await page.getByRole('button', { name: 'Assign a teacher' }).click();
  await dialog(page).getByLabel('Class and section').selectOption({ label: 'VII C (This year)' });
  await dialog(page).getByLabel('From').fill(inIndia(-20));
  await save(page);
  await expect(row(page, /Kavya Nair.*VII C/)).toBeVisible();

  teacher = await invitedPerson(browser);
  await signInAs(teacher.tab, 'kavya@school.test');
  await expect(teacher.tab).toHaveURL(/\/app$/);
});

test('a class timetable reaches the teacher only after the Principal approves it', async () => {
  await nav(page, 'Timetable');
  await page.getByRole('button', { name: 'Add bell times' }).click();
  await dialog(page).getByLabel('Name').fill('Main day');
  await dialog(page).getByRole('textbox', { name: /One period per line/ }).fill('08:30-09:15\n09:15-10:00\n10:00-10:20 break');
  await save(page);
  await page.getByRole('button', { name: 'New class timetable' }).click();
  await page.getByLabel('Section', { exact: true }).selectOption({ label: 'VII C' });
  await page.getByLabel('Subject, Monday 08:30').selectOption({ label: 'Mathematics' });
  await page.getByLabel('Teacher, Monday 08:30').selectOption({ label: 'Kavya Nair' });
  await axe(page);
  await page.getByRole('button', { name: 'Save draft' }).click();
  const draft = row(page, /VII C.*Draft/);
  await draft.getByRole('button', { name: 'Send for approval' }).click();
  await expect(row(page, /VII C.*Waiting for approval/)).toBeVisible();

  const t = teacher.tab;
  await nav(t, 'Timetable');
  await expect(t.getByText('You have no lessons on a published timetable.')).toBeVisible();

  await approveAsPrincipal('VII C');
  await t.reload();
  await expect(row(t, /Monday.*08:30 to 09:15.*VII C.*Mathematics/)).toBeVisible();
  await expect(t.getByRole('button', { name: 'New class timetable' })).toHaveCount(0);
  await axe(t);
});

test('the teacher sets homework, a parent hands it in, and the marks come back', async ({ browser }) => {
  const t = teacher.tab;
  await nav(t, 'Homework');
  await t.getByRole('button', { name: 'Set homework' }).click();
  await dialog(t).getByLabel('Title').fill('Fractions worksheet');
  await dialog(t).getByLabel('What to do').fill('Questions 1 to 10.');
  await dialog(t).getByLabel('Due', { exact: true }).fill(`${inIndia(5)}T18:00`);
  await dialog(t).getByLabel(/Out of how many marks/).fill('10');
  await save(t);
  const hw = row(t, /Fractions worksheet/);
  await expect(hw).toContainText('Draft');
  await hw.getByRole('button', { name: 'Publish' }).click();
  await expect(hw.getByRole('button', { name: 'Class list' })).toBeVisible();
  await axe(t);

  // Ramesh, Divya's father, accepted his invitation during the fees tests.
  const context = await browser.newContext();
  parent = { context, tab: await context.newPage() };
  const p = parent.tab;
  await p.goto('/login');
  await signInAs(p, 'ramesh@example.test');
  await expect(p).toHaveURL(/\/portal$/);
  await expect(p.getByText('Mathematics: Fractions worksheet')).toBeVisible();
  await p.getByRole('button', { name: 'Hand in' }).click();
  await dialog(p).getByRole('textbox').fill('1) three quarters  2) one half');
  await dialog(p).getByRole('button', { name: 'Hand in' }).click();
  await expect(p.getByText('Handed in', { exact: true })).toBeVisible();

  await hw.getByRole('button', { name: 'Class list' }).click();
  const divya = t.getByRole('listitem').filter({ hasText: 'Divya' });
  await expect(divya).toContainText('three quarters');
  await divya.getByRole('button', { name: 'Mark', exact: true }).click();
  await dialog(t).getByLabel('Marks out of 10').fill('8');
  await dialog(t).getByLabel('Feedback').fill('Neat work');
  await save(t);
  await expect(divya).toContainText('8 marks');

  await p.reload();
  await expect(p.getByText('Marked, 8 out of 10')).toBeVisible();
  await expect(p.getByText('Teacher: Neat work')).toBeVisible();
});

test('a notice is scheduled, published, and confirmed by a parent, who also sets quiet hours', async () => {
  await nav(page, 'Announcements');
  await page.getByRole('button', { name: 'Write announcement' }).click();
  await dialog(page).getByLabel('Title').fill('Sports day forms');
  await dialog(page).getByLabel('Message').fill('Please return the signed form by Monday.');
  await dialog(page).getByLabel('Parents of all current students').check();
  await dialog(page).getByLabel('Ask recipients to confirm they have read it').check();
  await dialog(page).getByRole('button', { name: 'Save draft' }).click();
  const notice = row(page, /Sports day forms/);
  await notice.getByRole('button', { name: 'Schedule' }).click();
  await dialog(page).getByLabel('Send at').fill(`${inIndia(3)}T09:00`);
  await dialog(page).getByRole('button', { name: 'Schedule' }).click();
  await expect(notice).toContainText('Scheduled for');
  await expect(notice.getByRole('button', { name: 'Take back to draft' })).toBeVisible();
  await notice.getByRole('button', { name: 'Publish now' }).click();
  await dialog(page).getByRole('button', { name: 'Publish' }).click();
  await expect(notice).toContainText('Published');

  const p = parent.tab;
  await p.reload();
  await expect(p.getByText('Please return the signed form by Monday.').first()).toBeVisible();
  await expect(notice.getByRole('button', { name: 'Who has read it' })).toBeVisible();
  await p.getByRole('button', { name: 'I have read: Sports day forms' }).click();
  await expect(p.getByText('You have confirmed this notice.')).toBeVisible();
  await notice.getByRole('button', { name: 'Who has read it' }).click();
  await expect(dialog(page).getByText(/have confirmed/)).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Close' }).click();

  await p.getByLabel('Quiet from').fill('21:00');
  await p.getByLabel('Quiet until').fill('07:00');
  await p.getByLabel('Text message').uncheck();
  await p.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(p.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
  await p.reload();
  await expect(p.getByLabel('Quiet from')).toHaveValue('21:00');
  await expect(p.getByLabel('Text message')).not.toBeChecked();
  await axe(p);
});

test('a student is given a sign-in and sees their own school work but not the fees', async ({ browser }) => {
  await nav(page, 'Students');
  await page.getByRole('link', { name: 'Divya' }).click();
  await page.getByRole('button', { name: 'Give Divya a sign-in' }).click();
  await dialog(page).getByLabel("Student's email address").fill('divya.student@example.test');
  await dialog(page).getByRole('button', { name: 'Send invitation' }).click();
  await expect(dialog(page)).toHaveCount(0);

  const { context, tab } = await invitedPerson(browser);
  try {
    await signInAs(tab, 'divya.student@example.test');
    await expect(tab).toHaveURL(/\/portal$/);
    await expect(tab.getByText('Mathematics: Fractions worksheet')).toBeVisible();
    await expect(tab.getByRole('heading', { name: 'Fees' })).toHaveCount(0);
    await expect(tab.getByRole('button', { name: 'Ask for leave' })).toHaveCount(0);
    await axe(tab);
  } finally {
    await context.close();
  }
});

test('a parent signs in with a text message code and asks for leave, and the office sees the request', async ({ browser }) => {
  const context = await browser.newContext();
  const p = await context.newPage();
  try {
    await p.goto('/login');
    await p.getByRole('button', { name: 'Use a text message code instead' }).click();
    await p.getByLabel('Mobile number (with country code)').fill('+919812300001');
    await p.getByRole('button', { name: 'Send code' }).click();
    await expect(p.getByRole('status')).toContainText('a code is on its way');
    let code = '';
    await expect.poll(async () => (code = await (await fetch('http://localhost:3199/last-code')).text())).toMatch(/^\d{6}$/);
    await p.getByLabel('Code from the text message').fill(code);
    await p.getByRole('button', { name: 'Verify' }).click();
    await expect(p).toHaveURL(/\/portal$/);

    await p.getByRole('button', { name: 'Ask for leave' }).click();
    await dialog(p).getByLabel('First day away').fill(inIndia(2));
    await dialog(p).getByLabel('Last day away').fill(inIndia(3));
    await dialog(p).getByLabel('Reason').fill('Cousin\'s wedding');
    await save(p);
    await expect(p.getByText('Waiting for the school')).toBeVisible();
    await axe(p);

    await nav(page, 'Students');
    await page.getByRole('link', { name: 'Divya' }).click();
    // The link navigates client-side: reloading before the URL changes would reload the list instead.
    await expect(page).toHaveURL(/\/app\/students\/[\w-]+$/);
    await page.reload();
    await expect(page.getByText('Cousin\'s wedding')).toBeVisible();
  } finally {
    await context.close();
  }
});

test('a worksheet is attached to homework and the parent downloads it', async () => {
  const t = teacher.tab;
  await t.getByRole('button', { name: 'Back to homework' }).click();
  await row(t, /Fractions worksheet/).getByRole('button', { name: 'Files' }).click();
  await dialog(t).getByLabel('Add a file').setInputFiles({ name: 'worksheet.pdf', mimeType: 'application/pdf', buffer: pdf() });
  await expect(dialog(t).getByRole('button', { name: 'Download worksheet.pdf' })).toBeVisible({ timeout: 45_000 });
  await dialog(t).getByRole('button', { name: 'Close' }).click();
  // The next test carries on from the class list.
  await row(t, /Fractions worksheet/).getByRole('button', { name: 'Class list' }).click();

  const p = parent.tab;
  await p.reload();
  const [file] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Download worksheet.pdf' }).click()]);
  expect(file.suggestedFilename()).toBe('worksheet.pdf');
  await axe(p);
});

test('study material stays hidden until the teacher shows it to parents', async () => {
  const t = teacher.tab;
  await t.getByRole('button', { name: 'Back to homework' }).click();
  await t.getByRole('button', { name: 'Add study material' }).click();
  await dialog(t).getByLabel('Title').fill('Fractions explained');
  await dialog(t).getByLabel('Link').fill('https://example.test/fractions');
  await save(t);
  const material = row(t, /Fractions explained/);
  await expect(material).toBeVisible();
  const p = parent.tab;
  await p.reload();
  await expect(p.getByText('Mathematics: Fractions worksheet')).toBeVisible();
  await expect(p.getByText('Fractions explained')).toHaveCount(0);

  await material.getByRole('button', { name: 'Show to parents' }).click();
  await expect(material.getByRole('button', { name: 'Hide from parents' })).toBeVisible();
  await p.reload();
  await expect(p.getByRole('link', { name: 'Mathematics: Fractions explained' })).toBeVisible();
});

test('an exam is scheduled and the teacher enters the marks', async ({ browser }) => {
  await nav(page, 'Calendar');
  await page.getByLabel('Academic year').selectOption({ label: 'This year' });
  await page.getByRole('button', { name: 'Add term' }).click();
  await dialog(page).getByLabel('Name').fill('Term 2');
  await dialog(page).getByLabel('Starts on').fill(inIndia(-30));
  await dialog(page).getByLabel('Ends on').fill(inIndia(60));
  await save(page);
  await expect(row(page, /Term 2/)).toBeVisible();

  await nav(page, 'Exams');
  await page.getByRole('button', { name: 'Add grading scheme' }).click();
  await dialog(page).getByLabel('Name').fill('School grades');
  await dialog(page).getByRole('textbox', { name: /One grade per line/ }).fill('A 75-100\nB 50-74\nC 33-49\nD 0-32');
  await save(page);
  // Held open, so that it finishes after the next form has been opened: that must not close the form.
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/grading-scheme', async (route) => {
    await held;
    await route.continue();
  });
  await row(page, /School grades/).getByRole('button', { name: 'Use for this year' }).click();
  await page.getByRole('button', { name: 'Add subject to a class' }).click();
  await expect(dialog(page)).toBeVisible();
  const saved = page.waitForResponse((r) => r.url().includes('/grading-scheme') && r.request().method() === 'PUT');
  release();
  expect((await saved).ok()).toBe(true);
  await page.waitForTimeout(1000);
  await expect(dialog(page)).toBeVisible();
  await page.unroute('**/grading-scheme');
  await dialog(page).getByLabel('Class').selectOption({ label: 'VII' });
  await dialog(page).getByLabel('Subject').selectOption({ label: 'Mathematics' });
  await save(page);
  await expect(row(page, /VII.*Mathematics/)).toBeVisible();

  await page.getByRole('button', { name: 'Add exam' }).click();
  await dialog(page).getByLabel('Name').fill('Final exam');
  await dialog(page).getByLabel('Term').selectOption({ label: 'Term 2' });
  await dialog(page).getByLabel('Type').selectOption('FINAL');
  await dialog(page).getByLabel('Share of the annual result (%)').fill('100');
  await save(page);
  const exam = row(page, /Final exam/);
  await exam.getByRole('button', { name: 'Add paper' }).click();
  await dialog(page).getByLabel('Class and subject').selectOption({ label: 'VII Mathematics' });
  await dialog(page).getByLabel('Date').fill(inIndia(7));
  await dialog(page).getByLabel('Starts at').fill('09:00');
  await dialog(page).getByLabel('Minutes').fill('120');
  await dialog(page).getByLabel('Maximum marks').fill('80');
  await dialog(page).getByLabel('Marks needed to pass').fill('27');
  await save(page);
  await exam.getByRole('button', { name: 'Publish date sheet' }).click();
  await expect(exam.getByRole('button', { name: 'Publish date sheet' })).toHaveCount(0);

  // Seating, and the admit cards that carry it.
  await exam.getByRole('button', { name: 'Seating' }).click();
  await dialog(page).getByLabel(/H1, Assembly hall/).check();
  await dialog(page).getByRole('button', { name: 'Plan seating' }).click();
  await expect(dialog(page).getByRole('row', { name: /H1.*Divya/ })).toBeVisible();
  await axe(page);
  const [admit] = await Promise.all([page.waitForEvent('download'), dialog(page).getByRole('link', { name: 'Download admit cards for this class' }).click()]);
  expect(await admit.failure()).toBeNull();
  await dialog(page).getByRole('button', { name: 'Close' }).click();

  for (const step of ['Start exam', 'Open marks entry']) {
    await exam.getByRole('button', { name: step }).click();
    await expect(exam.getByRole('button', { name: step })).toHaveCount(0);
  }
  await expect(exam).toContainText('Teachers entering marks');
  await axe(page);

  const t = teacher.tab;
  await nav(t, 'Exams');
  await row(t, /Final exam.*VII C.*Mathematics/).getByRole('button', { name: 'Enter marks' }).click();
  await t.getByLabel('Marks for Divya').fill('60');
  await t.getByRole('button', { name: 'Save marks' }).click();
  await expect(t.getByRole('status')).toContainText('Marks saved.');
  await axe(t);

  await exam.getByRole('button', { name: 'Close marks entry' }).click();
  await expect(exam.getByRole('button', { name: 'Close marks entry' })).toHaveCount(0);

  // Moderation: look over the marks and record why one was checked.
  // The administrator cannot change marks; the examination coordinator can.
  await expect(exam.getByRole('button', { name: 'Review marks' })).toHaveCount(0);
  const coordinator = await staffMember(browser, 'esha@school.test', 'Esha', 'Examination Coordinator');
  try {
    const c = coordinator.tab;
    await nav(c, 'Exams');
    await row(c, /Final exam/).getByRole('button', { name: 'Review marks' }).click();
    await expect(dialog(c).getByRole('row', { name: /Divya.*60\/80/ })).toBeVisible();
    await dialog(c).getByRole('button', { name: 'Change marks for Divya' }).click();
    await dialog(c).getByLabel('Why is it being changed?').fill('Re-added the script; no change.');
    await save(c);
    await expect(dialog(c).getByText('Re-added the script; no change.')).toBeVisible();
    await dialog(c).getByRole('button', { name: 'Close' }).click();
  } finally {
    await coordinator.context.close();
  }

  await nav(page, 'Exams');
  await exam.getByRole('button', { name: 'Approve marks' }).click();
  await expect(exam.getByRole('button', { name: 'Approve marks' })).toHaveCount(0);
  await expect(exam).toContainText('Approved');

  await exam.getByRole('button', { name: 'Rank list' }).click();
  await dialog(page).getByLabel('Class').selectOption({ label: 'VII' });
  await expect(dialog(page).getByRole('row', { name: /1.*Divya.*60\/80.*75%/ })).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Close' }).click();
});

test('a report card is calculated, approved and published, and only then seen at home', async () => {
  await nav(page, 'Report cards');
  await page.getByLabel('Section').selectOption({ label: 'VII C' });
  await page.getByRole('button', { name: 'Calculate' }).click();
  const card = row(page, /Divya/);
  await expect(card).toContainText('75%');
  await expect(card).toContainText('Passed');

  const t = teacher.tab;
  await nav(t, 'Report cards');
  await row(t, /Divya/).getByRole('button', { name: 'Remarks' }).click();
  await dialog(t).getByLabel('Remarks').fill('Works carefully and asks good questions.');
  await save(t);
  await expect(row(t, /Divya/)).toContainText('asks good questions');
  await expect(t.getByRole('button', { name: 'Calculate' })).toHaveCount(0);
  await axe(t);

  await page.reload();
  await page.getByLabel('Section').selectOption({ label: 'VII C' });
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await expect(card).toContainText('Waiting for approval');
  await approveAsPrincipal('Report cards for VII C');

  const p = parent.tab;
  await p.reload();
  await expect(p.getByText('No report cards have been published yet.')).toBeVisible();

  const head = principal.tab;
  await nav(head, 'Report cards');
  await head.getByLabel('Section').selectOption({ label: 'VII C' });
  await head.getByRole('button', { name: 'Publish to parents' }).click();
  await expect(row(head, /Divya/)).toContainText('Published');
  await axe(head);

  await p.reload();
  await expect(p.getByText('75%, A').first()).toBeVisible();
  await expect(p.getByText('Works carefully and asks good questions.')).toBeVisible();
  const [download] = await Promise.all([p.waitForEvent('download'), p.getByRole('link', { name: /^Download/ }).first().click()]);
  expect(await download.failure()).toBeNull();
});

test('a transfer certificate waits for the fees; a bonafide certificate reaches the parent', async () => {
  await nav(page, 'Certificates');
  await page.getByRole('button', { name: 'Prepare a certificate' }).click();
  const student = dialog(page).getByLabel('Student');
  await expect(student.locator('option', { hasText: 'Divya' })).toHaveCount(1);
  await student.selectOption({ label: (await student.locator('option', { hasText: 'Divya' }).innerText()).trim() });
  await dialog(page).getByLabel('Type').selectOption('TRANSFER');
  await dialog(page).getByLabel('Purpose').fill('Family is moving to Pune');
  await save(page);
  await expect(dialog(page).getByRole('alert')).toContainText('in fees is outstanding');

  await dialog(page).getByLabel('Type').selectOption('BONAFIDE');
  await dialog(page).getByLabel('Purpose').fill('Passport application');
  await save(page);
  const certificate = row(page, /BONAFIDE\/.*Divya/);
  await expect(certificate).toContainText('Waiting for approval');
  await approveAsPrincipal('Bonafide certificate for Divya');
  await page.reload();
  await certificate.getByRole('button', { name: 'Issue' }).click();
  await expect(certificate).toContainText('Issued');
  await axe(page);

  const p = parent.tab;
  await p.reload();
  await expect(p.getByRole('link', { name: 'Download Bonafide certificate' })).toBeVisible();
});

test('a verification code nobody issued is not called genuine, and needs no sign-in to check', async ({ browser }) => {
  const context = await browser.newContext();
  const stranger = await context.newPage();
  try {
    await stranger.goto('/verify/made-up-code');
    await expect(stranger.getByRole('heading', { name: 'We could not verify this document' })).toBeVisible();
    await axe(stranger);
  } finally {
    await context.close();
  }
});

test('a circular is visible to staff only after approval', async () => {
  await nav(page, 'Circulars');
  await page.getByRole('button', { name: 'Write a circular' }).click();
  await dialog(page).getByLabel('Title').fill('Winter uniform');
  await dialog(page).getByRole('textbox', { name: 'Text' }).fill('Blazers are worn from 1 January.');
  await save(page);
  const circular = row(page, /Winter uniform/);
  await circular.getByRole('button', { name: 'Send for approval' }).click();
  await expect(circular).toContainText('Waiting for approval');

  const t = teacher.tab;
  await nav(t, 'Circulars');
  await expect(t.getByText('Nothing has been published yet.')).toBeVisible();
  await approveAsPrincipal('Winter uniform');
  await t.reload();
  await row(t, /Winter uniform/).getByRole('button', { name: 'Read' }).click();
  await expect(dialog(t)).toContainText('Blazers are worn from 1 January.');
  await axe(t);
  await dialog(t).getByRole('button', { name: 'Close' }).click();
});

test('a published school event appears on the parent\'s calendar', async () => {
  await nav(page, 'Events');
  await page.getByRole('button', { name: 'Add event' }).click();
  await dialog(page).getByLabel('Event').fill('Annual sports day');
  await dialog(page).getByLabel('Starts').fill(`${inIndia(12)}T09:00`);
  await dialog(page).getByLabel('Ends').fill(`${inIndia(12)}T13:00`);
  await save(page);
  const event = row(page, /Annual sports day/);
  await expect(event).toContainText('Draft');
  const p = parent.tab;
  await p.reload();
  await expect(p.getByRole('heading', { name: 'Coming up' })).toBeVisible();
  await expect(p.getByText('Annual sports day')).toHaveCount(0);

  await event.getByRole('button', { name: 'Publish' }).click();
  await expect(event).toContainText('Published');
  await axe(page);
  await p.reload();
  await expect(p.getByText('Annual sports day').first()).toBeVisible();
  await axe(p);
});

test('an event is edited for chosen classes', async () => {
  await nav(page, 'Events');
  await page.getByRole('button', { name: 'Edit Annual sports day' }).click();
  await dialog(page).getByLabel('Event').fill('Annual sports day, senior classes');
  await dialog(page).getByLabel('Who it is for').selectOption({ label: 'Parents of chosen classes' });
  await save(page);
  await expect(dialog(page).getByRole('alert')).toContainText('Choose at least one class.');
  await dialog(page).getByLabel('VII', { exact: true }).check();
  await save(page);
  await expect(row(page, /Annual sports day, senior classes.*Parents of some classes/)).toBeVisible();
  await axe(page);
});

test('the parent sees the week\'s timetable', async () => {
  const p = parent.tab;
  await p.getByText('Monday', { exact: true }).click();
  await expect(p.getByText('08:30 to 09:15: Mathematics, Kavya Nair')).toBeVisible();
});

test('a promotion list is approved, and students still do not move until the year is closing', async () => {
  await nav(page, 'Academics');
  await page.getByRole('button', { name: 'Add class' }).click();
  await dialog(page).getByLabel('Name').fill('VIII');
  await dialog(page).getByLabel('Level').fill('8');
  await dialog(page).getByLabel('Stage').selectOption('MIDDLE');
  await save(page);
  await expect(row(page, /VIII/).first()).toBeVisible();
  await page.getByLabel('Academic year').selectOption({ label: '2027-28' });
  await page.getByRole('button', { name: 'Add section' }).click();
  await dialog(page).getByLabel('Class').selectOption({ label: 'VIII' });
  await dialog(page).getByLabel('Name').fill('C');
  await dialog(page).getByLabel('Seats').fill('40');
  await save(page);
  await expect(row(page, /VIII C/)).toBeVisible();

  await nav(page, 'Promotion');
  await page.getByRole('button', { name: 'New promotion list' }).click();
  await dialog(page).getByLabel('From year').selectOption({ label: 'This year' });
  await dialog(page).getByLabel('To year').selectOption({ label: '2027-28' });
  await save(page);
  await row(page, /This year.*2027-28/).getByRole('button', { name: 'Open' }).click();
  // Divya has a term result but no published annual one, so the list does not guess.
  const divya = row(page, /Divya/);
  await expect(divya).toContainText(/Decide later|Move up/);
  await divya.getByRole('button', { name: 'Change' }).click();
  await dialog(page).getByLabel('Decision').selectOption('PROMOTE');
  await dialog(page).getByLabel('Next year').selectOption({ label: 'VIII C' });
  await save(page);
  await expect(divya).toContainText('VIII C');
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await approveAsPrincipal('Promotion from This year to 2027-28');
  await page.reload();
  await row(page, /This year.*2027-28/).getByRole('button', { name: 'Open' }).click();
  await page.getByRole('button', { name: 'Move students' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Start closing that year first' })).toBeVisible();
  await expect(divya).not.toContainText('Moved');
  await axe(page);

  await teacher.context.close();
  await parent.context.close();
});

// Phase 4: running the campus. The Principal is still signed in from the earlier phases.

let hr: { context: BrowserContext; tab: Page };
let books: { context: BrowserContext; tab: Page };
let family: { context: BrowserContext; tab: Page };

async function signedIn(browser: Browser, email: string) {
  const context = await browser.newContext();
  const tab = await context.newPage();
  await tab.goto('/login');
  await signInAs(tab, email);
  await expect(tab).toHaveURL(/\/(app|portal)$/);
  return { context, tab };
}

test('a book is lent to a student, and the parent can see it is out', async ({ browser }) => {
  await nav(page, 'Library');
  await page.getByRole('button', { name: 'Set lending rules' }).click();
  await dialog(page).getByLabel('Books at once').fill('2');
  await dialog(page).getByLabel('Days').fill('14');
  await dialog(page).getByLabel('Renewals').fill('1');
  await save(page);
  await expect(row(page, /Students.*2.*14/)).toBeVisible();

  await page.getByRole('button', { name: 'Add a title' }).click();
  await dialog(page).getByLabel('Title').fill('Malgudi Days');
  await dialog(page).getByLabel('Author').fill('R. K. Narayan');
  await dialog(page).getByLabel('Category').fill('Fiction');
  await save(page);
  await row(page, /Malgudi Days/).getByRole('button', { name: 'Add a copy' }).click();
  await dialog(page).getByLabel('Book number').fill('LIB-001');
  await save(page);
  await expect(row(page, /Malgudi Days/)).toContainText('1 of 1');

  const students = (await (await page.request.get('/api/v1/students?limit=100')).json()) as { items: { firstName: string; admissionNo: string }[] };
  const divya = students.items.find((s) => s.firstName === 'Divya')!;
  await page.getByRole('button', { name: 'Lend a book' }).click();
  await dialog(page).getByLabel('Book number').fill('LIB-001');
  await dialog(page).getByLabel('Admission number').fill(divya.admissionNo);
  await dialog(page).getByRole('button', { name: 'Lend' }).click();
  await expect(row(page, /LIB-001.*Malgudi Days.*Divya/)).toBeVisible();
  await axe(page);
  // With the only copy out, others can queue for it. Finance, not the library, sets what a lost copy costs.
  await expect(row(page, /Malgudi Days.*0 of 1/).getByRole('button', { name: 'Reserve a book' })).toBeVisible();

  family = await signedIn(browser, 'ramesh@example.test');
  await expect(family.tab.getByRole('heading', { name: 'Library books' })).toBeVisible();
  await expect(family.tab.getByText('Malgudi Days')).toBeVisible();

  await page.getByRole('button', { name: 'Take a book back' }).click();
  await dialog(page).getByLabel('Book number').fill('LIB-001');
  await save(page);
  await expect(page.getByText('No books are out.')).toBeVisible();
  await family.tab.reload();
  await expect(family.tab.getByRole('heading', { name: 'Tell the school' })).toBeVisible();
  await expect(family.tab.getByText('Malgudi Days')).toHaveCount(0);
});

test('a child leaves early only on an approved pass, with their own guardian', async () => {
  await nav(page, 'Front desk');
  await expect(page.getByText('Nobody has a pass to leave right now.')).toBeVisible();
  await page.getByRole('button', { name: 'New early-exit pass' }).click();
  const student = dialog(page).getByLabel('Student');
  await student.selectOption({ label: (await student.locator('option', { hasText: 'Divya' }).innerText()).trim() });
  await expect(dialog(page).getByLabel('Leaving with').locator('option')).toHaveText(['Ramesh']);
  await dialog(page).getByLabel('Reason').fill('Dentist appointment');
  const local = (minutes: number) => new Date(Date.now() + minutes * 60_000 + 330 * 60_000).toISOString().slice(0, 16);
  await dialog(page).getByLabel('Valid from').fill(local(-30));
  await dialog(page).getByLabel('Valid until').fill(local(120));
  await save(page);
  await expect(row(page, /Divya.*Dentist appointment.*Waiting for approval/)).toBeVisible();
  await expect(page.getByText('Nobody has a pass to leave right now.')).toBeVisible();

  const head = principal.tab;
  await nav(head, 'Front desk');
  await row(head, /Dentist appointment/).getByRole('button', { name: 'Approve' }).click();
  await expect(row(head, /Dentist appointment/)).toContainText('Approved');

  await page.reload();
  await page.getByRole('button', { name: /^Let Divya/ }).click();
  await expect(row(page, /Dentist appointment/)).toContainText('Has left');
  await expect(page.getByText('Nobody has a pass to leave right now.')).toBeVisible();
  await axe(page);
});

test('goods leave on an approved pass that the guard finds by its number', async () => {
  await nav(page, 'Front desk');
  await page.getByRole('button', { name: 'New goods pass' }).click();
  await dialog(page).getByLabel('What the goods are').fill('Two projectors for repair');
  await dialog(page).getByLabel('Who is carrying them').fill('Service van');
  await dialog(page).getByLabel('Reason').fill('Lamp replacement');
  await dialog(page).getByLabel('They will come back').check();
  const local = (minutes: number) => new Date(Date.now() + minutes * 60_000 + 330 * 60_000).toISOString().slice(0, 16);
  await dialog(page).getByLabel('Valid from').fill(local(-30));
  await dialog(page).getByLabel('Valid until').fill(local(120));
  await save(page);
  const mine = row(page, /Two projectors.*Waiting for approval/);
  await expect(mine).toBeVisible();
  const number = (await mine.innerText()).match(/MP\/\d{4}\/\d{5}/)![0];

  const head = principal.tab;
  await nav(head, 'Front desk');
  await head.reload();
  await row(head, /Two projectors/).getByRole('button', { name: `Approve ${number}` }).click();
  await expect(row(head, /Two projectors/)).toContainText('Approved');

  await page.reload();
  await row(page, /Two projectors/).getByRole('button', { name: `Show the code for ${number}` }).click();
  await expect(dialog(page).getByRole('img', { name: `QR code for ${number}` })).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Close' }).click();

  await page.getByLabel('Pass number (scan the code or type it)').fill(number);
  await page.getByRole('button', { name: 'Find the pass' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Two projectors for repair' })).toBeVisible();
  await page.getByRole('button', { name: 'Let it through' }).click();
  await expect(row(page, /Two projectors/)).toContainText('Out');

  await page.getByLabel('Pass number (scan the code or type it)').fill('GP/2026/99999');
  await page.getByRole('button', { name: 'Find the pass' }).click();
  await expect(page.getByText('This record does not exist.')).toBeVisible();
  await axe(page);
});

test('a parent raises a confidential complaint and sees the reply, but not the school\'s notes', async () => {
  const p = family.tab;
  await p.getByRole('button', { name: 'Raise a complaint' }).click();
  await dialog(p).getByLabel('What is it about?').selectOption('STAFF_CONDUCT');
  await dialog(p).getByLabel('Subject').fill('Remarks made in class');
  await dialog(p).getByLabel('What happened?').fill('My daughter came home upset on Tuesday.');
  await dialog(p).getByRole('button', { name: 'Send' }).click();
  await expect(p.getByText('Remarks made in class')).toBeVisible();

  const head = principal.tab;
  await nav(head, 'Complaints');
  await row(head, /Remarks made in class \(confidential\)/).getByRole('button', { name: 'Open' }).click();
  await head.getByRole('button', { name: 'Reply' }).click();
  await dialog(head).getByLabel('Message').fill('Speak to the class teacher first.');
  await dialog(head).getByLabel(/Internal note/).check();
  await save(head);
  await expect(head.getByText('Speak to the class teacher first.')).toBeVisible();
  await head.getByRole('button', { name: 'Reply' }).click();
  await dialog(head).getByLabel('Message').fill('Thank you for telling us. I will call you this afternoon.');
  await save(head);
  await expect(head.getByText('I will call you this afternoon.')).toBeVisible();
  await axe(head);

  await p.reload();
  await p.getByRole('button', { name: 'Replies' }).click();
  await expect(p.getByText('I will call you this afternoon.')).toBeVisible();
  await expect(p.getByText('Speak to the class teacher first.')).toHaveCount(0);
  await axe(p);
  await family.context.close();
});

test('something is ordered, approved, delivered, billed and paid for', async ({ browser }) => {
  books = await staffMember(browser, 'vikas@school.test', 'Vikas', 'Accountant');
  const a = books.tab;

  await nav(page, 'Purchasing');
  await page.getByRole('button', { name: 'Add an item' }).click();
  await dialog(page).getByLabel('Code').fill('PAPER-A4');
  await dialog(page).getByLabel('Name').fill('A4 paper');
  await dialog(page).getByLabel('Unit').fill('reams');
  await dialog(page).getByLabel('Warn when fewer than').fill('10');
  await save(page);
  await expect(row(page, /PAPER-A4/)).toContainText('Running low');

  await nav(a, 'Purchasing');
  await a.getByRole('button', { name: 'Add a vendor' }).click();
  await dialog(a).getByLabel('Code').fill('V001');
  await dialog(a).getByLabel('Name').fill('Pune School Supplies');
  await save(a);
  await a.getByRole('button', { name: 'New order' }).click();
  await dialog(a).getByLabel('Quantity', { exact: true }).fill('40');
  await dialog(a).getByLabel('Price of one, in rupees').fill('250');
  await dialog(a).getByRole('button', { name: 'Send for approval' }).click();
  await expect(row(a, /PO\/.*Pune School Supplies.*10,000.*Waiting for approval/)).toBeVisible();

  await approveAsPrincipal('to Pune School Supplies');

  await page.reload();
  await row(page, /PO\//).getByRole('button', { name: 'Open' }).click();
  await page.getByRole('button', { name: 'Record delivery' }).click();
  await dialog(page).getByLabel('How many are good').fill('40');
  await save(page);
  await expect(row(page, /PAPER-A4/)).toContainText('40 reams');
  await expect(row(page, /PAPER-A4/)).not.toContainText('Running low');
  await axe(page);

  // The shelf is counted, and two reams turn out to be missing.
  await page.getByRole('button', { name: 'Count the stock' }).click();
  await dialog(page).getByLabel('A4 paper, counted (reams)').fill('38');
  await dialog(page).getByLabel('Note on this count').fill('Year-end count');
  await dialog(page).getByRole('button', { name: 'Count the stock' }).click();
  await expect(row(page, /PAPER-A4/)).toContainText('38 reams');

  await a.reload();
  await row(a, /PO\//).getByRole('button', { name: 'Open' }).click();
  await a.getByRole('button', { name: 'Record a bill' }).click();
  await dialog(a).getByLabel('Bill number').fill('PSS/771');
  await dialog(a).getByLabel('Amount in rupees').fill('10000');
  await save(a);
  const bill = row(a, /PSS\/771/);
  await expect(bill).toContainText('To be paid');
  await bill.getByRole('button', { name: 'Mark as paid' }).click();
  await expect(bill).toContainText('Paid');
  await axe(a);
});

test('a teacher asks for leave, HR approves it, and the balance goes down', async ({ browser }) => {
  hr = await staffMember(browser, 'hema@school.test', 'Hema', 'HR Manager');
  const h = hr.tab;
  await nav(h, 'Staff admin');
  await h.getByRole('button', { name: 'Add a type of leave' }).click();
  await dialog(h).getByLabel('Code').fill('CL');
  await dialog(h).getByLabel('Name').fill('Casual leave');
  await dialog(h).getByLabel('Days a year').fill('8');
  await save(h);
  await expect(row(h, /CL.*Casual leave.*8/)).toBeVisible();

  const t = await signedIn(browser, 'kavya@school.test');
  try {
    await nav(t.tab, 'My work');
    await t.tab.getByRole('button', { name: 'Ask for leave' }).click();
    await dialog(t.tab).getByLabel('First day').fill(schoolDay);
    await dialog(t.tab).getByLabel('Last day').fill(schoolDay);
    await dialog(t.tab).getByLabel('Reason').fill('Family function');
    await save(t.tab);
    await expect(row(t.tab, /Casual leave.*Waiting/)).toBeVisible();

    await h.reload();
    await row(h, /Kavya Nair.*Family function/).getByRole('button', { name: 'Approve' }).click();
    await expect(h.getByText('No leave requests are waiting.')).toBeVisible();
    await axe(h);

    await t.tab.reload();
    await expect(row(t.tab, /Casual leave.*Approved/)).toBeVisible();
    await t.tab.getByRole('button', { name: 'Ask for leave' }).click();
    await expect(dialog(t.tab).getByLabel('Type of leave')).toContainText('7 days left');
    await axe(t.tab);
    await dialog(t.tab).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(t.tab.getByRole('button', { name: /Cancel leave from/ })).toBeVisible();
  } finally {
    await t.context.close();
  }
});

test('a month of salaries goes through HR, the Accountant and the Principal before it is paid', async ({ browser }) => {
  const lastMonth = (() => {
    const [y, m] = inIndia(0).split('-').map(Number);
    return new Date(Date.UTC(y!, m! - 2, 1)).toISOString().slice(0, 7);
  })();
  const h = hr.tab;
  const a = books.tab;

  await nav(h, 'Staff admin');
  await h.getByRole('button', { name: 'Close a month' }).click();
  await dialog(h).getByLabel('Month').fill(lastMonth);
  await save(h);
  await expect(row(h, new RegExp(lastMonth))).toBeVisible();

  await nav(h, 'Payroll');
  await h.getByRole('button', { name: 'Add a part' }).click();
  await dialog(h).getByLabel('Code').fill('BASIC');
  await dialog(h).getByLabel('Name').fill('Basic pay');
  await save(h);
  await expect(row(h, /BASIC.*Basic pay.*Earning/)).toBeVisible();
  // The school supplies its own rate for provident fund: 12% of basic pay.
  await h.getByRole('button', { name: 'Add a part' }).click();
  await dialog(h).getByLabel('Code').fill('PF');
  await dialog(h).getByLabel('Name').fill('Provident fund');
  await dialog(h).getByLabel('Type').selectOption('DEDUCTION');
  await save(h);
  await expect(row(h, /PF.*Provident fund/)).toBeVisible();
  await h.getByRole('button', { name: 'Add a percentage rule' }).click();
  await dialog(h).getByLabel('Code', { exact: true }).fill('PF12');
  await dialog(h).getByLabel('Name', { exact: true }).fill('Provident fund rule');
  await dialog(h).getByLabel('Works out this deduction or contribution').selectOption({ label: 'Provident fund' });
  await dialog(h).getByLabel(/Earnings it is worked out on/).fill('BASIC');
  await dialog(h).getByLabel('Percent', { exact: true }).fill('12');
  await save(h);
  await expect(row(h, /Provident fund rule.*12% of BASIC/)).toBeVisible();
  await axe(h);
  for (const name of ['Meera Iyer', 'Kavya Nair']) {
    await row(h, new RegExp(name)).getByRole('button', { name: 'Set salary' }).click();
    await dialog(h).getByLabel('Applies from').fill(inIndia(-500));
    await dialog(h).getByLabel('Basic pay, rupees a month').fill('30000');
    await save(h);
    await expect(dialog(h)).toHaveCount(0);
  }
  await h.getByRole('button', { name: 'Prepare a month' }).click();
  await dialog(h).getByLabel('Month').fill(lastMonth);
  await save(h);
  await row(h, new RegExp(`${lastMonth}.*Draft`)).getByRole('button', { name: 'Open' }).click();
  await expect(row(h, /Kavya Nair.*₹/)).toBeVisible();
  await expect(h.getByRole('button', { name: 'Verify and send to Principal' })).toHaveCount(0);
  await h.getByRole('button', { name: 'Ready for the Accountant' }).click();
  await expect(h.getByRole('heading', { name: `Payroll for ${lastMonth}: Ready to verify` })).toBeVisible();
  await axe(h);

  await nav(a, 'Payroll');
  await row(a, new RegExp(lastMonth)).getByRole('button', { name: 'Open' }).click();
  await a.getByRole('button', { name: 'Verify and send to Principal' }).click();
  await expect(a.getByRole('heading', { name: `Payroll for ${lastMonth}: Waiting` })).toHaveCount(0);
  await expect(a.getByRole('button', { name: 'Post to the books' })).toHaveCount(0);

  await approveAsPrincipal(`Payroll for ${lastMonth}`);

  await a.reload();
  await row(a, new RegExp(lastMonth)).getByRole('button', { name: 'Open' }).click();
  await a.getByRole('button', { name: 'Post to the books' }).click();
  await a.getByRole('button', { name: 'Mark as paid' }).click();
  await expect(a.getByRole('heading', { name: `Payroll for ${lastMonth}: Paid` })).toBeVisible();
  await expect(a.getByText(/Not in the bank file/)).toBeVisible();
  const [printed] = await Promise.all([a.waitForEvent('download'), a.getByRole('link', { name: /Download the payslip of/ }).first().click()]);
  expect(await printed.failure()).toBeNull();

  const t = await signedIn(browser, 'kavya@school.test');
  try {
    await nav(t.tab, 'My work');
    await expect(row(t.tab, new RegExp(lastMonth))).toBeVisible();
    const [slip] = await Promise.all([t.tab.waitForEvent('download'), t.tab.getByRole('link', { name: `Download the payslip for ${lastMonth}` }).click()]);
    expect(slip.suggestedFilename()).toBe(`payslip-${lastMonth}.pdf`);
    expect(await slip.failure()).toBeNull();
  } finally {
    await t.context.close();
  }
  await books.context.close();
  await hr.context.close();
});

test('only the nurse opens a medical record', async ({ browser }) => {
  await expect(page.getByRole('link', { name: 'Medical room' })).toHaveCount(0);
  await expect(principal.tab.getByRole('link', { name: 'Medical room' })).toHaveCount(0);
  const nurse = await staffMember(browser, 'sara@school.test', 'Sara', 'School Nurse / Medical Officer');
  const n = nurse.tab;
  try {
    await nav(n, 'Medical room');
    await n.getByLabel('Find a student by name or admission number').fill('Div');
    await row(n, /Divya/).getByRole('button', { name: 'Open' }).click();
    await expect(n.getByText('No medical details recorded.')).toBeVisible();
    await n.getByRole('button', { name: 'Edit medical details' }).click();
    await dialog(n).getByLabel('Allergies').fill('Peanuts');
    await dialog(n).getByLabel('What a teacher must know in an emergency').fill('Peanut allergy. Call the office at once.');
    await save(n);
    await expect(n.locator('dl')).toContainText('Peanuts');
    await axe(n);
  } finally {
    await nurse.context.close();
  }
});

test('cards are issued for a class, and the Principal can alert every parent', async () => {
  await nav(page, 'ID cards');
  await page.getByRole('button', { name: 'Issue cards for a class' }).click();
  await dialog(page).getByLabel('Class').selectOption({ label: 'VII C (This year)' });
  await dialog(page).getByLabel('Valid until').fill(inIndia(200));
  await save(page);
  await expect(row(page, /SID\/.*Divya.*Current/)).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Print student cards' }).click()]);
  expect(await download.failure()).toBeNull();
  await axe(page);

  const head = principal.tab;
  await nav(head, 'Emergency alert');
  await head.getByRole('button', { name: 'Send an emergency alert' }).click();
  await dialog(head).getByLabel('Subject').fill('School closed tomorrow');
  await dialog(head).getByLabel('Message').fill('Heavy rain warning. Please keep children at home.');
  await dialog(head).getByRole('button', { name: 'Send now' }).click();
  await expect(dialog(head).getByRole('alert')).toBeVisible();
  await dialog(head).getByLabel('To all parents').check();
  await dialog(head).getByRole('button', { name: 'Send now' }).click();
  await expect(row(head, /School closed tomorrow/)).toBeVisible();
  await axe(head);
});

// Phase 5: the bus, the hostel and the canteen.

test('a bus run goes out, and cannot finish until every child is accounted for', async ({ browser }) => {
  await nav(page, 'Transport');
  await page.getByRole('button', { name: 'Add a bus' }).click();
  await dialog(page).getByLabel('Registration number').fill('MH12AB1234');
  await dialog(page).getByLabel('Seats').fill('30');
  await dialog(page).getByLabel('Insured until').fill(inIndia(200));
  await dialog(page).getByLabel('Fitness certificate until').fill(inIndia(200));
  await save(page);
  await expect(row(page, /MH12AB1234.*Can carry children/)).toBeVisible();
  await page.getByRole('button', { name: 'Add a route' }).click();
  await dialog(page).getByLabel('Code').fill('R1');
  await dialog(page).getByLabel('Name').fill('Baner');
  await dialog(page).getByRole('textbox', { name: /Stops in order/ }).fill('Baner Road\nAundh');
  await save(page);
  await page.getByRole('button', { name: 'Add a run' }).click();
  await dialog(page).getByLabel('Direction').selectOption('DROP');
  await dialog(page).getByLabel('Driver').selectOption({ label: 'Kavya Nair' });
  await dialog(page).getByLabel(/Leaves at/).fill('15:30');
  await save(page);
  const run = row(page, /Baner.*Home from school.*15:30/);
  await run.getByRole('button', { name: 'Give a child a seat' }).click();
  const child = dialog(page).getByLabel('Student');
  await child.selectOption({ label: (await child.locator('option', { hasText: 'Divya' }).innerText()).trim() });
  await save(page);
  await expect(run).toContainText('1 of 30');
  await run.getByRole('button', { name: 'Run it today' }).click();
  await expect(row(page, /Baner.*Not started.*0 of 1/)).toBeVisible();
  await axe(page);

  const driver = await signedIn(browser, 'kavya@school.test');
  const home = await signedIn(browser, 'ramesh@example.test');
  try {
    await driver.context.grantPermissions(['geolocation']);
    await driver.context.setGeolocation({ latitude: 18.559, longitude: 73.786 });
    const d = driver.tab;
    await d.goto('/app/my-trips');
    await d.getByRole('button', { name: 'Start trip' }).click();
    await expect(async () => {
      await home.tab.reload();
      await expect(home.tab.getByText(/MH12AB1234 is on its route/)).toBeVisible({ timeout: 3000 });
    }).toPass({ timeout: 45_000 });

    await d.getByRole('button', { name: 'End trip' }).click();
    await expect(d.getByRole('alert').filter({ hasText: 'Still to mark: Divya' })).toBeVisible();
    await d.getByRole('button', { name: 'Divya got off' }).click();
    await expect(d.getByText(/Got off/).first()).toBeVisible();
    await d.getByRole('button', { name: 'End trip' }).click();
    await expect(d.getByRole('alert').filter({ hasText: 'check that no child is still on it' })).toBeVisible();
    await d.getByLabel(/walked to the back of the bus/).check();
    await axe(d);
    await d.getByRole('button', { name: 'End trip' }).click();
    await expect(d.getByText('Finished')).toBeVisible();

    await home.tab.reload();
    await expect(home.tab.getByRole('heading', { name: 'Tell the school' })).toBeVisible();
    await expect(home.tab.getByText(/is on its route/)).toHaveCount(0);
  } finally {
    await driver.context.close();
    await home.context.close();
  }
});

test('a child with a bus seat is flagged until there is a bus fee, gets a fare for their stop, and can be taken off the bus', async ({ browser }) => {
  const clerk = await staffMember(browser, 'deepa@school.test', 'Deepa', 'Accountant');
  const a = clerk.tab;
  await nav(a, 'Invoices');
  await a.getByRole('button', { name: 'Generate invoices' }).click();
  await a.getByLabel('Academic year').selectOption({ label: 'This year' });
  await a.getByLabel('Month').fill(inIndia(0).slice(0, 7));
  await a.getByRole('button', { name: 'Preview' }).click();
  await expect(dialog(a).getByRole('alert')).toContainText('has a bus seat, but no bus fee applies');
  await expect(dialog(a).getByRole('alert')).toContainText('Divya');
  await axe(a);
  await dialog(a).getByRole('button', { name: 'Cancel' }).click();

  await nav(a, 'Fee set-up');
  await a.getByRole('button', { name: 'Add fee head' }).click();
  await a.getByLabel('Name').fill('Bus, near');
  await a.getByLabel('Short code').fill('BUS_NEAR');
  await dialog(a).locator('select[name="kind"]').selectOption('TRANSPORT');
  await save(a);
  await expect(row(a, /BUS_NEAR/)).toBeVisible();
  const stop = row(a, /Baner.*Baner Road/);
  await expect(stop).toContainText('General bus fee');
  await stop.getByRole('button', { name: 'Change fare' }).click();
  await dialog(a).getByLabel('Fare').selectOption({ label: 'Bus, near' });
  await save(a);
  await expect(a.getByRole('dialog')).toHaveCount(0);
  await expect(stop).toContainText('General bus fee');
  await approveAsPrincipal('Bus fare at Baner Road: Bus, near');
  await a.reload();
  await expect(stop).toContainText('Bus, near');
  await axe(a);
  await clerk.context.close();

  await nav(page, 'Transport');
  await row(page, /Baner.*Home from school.*15:30/).getByRole('button', { name: 'Children on it' }).click();
  const rider = row(page, /Divya.*No end date/);
  await rider.getByRole('button', { name: 'Take off the bus' }).click();
  await dialog(page).getByLabel('Their last day on the bus').fill(inIndia(0));
  await save(page);
  await expect(row(page, new RegExp(`Divya.*${inIndia(0)}.*${inIndia(0)}`))).toBeVisible();
  await axe(page);
});

test('a child moves into the hostel only after the Principal and the parent have both agreed', async ({ browser }) => {
  await nav(page, 'Hostel');
  await page.getByRole('button', { name: 'Add a hostel' }).click();
  await dialog(page).getByLabel('Name').fill('Tagore House');
  await save(page);
  await page.getByRole('button', { name: 'Add a bed' }).click();
  await dialog(page).getByLabel('Room').fill('B-204');
  await dialog(page).getByLabel('Bed number').fill('1');
  await save(page);
  await page.getByRole('button', { name: 'Apply for a child' }).click();
  const child = dialog(page).getByLabel('Student');
  await child.selectOption({ label: (await child.locator('option', { hasText: 'Divya' }).innerText()).trim() });
  await dialog(page).getByLabel('Academic year').selectOption({ label: 'This year' });
  await save(page);
  const place = row(page, /Divya/);
  await expect(place).toContainText('Waiting for the Principal');

  const head = principal.tab;
  await nav(head, 'Hostel');
  await row(head, /Divya.*Tagore House/).getByRole('button', { name: 'Approve' }).click();
  await expect(head.getByText('No hostel applications are waiting.')).toBeVisible();

  await page.reload();
  await place.getByRole('button', { name: 'Give a bed' }).click();
  await save(page);
  await expect(place).toContainText('B-204 / 1');
  await place.getByRole('button', { name: 'Move in' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'A parent has to give consent' })).toBeVisible();

  const home = await signedIn(browser, 'ramesh@example.test');
  try {
    await home.tab.getByRole('button', { name: 'I agree to my child living in the hostel' }).click();
    await expect(home.tab.getByText('You have given your consent.')).toBeVisible();
    await axe(home.tab);
  } finally {
    await home.context.close();
  }

  await page.reload();
  await place.getByRole('button', { name: 'Move in' }).click();
  await expect(place).toContainText('Living here');
  await page.reload();
  await page.getByRole('button', { name: 'Take roll call' }).click();
  await page.getByLabel('Where is Divya?').selectOption('PRESENT');
  await page.getByRole('button', { name: 'Submit roll call' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Roll call submitted.' })).toBeVisible();
  await axe(page);
});

test('hostel leave needs the parent, deposits are held, beds move, inspections are recorded and a rebate waits for the Principal', async ({ browser }) => {
  const local = (minutes: number) => new Date(Date.now() + minutes * 60_000 + 330 * 60_000).toISOString().slice(0, 16);
  await nav(page, 'Hostel');
  await page.getByRole('button', { name: 'Ask for a leave' }).click();
  await dialog(page).getByLabel('Child').selectOption({ label: 'Divya' });
  await dialog(page).getByLabel('From').fill(local(-30));
  await dialog(page).getByLabel('Until').fill(local(240));
  await dialog(page).getByLabel('Where to').fill('Market');
  await dialog(page).getByLabel('Reason').fill('Buying stationery');
  await save(page);
  await expect(row(page, /Divya.*Market.*Waiting for the parent/)).toBeVisible();

  const home = await signedIn(browser, 'ramesh@example.test');
  try {
    await home.tab.getByRole('button', { name: /^Agree to the leave from/ }).click();
    await expect(home.tab.getByText('Agreed').first()).toBeVisible();
    await axe(home.tab);
  } finally {
    await home.context.close();
  }
  await page.reload();
  await row(page, /Divya.*Market.*Agreed/).getByRole('button', { name: 'Mark Divya as gone out' }).click();
  await expect(row(page, /Divya.*Market.*Out/)).toBeVisible();
  await row(page, /Divya.*Market/).getByRole('button', { name: 'Mark Divya as back' }).click();
  await expect(row(page, /Divya.*Market.*Back/)).toBeVisible();

  await page.getByRole('button', { name: 'Take a deposit' }).click();
  await dialog(page).getByLabel('Child').selectOption({ label: 'Divya' });
  await dialog(page).getByLabel('Amount (rupees)').fill('5000');
  await save(page);
  await expect(row(page, /Divya.*₹5,000.00.*Held/)).toBeVisible();
  await row(page, /Divya.*₹5,000.00/).getByRole('button', { name: 'Give back the deposit of Divya' }).click();
  await save(page);
  await expect(dialog(page).getByText('A deposit is refunded once the child has left the hostel.')).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Record an inspection' }).click();
  await dialog(page).getByLabel('Area inspected').fill('Block B, first floor');
  await dialog(page).getByLabel('Upkeep (1 to 5)').fill('2');
  await save(page);
  await expect(row(page, /Block B, first floor.*Needs attention/)).toBeVisible();

  await page.getByRole('button', { name: 'Add a bed' }).click();
  await dialog(page).getByLabel('Room').fill('B-205');
  await dialog(page).getByLabel('Bed number').fill('1');
  await save(page);
  await page.getByRole('button', { name: 'Move Divya to another bed' }).click();
  await dialog(page).getByLabel('New bed').selectOption({ label: 'B-205 / 1' });
  await save(page);
  await expect(row(page, /Divya.*Living here.*B-205 \/ 1/)).toBeVisible();
  await axe(page);

  await nav(page, 'Transport');
  await expect(page.getByText('No bus is running right now.')).toBeVisible();

  await nav(page, 'Mess and canteen');
  await page.getByRole('button', { name: 'Add a rebate' }).click();
  await dialog(page).getByLabel('Child').selectOption({ label: (await dialog(page).getByLabel('Child').locator('option', { hasText: 'Divya' }).innerText()).trim() });
  await dialog(page).getByLabel('Reason').fill('Home leave');
  await save(page);
  await expect(row(page, /Divya.*Home leave.*Waiting for the Principal/)).toBeVisible();
});

test('the canteen till takes a cash sale', async () => {
  await nav(page, 'Mess and canteen');
  await page.getByRole('button', { name: 'Add a mess or canteen' }).click();
  await dialog(page).getByLabel('Name').fill('School canteen');
  await save(page);
  await page.getByRole('button', { name: 'Add something to sell' }).click();
  await dialog(page).getByLabel('Name').fill('Samosa');
  await dialog(page).getByLabel('Price in rupees').fill('15');
  await save(page);
  await page.getByRole('button', { name: /^Samosa/ }).click();
  await page.getByRole('button', { name: /^Samosa/ }).click();
  await page.getByRole('button', { name: 'Paid in cash' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Sale recorded: ₹30.00' })).toBeVisible();
  await axe(page);
});

// Phase 6: families and teachers, learning at home, and the public website.

test('a parent writes to their child\'s teacher and gets an answer', async ({ browser }) => {
  const home = await signedIn(browser, 'ramesh@example.test');
  const teacher6 = await signedIn(browser, 'kavya@school.test');
  try {
    const p = home.tab;
    await p.getByRole('button', { name: 'Write to a teacher' }).click();
    await expect(dialog(p).getByLabel('Teacher').locator('option')).toHaveText(['Kavya Nair (Mathematics)']);
    await dialog(p).getByLabel('Your message').fill('Divya finds fractions hard. Is there anything we can do at home?');
    await dialog(p).getByRole('button', { name: 'Send' }).click();
    await expect(dialog(p)).toHaveCount(0);

    const t = teacher6.tab;
    await nav(t, 'Messages');
    await t.getByRole('button', { name: 'Open' }).click();
    await expect(t.getByText('Divya finds fractions hard.', { exact: false })).toBeVisible();
    await t.getByLabel('Your message').fill('Yes. Cooking together helps: ask her to halve a recipe.');
    await t.getByRole('button', { name: 'Send' }).click();
    await expect(t.getByText('ask her to halve a recipe', { exact: false })).toBeVisible();
    await axe(t);

    await p.reload();
    await p.getByRole('button', { name: 'Open' }).click();
    await expect(p.getByText('ask her to halve a recipe', { exact: false })).toBeVisible();
    await axe(p);

    // A file goes with the next reply, and reaches the parent once it has been checked.
    await t.getByLabel('Your message').fill('Here is a practice sheet.');
    await t.getByLabel('Attach a file (PDF or picture)').setInputFiles({ name: 'practice.pdf', mimeType: 'application/pdf', buffer: pdf('practice') });
    await t.getByRole('button', { name: 'Send' }).click();
    await expect(t.getByRole('button', { name: 'Download practice.pdf' })).toBeVisible({ timeout: 45_000 });
    await expect(async () => {
      await p.reload();
      await p.getByRole('button', { name: 'Open' }).click();
      await expect(p.getByRole('button', { name: 'Download practice.pdf' })).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 60_000 });
    const [file] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Download practice.pdf' }).click()]);
    expect(file.suggestedFilename()).toBe('practice.pdf');

    // The Principal sees that the conversation exists, and reads it only by saying why.
    const head = principal.tab;
    await nav(head, 'Messages');
    await head.getByRole('button', { name: 'Read the conversation about Divya with Kavya Nair' }).click();
    await dialog(head).getByLabel('Why are you reading this?').fill('Parent asked for a check');
    await dialog(head).getByRole('button', { name: 'Open the conversation' }).click();
    await expect(dialog(head).getByText('Divya finds fractions hard.', { exact: false })).toBeVisible();
    await axe(head);
    await dialog(head).getByLabel('Why hide this message?').first().fill('Contains a private number');
    await dialog(head).getByRole('button', { name: 'Hide this message' }).first().click();
    await expect(dialog(head).getByText('Divya finds fractions hard.', { exact: false })).toHaveCount(0);
    await dialog(head).getByRole('button', { name: 'Close' }).click();
  } finally {
    await principal.context.close();
    await home.context.close();
    await teacher6.context.close();
  }
});


test('a meeting day is set, a teacher publishes times, a parent books one, and the teacher keeps notes', async ({ browser }) => {
  await nav(page, 'Events');
  await page.getByRole('button', { name: 'Add a meeting day' }).click();
  await dialog(page).getByLabel('Name').fill('Term 2 meetings');
  await dialog(page).getByLabel('Date').fill(inIndia(9));
  await save(page);
  await expect(page.getByText('Term 2 meetings')).toBeVisible();

  const home = await signedIn(browser, 'ramesh@example.test');
  const teacher6 = await signedIn(browser, 'kavya@school.test');
  try {
    const t = teacher6.tab;
    await nav(t, 'Messages');
    await t.getByRole('button', { name: 'Publish my free times' }).click();
    await dialog(t).getByLabel('First slot starts at').fill('10:00');
    await dialog(t).getByLabel('Minutes for each slot').fill('15');
    await dialog(t).getByLabel('Number of slots').fill('3');
    await save(t);
    await expect(t.getByText('10:00 to 10:15')).toBeVisible();

    const p = home.tab;
    await p.reload();
    await p.getByRole('button', { name: 'Book 10:15 with Kavya Nair' }).click();
    await expect(p.getByRole('button', { name: 'Give up 10:15 with Kavya Nair' })).toBeVisible();
    await expect(p.getByRole('button', { name: 'Book 10:30 with Kavya Nair' })).toBeVisible();
    await axe(p);

    await t.reload();
    await expect(t.getByText('booked for Divya')).toBeVisible();
    await t.getByRole('button', { name: 'Notes on Divya' }).click();
    await dialog(t).getByLabel('Notes (staff only)').fill('Agreed a reading plan for fractions.');
    await save(t);
    await expect(t.getByText('Agreed a reading plan for fractions.')).toBeVisible();
    await axe(t);
    await p.reload();
    await expect(p.getByText('Agreed a reading plan')).toHaveCount(0);

    // The parent changes their own mobile number: a code goes to the new one first.
    await p.getByRole('button', { name: 'Change my mobile number' }).click();
    await dialog(p).getByLabel('New mobile number (with country code)').fill('+919812300002');
    await dialog(p).getByRole('button', { name: 'Send code' }).click();
    await expect(dialog(p)).toContainText('+919812300002');
    await dialog(p).getByLabel('Code you received').fill('000000');
    await dialog(p).getByLabel('Your password').fill(password);
    await dialog(p).getByRole('button', { name: 'Confirm change' }).click();
    await expect(dialog(p).getByRole('alert')).toContainText('not right');
    let code = '';
    await expect.poll(async () => (code = await (await fetch('http://localhost:3199/last-contact-code')).text())).toMatch(/^\d{6}$/);
    await dialog(p).getByLabel('Code you received').fill(code);
    await dialog(p).getByRole('button', { name: 'Confirm change' }).click();
    await expect(p.getByRole('status').filter({ hasText: 'Your contact details were updated.' })).toBeVisible();
    await axe(p);
  } finally {
    await home.context.close();
    await teacher6.context.close();
  }
});
test('an online test is taken at home and the score stays hidden until the teacher shows it', async ({ browser }) => {
  const teacher6 = await signedIn(browser, 'kavya@school.test');
  const home = await signedIn(browser, 'ramesh@example.test');
  const t = teacher6.tab;
  try {
    await nav(t, 'Online learning');
    await t.getByRole('button', { name: 'Add a question' }).click();
    await dialog(t).getByLabel('Question').fill('What is half of 10?');
    await dialog(t).getByRole('textbox', { name: /Answer choices/ }).fill('2\n5\n20');
    await dialog(t).getByLabel(/Which choice is right/).fill('2');
    await save(t);
    await expect(row(t, /What is half of 10.*Waiting for approval/)).toBeVisible();

    await nav(page, 'Online learning');
    await row(page, /What is half of 10/).getByRole('button', { name: 'Approve' }).click();
    await expect(row(page, /What is half of 10/)).toContainText('Approved');

    await t.reload();
    await t.getByRole('button', { name: 'Make a test' }).click();
    await dialog(t).getByLabel('Title').fill('Halves');
    await dialog(t).getByLabel('What is half of 10?').check();
    await save(t);
    const made = row(t, /Halves.*VII C/);
    await made.getByRole('button', { name: 'Open to students' }).click();
    await expect(made.getByRole('button', { name: 'Show scores to parents' })).toBeVisible();

    const p = home.tab;
    await p.reload();
    await p.getByRole('button', { name: /Start the test/ }).click();
    await p.getByLabel('5', { exact: true }).check();
    await p.getByRole('button', { name: 'Hand in the test' }).click();
    await expect(p.getByText('The score will appear when the teacher releases it.', { exact: false })).toBeVisible();

    await made.getByRole('button', { name: 'Show scores to parents' }).click();
    await expect(made).toContainText('Scores shown');
    await axe(t);

    await t.getByRole('button', { name: 'Record an achievement' }).click();
    const who = dialog(t).getByLabel('Student');
    await who.selectOption({ label: (await who.locator('option', { hasText: 'Divya' }).innerText()).trim() });
    await dialog(t).getByLabel('What they achieved').fill('First prize in the maths quiz');
    await save(t);
    await expect(row(t, /Divya.*First prize in the maths quiz.*Waiting for approval/)).toBeVisible();
    await p.reload();
    await expect(p.getByText('1 out of 1')).toBeVisible();
  } finally {
    await teacher6.context.close();
    await home.context.close();
  }
});

test('a website page is public only once it is published', async ({ browser }) => {
  await nav(page, 'Website and photos');
  await page.getByRole('button', { name: 'Add a page' }).click();
  await dialog(page).getByLabel(/Address/).fill('about-us');
  await dialog(page).getByLabel('Title').fill('About our school');
  await dialog(page).getByRole('textbox', { name: 'Page text' }).fill('We have been teaching in Pune since 1984.');
  await dialog(page).getByLabel('Show in the website menu').check();
  await save(page);
  const context = await browser.newContext();
  const stranger = await context.newPage();
  try {
    await stranger.goto('/site/about-us');
    await expect(stranger.getByRole('heading', { name: 'This page does not exist' })).toBeVisible();
    await row(page, /About our school/).getByRole('button', { name: 'Publish' }).click();
    await expect(row(page, /About our school/).getByRole('button', { name: 'Take offline' })).toBeVisible();
    await stranger.reload();
    await expect(stranger.getByRole('heading', { name: 'About our school' })).toBeVisible();
    await expect(stranger.getByText('We have been teaching in Pune since 1984.')).toBeVisible();
    await expect(stranger.getByRole('navigation', { name: 'Website menu' }).getByRole('link', { name: 'About our school' })).toBeVisible();
    await axe(stranger);
    await axe(page);

    const png = await page.screenshot();
    await page.getByLabel('Add a picture to About our school').setInputFiles({ name: 'front-gate.png', mimeType: 'image/png', buffer: png });
    await expect(page.getByLabel('Replace the picture of About our school')).toBeVisible({ timeout: 20_000 });
    await stranger.reload();
    await expect(stranger.locator('article img')).toBeVisible();

    await page.getByRole('button', { name: 'Write a news item' }).click();
    await dialog(page).getByLabel('Title').fill('Annual day on 14 December');
    await dialog(page).getByRole('textbox', { name: 'The news' }).fill('All families are welcome.');
    await save(page);
    await stranger.goto('/news');
    await expect(stranger.getByText('There is no news yet.')).toBeVisible();
    await page.getByRole('button', { name: 'Publish Annual day on 14 December' }).click();
    await expect(page.getByRole('button', { name: 'Take Annual day on 14 December offline' })).toBeVisible();
    await stranger.reload();
    await expect(stranger.getByRole('heading', { name: 'Annual day on 14 December' })).toBeVisible();
    await axe(stranger);
  } finally {
    await context.close();
  }
});

// Phase 7: readers and insights.

test('a card reader is added, and its secret is shown once', async () => {
  await nav(page, 'Insights and devices');
  await page.getByRole('button', { name: 'Add a reader' }).click();
  await dialog(page).getByLabel('Name').fill('Staff room reader');
  await save(page);
  await expect(page.getByTestId('device-secret')).toHaveText(/^[\w-]{40,}$/);
  const secret = (await page.getByTestId('device-secret').innerText()).trim();
  await axe(page);
  await page.getByRole('button', { name: 'I have entered them' }).click();
  await expect(row(page, /Staff room reader.*Staff attendance.*On/)).toBeVisible();
  await page.reload();
  await expect(row(page, /Staff room reader/)).toBeVisible();
  expect(await page.content()).not.toContain(secret);
  const forged = await page.request.post('/api/v1/ingest/device-events', { data: { deviceId: '00000000-0000-7000-8000-000000000000', timestamp: 0, eventId: 'forged-event', cardNo: 'x', occurredAt: new Date().toISOString(), signature: 'a'.repeat(64) } });
  expect(forged.status()).toBeGreaterThanOrEqual(400);
});

// Bringing a school's existing records in.

const xlsx = async (rows: (string | Date)[][]) => ({
  name: 'school-records.xlsx',
  mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  buffer: await writeExcelFile(rows.map((r) => r.map((value) => (value instanceof Date ? { value, type: Date, format: 'dd/mm/yyyy' } : value)))).toBuffer(),
});

test('students are imported from an Excel file, after the mistakes in it are fixed', async () => {
  await nav(page, 'Import data');
  await page.getByLabel('Academic year').selectOption({ label: 'This year' });
  const [template] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download template' }).click()]);
  expect(template.suggestedFilename()).toBe('students-template.xlsx');

  const headings = ['Admission number', 'First name', 'Last name', 'Date of birth', 'Admission date', 'Class', 'Section', 'Guardian 1 name', 'Guardian 1 relation', 'Guardian 1 phone'];
  const ishaan = ['OLD-0412', 'Ishaan', 'Deshmukh', new Date('2014-06-14'), '01/04/2024', 'VII', 'C', 'Sunil Deshmukh', 'Father', '98220 55501'];
  const tara = ['OLD-0413', 'Tara', 'Deshmukh', '02/11/2015', '01/04/2024', 'VII', 'Z', 'Sunil Deshmukh', 'Father', '98220 55501'];
  const file = page.getByTestId('students-file');
  await file.setInputFiles(await xlsx([headings, ishaan, tara]));
  await expect(page.getByRole('heading', { name: '1 problem to fix. Nothing has been saved.' })).toBeVisible();
  await expect(row(page, /3.*Section.*There is no section VII Z/)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Import \d/ })).toHaveCount(0);
  await axe(page);

  await file.setInputFiles(await xlsx([headings, ishaan, tara.map((v, i) => (i === 6 ? 'C' : v))]));
  await expect(page.getByText('The file is fine. 2 students will be added.')).toBeVisible();
  await page.getByRole('button', { name: 'Import 2 students' }).click();
  await expect(page.getByText('2 students imported.')).toBeVisible();

  await file.setInputFiles(await xlsx([headings, ishaan]));
  await expect(page.getByText('There is nobody new in this file. 1 is already in the system', { exact: false })).toBeVisible();

  await nav(page, 'Students');
  await page.getByRole('link', { name: 'Ishaan Deshmukh' }).click();
  await expect(page.getByText('OLD-0412').first()).toBeVisible();
  await expect(page.getByRole('row', { name: /This year/ })).toContainText('VII C');
  await expect(page.getByRole('row', { name: /Sunil Deshmukh/ })).toContainText('+919822055501');
  await expect(page.getByRole('link', { name: 'Tara Deshmukh' })).toBeVisible();
});

test('staff are imported from an Excel file', async () => {
  await nav(page, 'Import data');
  await page.getByLabel('What are you importing?').selectOption('staff');
  const file = page.getByTestId('staff-file');
  await file.setInputFiles(await xlsx([['First name', 'Department'], ['Ramesh', 'Mathematics']]));
  await expect(page.getByRole('alert').filter({ hasText: 'The file is missing these columns: Staff code' })).toBeVisible();

  await file.setInputFiles(await xlsx([
    ['Staff code', 'First name', 'Last name', 'Department', 'Designation', 'Category', 'Employment', 'Joining date'],
    ['T-07', 'Ramesh', 'Joshi', 'Mathematics', 'PGT Mathematics', 'Teaching', 'Permanent', '01/06/2019'],
  ]));
  await page.getByRole('button', { name: 'Import 1 person' }).click();
  await expect(page.getByText('1 person imported.')).toBeVisible();
  await axe(page);
  await nav(page, 'Staff');
  await expect(row(page, /T-07.*Ramesh Joshi.*PGT Mathematics/)).toBeVisible();
});

test('a full-size photo is uploaded, shared, and shows on the parent\'s phone', async ({ browser }) => {
  // A 12-megapixel JPEG of noise, which compresses badly: several megabytes, like a photo off a phone.
  const encoded = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 4000;
    canvas.height = 3000;
    const context = canvas.getContext('2d')!;
    const pixels = context.createImageData(4000, 3000);
    let n = 1;
    for (let i = 0; i < pixels.data.length; i++) {
      n = (n * 48271) % 2147483647;
      pixels.data[i] = i % 4 === 3 ? 255 : n & 255;
    }
    context.putImageData(pixels, 0, 0);
    return canvas.toDataURL('image/jpeg', 0.95).split(',')[1]!;
  });
  const photo = Buffer.from(encoded, 'base64');
  expect(photo.length).toBeGreaterThan(2_000_000);

  await nav(page, 'Website and photos');
  await page.getByRole('button', { name: 'Add an album' }).click();
  await dialog(page).getByLabel('Title').fill('Sports day');
  await save(page);
  const album = row(page, /Sports day/);
  await album.getByLabel('Add a photo').setInputFiles({ name: 'IMG_4821.jpg', mimeType: 'image/jpeg', buffer: photo });
  await expect(album.getByRole('cell').nth(1)).toHaveText('1', { timeout: 45_000 });

  await album.getByLabel('Add a photo').setInputFiles({ name: 'notes.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not a picture') });
  await expect(album.getByRole('alert')).toContainText('This photo could not be read');

  await album.getByRole('button', { name: 'Share with parents' }).click();
  await dialog(page).getByLabel(/have agreed/).check();
  await dialog(page).getByRole('button', { name: 'Share' }).click();
  await expect(album).toContainText('Shared with parents');
  await axe(page);

  const home = await signedIn(browser, 'ramesh@example.test');
  try {
    const shown = home.tab.getByRole('img', { name: 'Sports day, photo 1' });
    await shown.scrollIntoViewIfNeeded();
    await expect.poll(() => shown.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(400);
  } finally {
    await home.context.close();
  }
});

async function openStudent(name: string) {
  await nav(page, 'Students');
  await page.getByLabel('Search students').fill(name);
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('link', { name, exact: true }).click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
}

test("the office corrects a student's details and a guardian's", async () => {
  await openStudent('Kiran Rao');
  await page.getByRole('button', { name: 'Edit details' }).click();
  await dialog(page).getByLabel('First name').fill('Kiaan');
  await dialog(page).getByLabel('Date of birth').fill('2015-08-01');
  await axe(page);
  await save(page);
  await expect(page.getByRole('heading', { name: 'Kiaan Rao' })).toBeVisible();
  await page.getByRole('button', { name: 'Edit details' }).click();
  await expect(dialog(page).getByLabel('Date of birth')).toHaveValue('2015-08-01');
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Edit Suresh' }).click();
  await expect(dialog(page).getByLabel('Mobile number')).toHaveValue('+919876500000');
  await dialog(page).getByLabel('Mobile number').fill('+919876511111');
  await dialog(page).getByLabel('Relation').selectOption('LEGAL_GUARDIAN');
  await dialog(page).getByLabel('May collect the student').check();
  await save(page);
  await expect(row(page, /Suresh/)).toContainText('+919876511111');
  await expect(row(page, /Suresh/)).toContainText('Legal guardian');
});

test("a parent's sign-in details cannot be changed by the office", async () => {
  await openStudent('Divya');
  await page.getByRole('button', { name: 'Edit Ramesh' }).click();
  await expect(dialog(page).getByLabel('Email')).toBeDisabled();
  await expect(dialog(page).getByLabel('Mobile number')).toBeDisabled();
  await expect(dialog(page)).toContainText('This person signs in with');
  await dialog(page).getByLabel('Last name').fill('Kumar');
  await save(page);
  await expect(row(page, /Ramesh Kumar/)).toContainText('ramesh@example.test');
});

const pdf = (extra = '') => Buffer.from(`%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n${extra}\n%%EOF\n`);

test('a student document is uploaded, checked for viruses, verified and downloaded', async () => {
  await openStudent('Kiaan Rao');
  await expect(page.getByText('No documents yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Add document' }).click();
  await dialog(page).getByLabel('What is this document?').selectOption('BIRTH_CERTIFICATE');
  await dialog(page).getByLabel('File').setInputFiles({ name: 'birth.pdf', mimeType: 'application/pdf', buffer: pdf() });
  await axe(page);
  await dialog(page).getByRole('button', { name: 'Upload' }).click();

  const doc = page.getByRole('listitem').filter({ hasText: 'birth.pdf' });
  await expect(doc.getByRole('button', { name: 'Download Birth certificate' })).toBeVisible({ timeout: 45_000 });
  await doc.getByRole('button', { name: 'Verify Birth certificate' }).click();
  await expect(doc).toContainText('Verified');

  const [file] = await Promise.all([page.waitForEvent('download'), doc.getByRole('button', { name: 'Download Birth certificate' }).click()]);
  expect(file.suggestedFilename()).toBe('birth.pdf');
});

test('an infected upload is reported and cannot be downloaded or verified', async () => {
  await page.getByRole('button', { name: 'Add document' }).click();
  await dialog(page).getByLabel('What is this document?').selectOption('MEDICAL');
  await dialog(page).getByLabel('File').setInputFiles({ name: 'report.pdf', mimeType: 'application/pdf', buffer: pdf('EICAR-STANDARD-ANTIVIRUS-TEST-FILE') });
  await dialog(page).getByRole('button', { name: 'Upload' }).click();

  const doc = page.getByRole('listitem').filter({ hasText: 'report.pdf' });
  await expect(doc).toContainText('A virus was found in this file', { timeout: 45_000 });
  await expect(doc.getByRole('button', { name: /Download|Verify/ })).toHaveCount(0);
  await axe(page);
});

test('the hours of the working day are set, and kept', async () => {
  await nav(page, 'Staff admin');
  await page.getByRole('button', { name: 'Working hours' }).click();
  await dialog(page).getByLabel('The working day starts at').fill('09:00');
  await dialog(page).getByLabel('Minutes of grace after that').fill('5');
  await save(page);
  await expect(dialog(page)).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: 'Working hours' }).click();
  await expect(dialog(page).getByLabel('The working day starts at')).toHaveValue('09:00');
  await expect(dialog(page).getByLabel('Minutes of grace after that')).toHaveValue('5');
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await axe(page);
});

test('a report is shown, taken to Excel and printed as a PDF', async () => {
  await nav(page, 'Reports');
  await page.getByRole('button', { name: 'Show the Students report' }).click();
  await expect(page.getByRole('columnheader', { name: 'Admission number' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Divya' })).toBeVisible();
  const [sheet] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download the Students report as Excel' }).click()]);
  expect(sheet.suggestedFilename()).toBe('students.xlsx');
  const [pdfFile] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download the Students report as PDF' }).click()]);
  expect(pdfFile.suggestedFilename()).toBe('students.pdf');
  await axe(page);
});

test('a custom role is made from the list of permissions, and changed later', async () => {
  await nav(page, 'Roles');
  await page.getByRole('button', { name: 'Create a role' }).click();
  await dialog(page).getByLabel(/Short code/).fill('FRONT_HELPER');
  await dialog(page).getByLabel('Name', { exact: true }).fill('Front desk helper');
  await dialog(page).getByLabel('What it is for').fill('Helps at the front desk');
  await dialog(page).getByLabel('Search the list').fill('visitor');
  await dialog(page).getByRole('checkbox').first().check();
  await expect(dialog(page).getByText('What it can do (1 chosen)')).toBeVisible();
  await save(page);
  await expect(dialog(page)).toHaveCount(0);
  const mine = page.getByRole('listitem').filter({ hasText: 'Front desk helper' });
  await expect(mine).toContainText('Custom');
  await mine.getByText('Front desk helper').click();
  await mine.getByRole('button', { name: 'Change the role Front desk helper' }).click();
  await dialog(page).getByLabel('What it is for').fill('Helps at the front desk and the gate');
  await save(page);
  await expect(dialog(page)).toHaveCount(0);
  await axe(page);
});

test('the set-up guide and the integrations list say where the school stands', async () => {
  await nav(page, 'Set-up guide');
  await expect(page.getByRole('status')).toContainText(/\d+ of 8 steps done|Everything is set up/);
  await expect(page.getByRole('main').getByText('School profile', { exact: true })).toBeVisible();
  await axe(page);
  await nav(page, 'Integrations');
  const email = page.getByRole('listitem').filter({ hasText: 'Email (Resend)' });
  await expect(email).toContainText('Not connected');
  await expect(page.getByRole('listitem').filter({ hasText: 'Text messages' })).toContainText('Not connected');
  await axe(page);
});

test('a staff document is uploaded from the HR page', async () => {
  await nav(page, 'Staff admin');
  await page.getByLabel('Staff member').selectOption({ label: 'Meera Iyer' });
  await page.getByRole('button', { name: 'Add document' }).click();
  await dialog(page).getByLabel('What is this document?').fill('Police verification');
  await dialog(page).getByLabel('File').setInputFiles({ name: 'police.pdf', mimeType: 'application/pdf', buffer: pdf() });
  await dialog(page).getByRole('button', { name: 'Upload' }).click();
  const doc = page.getByRole('listitem').filter({ hasText: 'police.pdf' });
  await expect(doc.getByRole('button', { name: 'Verify Police verification' })).toBeVisible({ timeout: 45_000 });
});

test('a candidate gets a CV and an interview that is scored', async () => {
  await nav(page, 'Staff admin');
  await page.getByRole('button', { name: 'Add a vacancy' }).click();
  await dialog(page).getByLabel('Job title').fill('Chemistry teacher');
  await dialog(page).getByLabel('Department').selectOption({ index: 0 });
  await dialog(page).getByLabel('Description').fill('Classes IX and X');
  await save(page);
  await page.getByRole('button', { name: 'Add a candidate' }).click();
  await dialog(page).getByLabel('First name').fill('Rohan');
  await dialog(page).getByLabel('Last name').fill('Bhat');
  await save(page);
  const row = page.getByRole('row', { name: /Rohan Bhat/ });
  await row.getByRole('button', { name: 'Shortlist' }).click();
  await row.getByRole('button', { name: 'Move to interview' }).click();
  await row.getByRole('button', { name: 'Details of Rohan Bhat' }).click();

  await dialog(page).getByLabel('Add a CV').setInputFiles({ name: 'rohan-cv.pdf', mimeType: 'application/pdf', buffer: pdf('cv') });
  await expect(dialog(page).getByRole('button', { name: 'Download the CV' })).toBeVisible({ timeout: 45_000 });

  await dialog(page).getByLabel('Date and time').fill('2026-01-05T10:30');
  await dialog(page).getByLabel('Who is on the panel').fill('Principal and Head of Science');
  await dialog(page).getByRole('button', { name: 'Set up the interview' }).click();
  await expect(dialog(page).getByText('Principal and Head of Science')).toBeVisible();
  await dialog(page).getByLabel('Score out of 100').fill('78');
  await dialog(page).getByLabel('Recommendation').selectOption('RECOMMENDED');
  await dialog(page).getByRole('button', { name: 'Save the score' }).click();
  await expect(dialog(page).getByText('Scored 78: Recommended')).toBeVisible();
  await axe(page);
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await expect(dialog(page)).toHaveCount(0);
});

test("a student's photo is uploaded, shows on their profile, and can be removed", async () => {
  const png = await page.screenshot();
  await openStudent('Kiaan Rao');
  await expect(page.getByText('No photo yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Add photo' }).click();
  await dialog(page).getByLabel('Photo').setInputFiles({ name: 'kiaan.png', mimeType: 'image/png', buffer: png });
  await dialog(page).getByRole('button', { name: 'Upload' }).click();

  const photo = page.getByRole('img', { name: 'Photo of Kiaan Rao' });
  await expect(photo).toBeVisible({ timeout: 45_000 });
  await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(320);
  await axe(page);

  await page.getByRole('button', { name: 'Remove photo' }).click();
  await dialog(page).getByRole('button', { name: 'Remove photo' }).click();
  await expect(page.getByText('No photo yet.')).toBeVisible();
  await expect(photo).toHaveCount(0);
});

test('a staff member is edited, a subject archived and brought back, and the student list downloaded', async () => {
  await nav(page, 'Staff');
  await page.getByRole('button', { name: 'Edit Kavya Nair' }).click();
  await dialog(page).getByLabel('Designation').fill('Senior teacher');
  await save(page);
  await expect(row(page, /Kavya Nair.*Senior teacher/)).toBeVisible();

  const archive = page.getByRole('button', { name: /^Archive / }).first();
  const subject = (await archive.getAttribute('aria-label'))!.replace(/^Archive /, '');
  await archive.click();
  await page.getByRole('button', { name: `Bring back ${subject}` }).click();
  await expect(page.getByRole('button', { name: `Archive ${subject}` })).toBeVisible();
  await axe(page);

  await nav(page, 'Academics');
  await page.getByRole('button', { name: /^Give roll numbers to / }).first().click();
  await dialog(page).getByRole('button', { name: 'Number in alphabetical order' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await axe(page);

  await nav(page, 'Students');
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download list' }).click()]);
  expect(file.suggestedFilename()).toBe('students.csv');
});

test('a parent applies online, follows the application, and the office handles it', async ({ browser }) => {
  await nav(page, 'Admissions');
  await page.getByRole('button', { name: 'Add admission cycle' }).click();
  await dialog(page).getByLabel('Name').fill('Online intake');
  await dialog(page).getByLabel('Opens').fill(inIndia(-2));
  await dialog(page).getByLabel('Closes').fill(inIndia(30));
  await save(page);
  await row(page, /Online intake/).getByRole('button', { name: 'Set seats' }).click();
  await dialog(page).getByLabel('VII', { exact: true }).fill('3');
  await save(page);
  await expect(row(page, /Online intake.*Applications: 0/)).toBeVisible();

  const context = await browser.newContext();
  const home = await context.newPage();
  try {
    await home.goto('/apply');
    await home.getByLabel("Child's first name").fill('Aanya');
    await home.getByLabel("Child's date of birth").fill('2015-06-01');
    await home.getByLabel('Your first name').fill('Neha');
    await home.getByLabel('Your mobile number').fill('+919811112222');
    await axe(home);
    await home.getByRole('button', { name: 'Send application' }).click();
    await home.getByRole('link', { name: 'Check the progress of this application' }).click();
    await expect(home.getByText('The school has received the application.')).toBeVisible();
    await axe(home);
  } finally {
    await context.close();
  }

  await page.reload();
  await row(page, /Aanya/).getByRole('link').click();
  await page.getByRole('button', { name: 'Add a test or interview' }).click();
  await dialog(page).getByLabel('Date and time').fill(`${inIndia(5)}T10:00`);
  await save(page);
  await page.getByRole('button', { name: 'Record result' }).click();
  await dialog(page).getByLabel('Score').fill('82');
  await save(page);
  await expect(page.getByText('Score: 82')).toBeVisible();
  await axe(page);
});

test('the Accountant sets a late fee, sees how late the fees are and looks inside an account', async ({ browser }) => {
  const clerk = await staffMember(browser, 'farah@school.test', 'Farah', 'Accountant');
  const a = clerk.tab;
  try {
    await nav(a, 'Fee set-up');
    await a.getByRole('button', { name: 'Add a late fee' }).click();
    await dialog(a).getByLabel('Name').fill('Late tuition');
    await dialog(a).getByLabel('Amount in ₹, or the percentage').fill('200');
    await save(a);
    await expect(row(a, /Late tuition.*₹200/)).toBeVisible();
    await a.getByRole('button', { name: 'Switch off Late tuition' }).click();
    await expect(a.getByText('No late fees are charged.')).toBeVisible();
    await axe(a);

    await nav(a, 'Invoices');
    await expect(a.getByRole('heading', { name: 'How late the unpaid fees are' })).toBeVisible();

    await nav(a, 'Accounts');
    await a.getByLabel('Account').selectOption({ label: 'Cash in hand' });
    await expect(a.getByText('Balance at the end')).toBeVisible();
    const [file] = await Promise.all([a.waitForEvent('download'), a.getByRole('link', { name: 'Download for Tally' }).click()]);
    expect(file.suggestedFilename()).toBe('tally-vouchers.xml');
    await axe(a);
  } finally {
    await clerk.context.close();
  }
});

test('a member of staff gets a photo, which the staff card then carries', async ({ browser }) => {
  const encoded = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 300;
    canvas.height = 400;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#336699';
    context.fillRect(0, 0, 300, 400);
    return canvas.toDataURL('image/png').split(',')[1]!;
  });
  await nav(page, 'Staff');
  await page.getByRole('button', { name: 'Photo of Kavya Nair' }).click();
  await dialog(page).getByRole('button', { name: 'Add photo' }).click();
  await dialog(page).last().getByLabel('Photo', { exact: true }).setInputFiles({ name: 'kavya.png', mimeType: 'image/png', buffer: Buffer.from(encoded, 'base64') });
  await dialog(page).last().getByRole('button', { name: 'Upload' }).click();
  await expect(dialog(page).getByRole('img', { name: 'Photo of Kavya Nair' })).toBeVisible({ timeout: 45_000 });
  await axe(page);
  await dialog(page).getByRole('button', { name: 'Close', exact: true }).click();

  // The person sees their own documents and payslips on one page.
  const t = await signedIn(browser, 'kavya@school.test');
  try {
    await nav(t.tab, 'My work');
    await expect(t.tab.getByRole('heading', { name: 'My payslips' })).toBeVisible();
    await axe(t.tab);
  } finally {
    await t.context.close();
  }
});
