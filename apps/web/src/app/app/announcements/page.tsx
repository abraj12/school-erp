'use client';
import type { AckSummary, AnnouncementView, Audience, DeliveryLogRow, Page } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { AttachmentsDialog } from '@/components/documents';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime, inIndia } from '@/lib/learning';

export default function AnnouncementsPage() {
  const t = useTranslations('announcements');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const [writing, setWriting] = useState(false);
  const [filesOf, setFilesOf] = useState<AnnouncementView | null>(null);
  const [scheduling, setScheduling] = useState<AnnouncementView | null>(null);
  const [readBy, setReadBy] = useState<AnnouncementView | null>(null);
  const [confirming, setConfirming] = useState<{ item: AnnouncementView; recipients: number } | null>(null);
  const list = useQuery({ queryKey: ['announcements'], queryFn: () => api<Page<AnnouncementView>>('/announcements') });
  const log = useQuery({ queryKey: ['deliveries'], queryFn: () => api<Page<DeliveryLogRow>>('/notification-deliveries') });
  const create = useMutation({
    mutationFn: (f: FormData) => {
      const audience: Audience = { ...(f.has('staff') ? { staff: true } : {}), ...(f.has('guardians') ? { guardians: { all: true as const } } : {}) };
      return api('/announcements', { method: 'POST', body: { title: f.get('title'), body: f.get('body'), audience, requiresAck: f.has('requiresAck') } });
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
    mutationFn: (v: { id: string; to: 'publish' | 'retract' | 'unschedule' }) => api(`/announcements/${v.id}/${v.to}`, { method: 'POST' }),
    onSuccess: async () => {
      setConfirming(null);
      await qc.invalidateQueries();
    },
  });

  const schedule = useMutation({
    mutationFn: (v: { id: string; at: string }) => api(`/announcements/${v.id}/schedule`, { method: 'POST', body: { publishAt: inIndia(v.at) } }),
    onSuccess: async () => {
      setScheduling(null);
      await qc.invalidateQueries();
    },
  });
  const acks = useQuery({ queryKey: ['acks', readBy?.id], enabled: readBy !== null, queryFn: () => api<AckSummary>(`/announcements/${readBy?.id}/acknowledgements`) });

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
          rows={list.data.items.map((a) => ({ key: a.id, cells: [a.title, a.status === 'SCHEDULED' && a.publishAt ? t('scheduledFor', { when: dateTime.format(new Date(a.publishAt)) }) : t(a.status),
            <span key="a" className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => setFilesOf(a)}>{t('files')}</Button>
              {a.status === 'DRAFT' && <Button variant="secondary" onClick={() => { schedule.reset(); setScheduling(a); }}>{t('schedule')}</Button>}
              {(a.status === 'DRAFT' || a.status === 'SCHEDULED') && <Button variant="secondary" onClick={() => preview.mutate(a)}>{a.status === 'SCHEDULED' ? t('publishNow') : t('publish')}</Button>}
              {a.status === 'SCHEDULED' && <Button variant="secondary" onClick={() => move.mutate({ id: a.id, to: 'unschedule' })}>{t('unschedule')}</Button>}
              {a.status === 'PUBLISHED' && <Button variant="secondary" onClick={() => move.mutate({ id: a.id, to: 'retract' })}>{t('retract')}</Button>}
              {a.status === 'PUBLISHED' && a.requiresAck && <Button variant="secondary" onClick={() => setReadBy(a)}>{t('readBy')}</Button>}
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
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <input type="checkbox" name="requiresAck" className="size-5 accent-board" />
            {t('needsAck')}
          </label>
          <FormError error={create.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setWriting(false)}>{c('cancel')}</Button>
            <Button type="submit" disabled={create.isPending}>{t('saveDraft')}</Button>
          </div>
        </form>
      </Dialog>
      <Dialog title={scheduling ? t('scheduleTitle', { title: scheduling.title }) : ''} open={scheduling !== null} onClose={() => setScheduling(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (scheduling) schedule.mutate({ id: scheduling.id, at: String(new FormData(e.currentTarget).get('at')) }); }}>
          <Field label={t('sendAt')} name="at" type="datetime-local" required />
          <FormError error={schedule.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setScheduling(null)}>{c('cancel')}</Button>
            <Button type="submit" disabled={schedule.isPending}>{t('schedule')}</Button>
          </div>
        </form>
      </Dialog>
      <Dialog title={readBy ? t('readByTitle', { title: readBy.title }) : ''} open={readBy !== null} onClose={() => setReadBy(null)}>
        {!acks.data ? <Loading /> : (
          <div className="flex flex-col gap-3 text-sm">
            <p>{t('ackCount', { done: acks.data.acknowledged, total: acks.data.recipients })}</p>
            {acks.data.pending.length === 0 ? <p>{t('noPending')}</p> : (
              <>
                <h3 className="font-semibold">{t('stillToRead')}</h3>
                <ul className="divide-y divide-line">{acks.data.pending.map((p) => <li key={p.personId} className="py-1">{p.name}</li>)}</ul>
              </>
            )}
            <div className="flex justify-end"><Button variant="secondary" onClick={() => setReadBy(null)}>{c('close')}</Button></div>
          </div>
        )}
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
