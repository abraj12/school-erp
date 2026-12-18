'use client';
import type { AnnouncementView, Audience, DeliveryLogRow, Page } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { AttachmentsDialog } from '@/components/documents';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle } from '@/components/ui';
import { api } from '@/lib/api';

export default function AnnouncementsPage() {
  const t = useTranslations('announcements');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const [writing, setWriting] = useState(false);
  const [filesOf, setFilesOf] = useState<AnnouncementView | null>(null);
  const [confirming, setConfirming] = useState<{ item: AnnouncementView; recipients: number } | null>(null);
  const list = useQuery({ queryKey: ['announcements'], queryFn: () => api<Page<AnnouncementView>>('/announcements') });
  const log = useQuery({ queryKey: ['deliveries'], queryFn: () => api<Page<DeliveryLogRow>>('/notification-deliveries') });
  const create = useMutation({
    mutationFn: (f: FormData) => {
      const audience: Audience = { ...(f.has('staff') ? { staff: true } : {}), ...(f.has('guardians') ? { guardians: { all: true as const } } : {}) };
      return api('/announcements', { method: 'POST', body: { title: f.get('title'), body: f.get('body'), audience } });
    },
    onSuccess: async () => {
      setWriting(false);
      await qc.invalidateQueries();
    },
  });
  // The count is fetched before the confirmation opens, so the publisher sees it before anything is sent.
  const preview = useMutation({
    mutationFn: async (item: AnnouncementView) => ({ item, ...(await api<{ recipients: number }>('/announcements/audience-preview', { method: 'POST', body: { audience: item.audience } })) }),
    onSuccess: setConfirming,
  });
  const move = useMutation({
    mutationFn: (v: { id: string; to: 'publish' | 'retract' }) => api(`/announcements/${v.id}/${v.to}`, { method: 'POST' }),
    onSuccess: async () => {
      setConfirming(null);
      await qc.invalidateQueries();
    },
  });

  if (list.error) return <LoadError error={list.error} retry={() => void list.refetch()} />;
  if (!list.data) return <Loading />;
  return (
    <>
      <PageTitle>{t('title')}</PageTitle>
      <div className="flex flex-col gap-6">
        <TablePanel
          title={t('title')}
          action={<Button onClick={() => { create.reset(); setWriting(true); }}>{t('write')}</Button>}
          head={[t('subject'), t('status'), t('actions')]}
          empty={t('none')}
          rows={list.data.items.map((a) => ({ key: a.id, cells: [a.title, t(a.status),
            <span key="a" className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => setFilesOf(a)}>{t('files')}</Button>
              {a.status === 'DRAFT' ? <Button variant="secondary" onClick={() => preview.mutate(a)}>{t('publish')}</Button>
                : a.status === 'PUBLISHED' ? <Button variant="secondary" onClick={() => move.mutate({ id: a.id, to: 'retract' })}>{t('retract')}</Button>
                : null}
            </span>,
          ] }))}
        />
        <FormError error={preview.error ?? (confirming ? null : move.error)} />
        {log.data && (
          <TablePanel
            title={t('deliveries')}
            head={[t('event'), t('channel'), t('to'), t('result')]}
            empty={t('noDeliveries')}
            rows={log.data.items.map((d) => ({ key: d.id, cells: [d.event, d.channel, d.destination, d.error ? `${d.status} (${d.error})` : d.status] }))}
          />
        )}
      </div>
      <Dialog title={t('write')} open={writing} onClose={() => setWriting(false)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); create.mutate(new FormData(e.currentTarget)); }}>
          <Field label={t('subject')} name="title" required />
          <label className="flex flex-col gap-1 text-sm font-semibold">
            {t('body')}
            <textarea name="body" required rows={5} className="rounded-control border border-[#8495a6] bg-paper px-3 py-2 text-base font-normal" />
          </label>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-semibold">{t('audience')}</legend>
            {(['staff', 'guardians'] as const).map((k) => (
              <label key={k} className="flex min-h-10 items-center gap-2 text-sm">
                <input type="checkbox" name={k} className="size-5 accent-board" />
                {t(k)}
              </label>
            ))}
          </fieldset>
          <FormError error={create.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setWriting(false)}>{c('cancel')}</Button>
            <Button type="submit" disabled={create.isPending}>{t('saveDraft')}</Button>
          </div>
        </form>
      </Dialog>
      <AttachmentsDialog title={filesOf ? t('filesFor', { name: filesOf.title }) : ''} path={filesOf ? `/announcements/${filesOf.id}/files` : ''} open={filesOf !== null} onClose={() => setFilesOf(null)} canAdd={filesOf?.status === 'DRAFT'} />
      <Dialog title={confirming ? t('confirmTitle', { title: confirming.item.title }) : ''} open={confirming !== null} onClose={() => setConfirming(null)}>
        {confirming && (
          <div className="flex flex-col gap-4">
            <p className="text-sm">{t('confirmBody', { count: confirming.recipients })}</p>
            <FormError error={move.error} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setConfirming(null)}>{c('cancel')}</Button>
              <Button disabled={move.isPending} onClick={() => move.mutate({ id: confirming.item.id, to: 'publish' })}>{t('publish')}</Button>
            </div>
          </div>
        )}
      </Dialog>
    </>
  );
}
