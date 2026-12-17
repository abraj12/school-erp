import sharp from 'sharp';
import { FilesService } from '../../src/modules/files/application/files.service.js';
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';

let t: Ctx;
let files: FilesService;
let admin: Client, officer: Client, principal: Client, teacher: Client, hr: Client;
let kiran: string;
let red: Buffer, blue: Buffer;

beforeAll(async () => {
  t = await startApp();
  files = t.app.get(FilesService);
  const make = (background: string) => sharp({ create: { width: 900, height: 1200, channels: 3, background } }).png().toBuffer();
  [red, blue] = await Promise.all([make('#ff0000'), make('#0000ff')]);
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  await t.reset();
  t.scanner.available = true;
  await t.db.role.updateMany({ data: { mfaRequired: false } });
  const as = async (name: string, role: string) => {
    await t.createUser(`${name}@school.test`, [role]);
    return signIn(t, `${name}@school.test`);
  };
  admin = await as('admin', 'SCHOOL_ADMIN');
  officer = await as('officer', 'ADMISSION_OFFICER');
  principal = await as('principal', 'PRINCIPAL');
  teacher = await as('teacher', 'TEACHER');
  hr = await as('hr', 'HR_MANAGER');
  kiran = (await admin.post('/students').send({ firstName: 'Kiran', admittedOn: '2027-04-05' })).body.id;
}, 60_000);

const EICAR = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');

async function upload(as: Client = officer, bytes: Buffer = red, mimeType = 'image/png') {
  const intent = await as.post('/files/upload-intents').send({ name: 'photo', mimeType, sizeBytes: bytes.length, classification: 'CONFIDENTIAL' });
  expect(intent.status).toBe(201);
  expect((await fetch(intent.body.uploadUrl, { method: 'PUT', headers: intent.body.headers, body: new Uint8Array(bytes) })).status).toBeLessThan(300);
  expect((await as.post(`/files/${intent.body.id}/complete`)).status).toBe(202);
  return intent.body.id as string;
}
const set = (fileId: string, as: Client = officer, student = kiran) => as.put(`/students/${student}/photo`).send({ fileId });
const state = async () => (await officer.get(`/students/${kiran}/photo`)).body;
const image = (as: Client = officer) =>
  as.get(`/students/${kiran}/photo/image`).buffer(true).parse((res, done) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => done(null, Buffer.concat(chunks)));
  });
async function withPhoto(bytes: Buffer = red) {
  const id = await upload(officer, bytes);
  expect((await set(id)).status).toBe(200);
  await files.process(id);
  return id;
}

describe('a student photo', () => {
  test('a student starts with none', async () => {
    expect(await state()).toEqual({ fileId: null, pending: null });
    expect((await image()).status).toBe(404);
  });

  test('a new photo is not shown until it has passed the virus check', async () => {
    expect((await set(await upload())).status).toBe(200);
    expect(await state()).toEqual({ fileId: null, pending: 'PENDING' });
    expect((await image()).status).toBe(404);
  });

  test('once checked it is served as a small JPEG that browsers must not keep', async () => {
    const id = await withPhoto();
    expect(await state()).toEqual({ fileId: id, pending: null });
    const res = await image();
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(res.headers['cache-control']).toContain('no-store');
    expect(await sharp(res.body as Buffer).metadata()).toMatchObject({ format: 'jpeg', width: 320, height: 400 });
  });

  test('the old photo stays until its replacement has been checked', async () => {
    const first = await withPhoto(red);
    const second = await upload(officer, blue);
    ok(await set(second));
    expect(await state()).toEqual({ fileId: first, pending: 'PENDING' });
    await files.process(second);
    expect(await state()).toEqual({ fileId: second, pending: null });
  });

  test('an infected replacement is reported and the old photo stays', async () => {
    const first = await withPhoto();
    const bad = await upload(officer, Buffer.concat([blue, EICAR]));
    ok(await set(bad));
    await files.process(bad);
    expect(await state()).toEqual({ fileId: first, pending: 'INFECTED' });
  });

  test('a PDF is not a photo', async () => {
    const pdf = await upload(officer, Buffer.from('%PDF-1.4\n%%EOF\n'), 'application/pdf');
    expect((await set(pdf)).body.error.code).toBe('NOT_A_PHOTO');
  });

  test("somebody else's upload cannot be used", async () => {
    expect((await set(await upload(principal))).body.error.code).toBe('FILE_NOT_USABLE');
  });

  test('a file id that does not exist cannot be used', async () => {
    expect((await set('0190a000-0000-7000-8000-000000000000')).body.error.code).toBe('FILE_NOT_USABLE');
  });

  test('a student who does not exist has no photo to set', async () => {
    expect((await set(await upload(), officer, '0190a000-0000-7000-8000-000000000000')).status).toBe(404);
  });

  test('setting one is in the audit log', async () => {
    await withPhoto();
    expect(await t.db.auditEvent.count({ where: { action: 'student_photo.set', entityId: kiran } })).toBe(1);
  });
});

describe('who can see and change it', () => {
  let id: string;
  beforeEach(async () => {
    id = await withPhoto();
  });

  test('the Principal can see it but not change or remove it', async () => {
    expect((await image(principal)).status).toBe(200);
    expect((await set(await upload(principal), principal)).status).toBe(403);
    expect((await principal.delete(`/students/${kiran}/photo`)).status).toBe(403);
  });

  test('a teacher without school-wide student access cannot see it, by either route', async () => {
    expect((await image(teacher)).status).toBe(403);
    expect((await teacher.get(`/files/${id}/download-url`)).status).toBe(404);
  });

  test('HR without student access cannot download it', async () => {
    const perms = await t.db.rolePermission.count({ where: { role: { key: 'HR_MANAGER' }, permission: { key: 'students.read' } } });
    expect(perms).toBe(0);
    expect((await hr.get(`/files/${id}/download-url`)).status).toBe(404);
  });
});

describe('the access log', () => {
  const seenBy = async (fileId: string) => (await t.db.fileAccessLog.findMany({ where: { fileId }, select: { userId: true } })).map((r) => r.userId);
  const userId = async (name: string) => (await t.db.user.findUniqueOrThrow({ where: { loginIdentifier: `${name}@school.test` } })).id;

  test('records who looked at a photo', async () => {
    const id = await withPhoto();
    expect((await image(principal)).status).toBe(200);
    expect(await seenBy(id)).toEqual([await userId('principal')]);
  });

  test('records nobody who was refused', async () => {
    const id = await withPhoto();
    expect((await image(teacher)).status).toBe(403);
    expect(await seenBy(id)).toEqual([]);
  });
});

describe('removing a photo', () => {
  test('it is gone from the profile and from download links', async () => {
    const id = await withPhoto();
    expect((await officer.delete(`/students/${kiran}/photo`)).status).toBe(200);
    expect(await state()).toEqual({ fileId: null, pending: null });
    expect((await image()).status).toBe(404);
    expect((await officer.get(`/files/${id}/download-url`)).status).toBe(404);
  });

  test('earlier photos go too', async () => {
    await withPhoto(red);
    await withPhoto(blue);
    ok(await officer.delete(`/students/${kiran}/photo`));
    expect(await state()).toEqual({ fileId: null, pending: null });
  });

  test('one still waiting for its virus check never appears afterwards', async () => {
    const id = await upload();
    ok(await set(id));
    ok(await officer.delete(`/students/${kiran}/photo`));
    await files.process(id);
    expect(await state()).toEqual({ fileId: null, pending: null });
  });

  /** Whether the bytes of this upload are still stored anywhere. */
  async function stored(id: string) {
    const { objectKey } = await t.db.file.findUniqueOrThrow({ where: { id } });
    const inner = files as unknown as {
      store: { size(bucket: string, key: string): Promise<number | null> };
      config: { S3_BUCKET: string; S3_QUARANTINE_BUCKET: string };
    };
    const sizes = await Promise.all([inner.config.S3_BUCKET, inner.config.S3_QUARANTINE_BUCKET].map((b) => inner.store.size(b, objectKey)));
    return sizes.some((size) => size !== null);
  }

  test('the stored file is deleted', async () => {
    const id = await withPhoto();
    expect(await stored(id)).toBe(true);
    ok(await officer.delete(`/students/${kiran}/photo`));
    expect(await stored(id)).toBe(false);
  });

  test('a photo removed while its virus check is running is deleted too', async () => {
    const id = await upload();
    ok(await set(id));
    const real = t.scanner.scan.bind(t.scanner);
    const original = t.scanner.scan;
    t.scanner.scan = async (bytes: Buffer) => {
      ok(await officer.delete(`/students/${kiran}/photo`));
      return real(bytes);
    };
    try {
      await files.process(id);
    } finally {
      t.scanner.scan = original;
    }
    expect((await t.db.file.findUniqueOrThrow({ where: { id } })).scanStatus).toBe('ERROR');
    expect(await stored(id)).toBe(false);
  });

  test('is in the audit log', async () => {
    await withPhoto();
    ok(await officer.delete(`/students/${kiran}/photo`));
    expect(await t.db.auditEvent.count({ where: { action: 'student_photo.removed', entityId: kiran } })).toBe(1);
  });
});

describe('ID cards', () => {
  const images = async () => {
    const res = await officer.get('/id-cards/print.pdf?kind=STUDENT').buffer(true).parse((r, done) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => done(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    return (res.body as Buffer).toString('latin1').match(/\/DCTDecode/g)?.length ?? 0;
  };
  beforeEach(async () => {
    const year = ok(await admin.post('/academic-years').send({ name: '2027-28', startsOn: '2027-04-01', endsOn: '2028-03-31' })).id;
    const classId = ok(await admin.post('/classes').send({ name: 'VII', level: 7, stage: 'MIDDLE' })).id;
    const sectionId = ok(await admin.post('/sections').send({ academicYearId: year, classId, name: 'A', capacity: 40 })).id;
    ok(await admin.post('/sections/allocations').send({ sectionId, studentIds: [kiran], joinedOn: '2027-04-05' }));
    ok(await officer.post('/id-cards/issue').send({ kind: 'STUDENT', sectionId, validUntil: '2028-03-31' }));
  });

  test('a card for a student with no photo still prints', async () => {
    expect(await images()).toBe(0);
  });

  test("the student's photo is printed on their card", async () => {
    await withPhoto();
    expect(await images()).toBe(1);
  });

  test('printing a photo is recorded against the person who printed it', async () => {
    const id = await withPhoto();
    await images();
    const user = await t.db.user.findUniqueOrThrow({ where: { loginIdentifier: 'officer@school.test' } });
    expect(await t.db.fileAccessLog.count({ where: { fileId: id, userId: user.id } })).toBe(1);
  });

  test('a photo that has not passed its virus check is not printed', async () => {
    ok(await set(await upload()));
    expect(await images()).toBe(0);
  });
});

function ok<T>(res: { status: number; body: T }): T {
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}
