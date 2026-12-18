/** Batch 8: the public website has a menu, a picture on a page, and news. */
import { startApp, type Ctx } from '../support/app.js';
import { buildSchool, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
});

const segment = (marker: number, data: Buffer) => Buffer.concat([Buffer.from([0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 0xff]), data]);
const gps = Buffer.from('Exif\0\0GPS 18.5204 N 73.8567 E');
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe1, gps), segment(0xda, Buffer.from([0x01])), Buffer.from([0x11, 0x22, 0xff, 0xd9])]);
const page = (over: object = {}) => s.admin.post('/website/pages').send({ slug: 'about', title: 'About us', body: 'A school in Pune since 1984.', ...over });
const publish = (id: string) => s.admin.post(`/website/pages/${id}/publish`).send({ published: true });
const site = (path: string) => t.http().get(`/api/v1/public/${path}`);

describe('the menu', () => {
  test('lists the published pages that are put in it, in the order chosen', async () => {
    const about = ok(await page({ inMenu: true, menuOrder: 2 })).id;
    const admissions = ok(await page({ slug: 'admissions', title: 'Admissions', inMenu: true, menuOrder: 1 })).id;
    ok(await page({ slug: 'hidden', title: 'Hidden', inMenu: true }));
    ok(await page({ slug: 'footer-note', title: 'Footer note' }));
    const quiet = ok(await page({ slug: 'quiet', title: 'Quiet', inMenu: false })).id;
    for (const id of [about, admissions, quiet]) ok(await publish(id));
    expect((await site('site-menu')).body).toEqual([{ slug: 'admissions', title: 'Admissions' }, { slug: 'about', title: 'About us' }]);
  });

  test('is empty until something is published', async () => {
    ok(await page({ inMenu: true }));
    expect((await site('site-menu')).body).toEqual([]);
  });
});

describe('a picture on a page', () => {
  const image = (id: string, data: Buffer = jpeg) => s.admin.post(`/website/pages/${id}/image`).send({ data: data.toString('base64') });

  test('is shown with the published page, with its location data taken out', async () => {
    const { id } = ok(await page());
    ok(await image(id));
    ok(await publish(id));
    expect((await site('site/about')).body.hasImage).toBe(true);
    const res = await site('site-image/about').buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('image/jpeg');
    expect((res.body as Buffer).toString('latin1')).not.toContain('GPS');
  });

  test('is not shown while the page is a draft', async () => {
    const { id } = ok(await page());
    ok(await image(id));
    expect((await site('site-image/about')).status).toBe(404);
  });

  test('can be taken away', async () => {
    const { id } = ok(await page());
    ok(await image(id));
    ok(await publish(id));
    ok(await s.admin.delete(`/website/pages/${id}/image`));
    expect((await site('site-image/about')).status).toBe(404);
    expect((await site('site/about')).body.hasImage).toBe(false);
  });

  test('has to be a JPEG, and a small one', async () => {
    const { id } = ok(await page());
    expect((await image(id, Buffer.from('not a picture at all'))).body.error.code).toBe('NOT_A_JPEG');
    expect((await s.admin.post(`/website/pages/${id}/image`).send({ data: 'x'.repeat(950_000) })).status).toBe(400);
  });

  test('only the website editors can change it', async () => {
    const { id } = ok(await page());
    expect((await s.meera.post(`/website/pages/${id}/image`).send({ data: jpeg.toString('base64') })).status).toBe(403);
  });
});

describe('news', () => {
  const post = (over: object = {}) => s.admin.post('/website/news').send({ title: 'Annual day on 14 December', body: 'All families are welcome.', ...over });

  test('a draft is not public; a published post is, newest first', async () => {
    const first = ok(await post()).id;
    expect((await site('news')).body).toEqual([]);
    ok(await s.admin.post(`/website/news/${first}/publish`).send({ published: true }));
    const second = ok(await post({ title: 'Sports day', body: 'Races from 9.' })).id;
    ok(await s.admin.post(`/website/news/${second}/publish`).send({ published: true }));
    expect(((await site('news')).body as { title: string }[]).map((n) => n.title)).toEqual(['Sports day', 'Annual day on 14 December']);
  });

  test('can be taken down again', async () => {
    const { id } = ok(await post());
    ok(await s.admin.post(`/website/news/${id}/publish`).send({ published: true }));
    ok(await s.admin.post(`/website/news/${id}/publish`).send({ published: false }));
    expect((await site('news')).body).toEqual([]);
  });

  test('can be corrected, and the staff list shows drafts too', async () => {
    const { id } = ok(await post());
    ok(await s.admin.put(`/website/news/${id}`).send({ title: 'Annual day on 15 December', body: 'All families are welcome.' }));
    expect((await s.admin.get('/website/news')).body.items).toEqual([expect.objectContaining({ title: 'Annual day on 15 December', published: false })]);
  });

  test('is for the website editors only, and publishing is in the audit trail', async () => {
    expect((await s.meera.post('/website/news').send({ title: 'x y', body: 'x y z' })).status).toBe(403);
    const { id } = ok(await post());
    ok(await s.admin.post(`/website/news/${id}/publish`).send({ published: true }));
    expect(await t.db.auditEvent.count({ where: { action: 'news.published', entityId: id } })).toBe(1);
  });
});
