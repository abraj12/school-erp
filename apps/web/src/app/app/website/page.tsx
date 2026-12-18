'use client';
import type { AlbumView, AlumniView, NewsView, StudentListItem, WebsitePageView } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { opts, useForms } from '@/components/ops';
import { TablePanel } from '@/components/table';
import { Button, FormError, LoadError, Loading, PageTitle } from '@/components/ui';
import { list, useCan, useSend } from '@/lib/learning';

const MAX_BYTES = 650_000;

/**
 * Turns whatever the camera produced into a JPEG small enough to store. Drawing it onto a canvas also
 * applies the camera's rotation, which has to happen here because the server strips the EXIF data.
 */
async function prepare(file: File): Promise<Blob> {
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    for (let side = 1600; side >= 500; side = Math.round(side * 0.75)) {
      const scale = Math.min(1, side / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(image.width * scale);
      canvas.height = Math.round(image.height * scale);
      const context = canvas.getContext('2d');
      if (!context) break;
      // JPEG has no transparency; without this a transparent PNG would come out black.
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.85, 0.7, 0.55]) {
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (blob && blob.size <= MAX_BYTES) return blob;
      }
    }
  } finally {
    image.close();
  }
  throw new Error('Could not make this photo small enough');
}

const base64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('Could not read the photo'));
    reader.readAsDataURL(blob);
  });

function PhotoButton({ path, label }: { path: string; label?: string }) {
  const t = useTranslations('engage');
  const send = useSend();
  const [unreadable, setUnreadable] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const add = async (file: File) => {
    send.reset();
    setUnreadable(false);
    setPreparing(true);
    try {
      send.mutate({ path, body: { data: await base64(await prepare(file)) } });
    } catch {
      setUnreadable(true);
    } finally {
      setPreparing(false);
    }
  };
  return (
    <span className="flex flex-col gap-1">
      <label className="text-sm">
        <span className="block font-semibold">{label ?? t('addPhoto')}</span>
        <input type="file" accept="image/jpeg,image/png,image/webp" disabled={preparing || send.isPending} onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void add(file);
        }} />
      </label>
      {(preparing || send.isPending) && <span role="status" className="text-sm">{t('photoUploading')}</span>}
      {unreadable && <span role="alert" className="text-sm text-alarm">{t('photoUnreadable')}</span>}
      <FormError error={send.error} />
    </span>
  );
}

export default function WebsitePage() {
  const t = useTranslations('engage');
  const can = useCan();
  const f = useForms();
  const pages = useQuery({ queryKey: ['website-pages'], enabled: can('website.manage'), queryFn: list<WebsitePageView>('/website/pages') });
  const albums = useQuery({ queryKey: ['albums'], enabled: can('gallery.manage'), queryFn: list<AlbumView>('/albums') });
  const news = useQuery({ queryKey: ['website-news'], enabled: can('website.manage'), queryFn: list<NewsView>('/website/news') });
  const alumni = useQuery({ queryKey: ['alumni'], enabled: can('alumni.manage'), queryFn: list<AlumniView>('/alumni') });
  const graduates = useQuery({ queryKey: ['graduates'], enabled: can('alumni.manage'), queryFn: list<StudentListItem>('/students?limit=100') });
  const error = pages.error ?? news.error ?? albums.error ?? alumni.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if ((can('website.manage') && (!pages.data || !news.data)) || (can('gallery.manage') && !albums.data)) return <Loading />;
  const finished = (graduates.data?.items ?? []).filter((s) => s.status === 'GRADUATED').map((s) => ({ id: s.id, name: [s.firstName, s.lastName].filter(Boolean).join(' ') }));
  return (
    <>
      <PageTitle>{t('websiteTitle')}</PageTitle>
      <div className="flex flex-col gap-6">
        {pages.data && (
          <TablePanel
            title={t('pages')}
            action={<Button onClick={() => f.show({
              title: t('addPage'), path: '/website/pages',
              fields: [{ name: 'slug', label: t('address') }, { name: 'title', label: t('title') }, { name: 'body', label: t('pageText'), type: 'textarea' }, { name: 'inMenu', label: t('inMenu'), type: 'checkbox' }, { name: 'menuOrder', label: t('menuOrder'), type: 'number', value: '0' }],
              body: (v) => ({ slug: v.slug, title: v.title, body: v.body, inMenu: v.inMenu === 'on', menuOrder: Number(v.menuOrder || 0) }),
            })}>{t('addPage')}</Button>}
            head={[t('title'), t('address'), t('menu'), t('actions')]}
            empty={t('noPages')}
            rows={pages.data.items.map((p) => ({ key: p.id, cells: [p.title,
              p.published ? <a key="l" className="underline" href={`/site/${p.slug}`} target="_blank" rel="noopener noreferrer">/site/{p.slug}</a> : `/site/${p.slug}`,
              p.inMenu ? t('inMenuAt', { n: p.menuOrder }) : t('notInMenu'),
              <span key="p" className="flex flex-wrap items-center gap-3">
                <Button variant="secondary" onClick={() => f.act(`/website/pages/${p.id}/publish`, { published: !p.published })}>{p.published ? t('takeOffline') : t('publish')}</Button>
                <Button variant="secondary" aria-label={t('menuFor', { title: p.title })} onClick={() => f.show({
                  title: t('menuFor', { title: p.title }), path: `/website/pages/${p.id}`, method: 'PUT',
                  fields: [{ name: 'inMenu', label: t('inMenu'), type: 'checkbox', value: p.inMenu ? 'on' : '' }, { name: 'menuOrder', label: t('menuOrder'), type: 'number', value: String(p.menuOrder) }],
                  body: (v) => ({ slug: p.slug, title: p.title, body: p.body, inMenu: v.inMenu === 'on', menuOrder: Number(v.menuOrder || 0) }),
                })}>{t('menu')}</Button>
                <PhotoButton path={`/website/pages/${p.id}/image`} label={p.hasImage ? t('replacePicture', { title: p.title }) : t('addPicture', { title: p.title })} />
                {p.hasImage && <Button variant="secondary" aria-label={t('removePictureNamed', { title: p.title })} onClick={() => f.act(`/website/pages/${p.id}/image`, {}, 'DELETE')}>{t('removePicture')}</Button>}
              </span>,
            ] }))}
          />
        )}
        {news.data && (
          <TablePanel
            title={t('news')}
            action={<Button variant="secondary" onClick={() => f.show({ title: t('addNews'), path: '/website/news', fields: [{ name: 'title', label: t('title') }, { name: 'body', label: t('newsText'), type: 'textarea' }], body: (v) => ({ title: v.title, body: v.body }) })}>{t('addNews')}</Button>}
            head={[t('title'), t('status'), t('actions')]}
            empty={t('noNews')}
            rows={news.data.items.map((n) => ({ key: n.id, cells: [n.title, n.published ? t('onWebsite') : t('draft'),
              <Button key="p" variant="secondary" aria-label={n.published ? t('takeDownNamed', { title: n.title }) : t('publishNamed', { title: n.title })} onClick={() => f.act(`/website/news/${n.id}/publish`, { published: !n.published })}>{n.published ? t('takeOffline') : t('publish')}</Button>,
            ] }))}
          />
        )}
        {albums.data && (
          <TablePanel
            title={t('albums')}
            action={<Button variant="secondary" onClick={() => f.show({ title: t('addAlbum'), path: '/albums', fields: [{ name: 'title', label: t('title') }], body: (v) => ({ title: v.title }) })}>{t('addAlbum')}</Button>}
            head={[t('title'), t('photos'), t('actions')]}
            empty={t('noAlbums')}
            rows={albums.data.items.map((a) => ({ key: a.id, cells: [a.title, a.photos.length,
              <span key="a" className="flex flex-wrap items-center gap-3">
                <PhotoButton path={`/albums/${a.id}/photos`} />
                {a.published ? t('sharedWithParents') : <Button variant="secondary" onClick={() => f.show({ title: t('shareAlbum', { title: a.title }), path: `/albums/${a.id}/publish`, submit: t('share'), fields: [{ name: 'ok', label: t('consentBox'), type: 'checkbox' }], body: (v) => ({ consentConfirmed: v.ok === 'on' }) })}>{t('shareWithParents')}</Button>}
              </span>,
            ] }))}
          />
        )}
        {alumni.data && (
          <TablePanel
            title={t('alumni')}
            action={finished.length > 0 && <Button variant="secondary" onClick={() => f.show({ title: t('addAlumnus'), path: '/alumni', fields: [{ name: 'student', label: t('student'), options: opts(finished) }, { name: 'note', label: t('howTheyAgreed') }], body: (v) => ({ studentId: v.student, consentNote: v.note }) })}>{t('addAlumnus')}</Button>}
            head={[t('name'), t('howTheyAgreed')]}
            empty={t('noAlumni')}
            rows={alumni.data.items.map((a) => ({ key: a.id, cells: [a.name, a.consentNote] }))}
          />
        )}
      </div>
      {f.ui}
    </>
  );
}
