'use client';
import type { SchoolDocumentListItem, SchoolDocumentView } from '@erp/contracts';
import { documentCategories } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { list, useCan, useSend } from '@/lib/learning';

type Open = { kind: 'new' } | { kind: 'read' | 'revise'; id: string };

export default function CircularsPage() {
  const t = useTranslations('circulars');
  const c = useTranslations('common');
  const manage = useCan()('school_documents.manage');
  const [open, setOpen] = useState<Open | null>(null);
  const act = useSend(() => setOpen(null));
  const q = useQuery({ queryKey: ['school-documents'], queryFn: list<SchoolDocumentListItem>('/school-documents') });
  const id = open && open.kind !== 'new' ? open.id : '';
  const doc = useQuery({ queryKey: ['school-document', id], enabled: id !== '', queryFn: () => api<SchoolDocumentView>(`/school-documents/${id}`) });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  const show = (next: Open) => { act.reset(); setOpen(next); };
  const area = 'rounded-control border border-[#8495a6] bg-paper px-3 py-2 text-base';
  return (
    <>
      <PageTitle help={manage ? t('help') : undefined}>{t('title')}</PageTitle>
      <div className="flex flex-col gap-6">
        {!open && <FormError error={act.error} />}
        <TablePanel
          title={t('list')}
          action={manage && <Button onClick={() => show({ kind: 'new' })}>{t('add')}</Button>}
          head={[t('number'), t('name'), t('category'), t('status'), t('actions')]}
          empty={t('none')}
          rows={q.data.items.map((d) => ({ key: d.id, cells: [d.docNumber, d.title, t(d.category), t(d.status),
            <span key="a" className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => show({ kind: 'read', id: d.id })}>{t('read')}</Button>
              {manage && (d.status === 'DRAFT' || d.status === 'APPROVED') && <Button variant="secondary" onClick={() => show({ kind: 'revise', id: d.id })}>{t('revise')}</Button>}
              {manage && d.status === 'DRAFT' && <Button variant="secondary" onClick={() => act.mutate({ path: `/school-documents/${d.id}/submit` })}>{t('sendForApproval')}</Button>}
            </span>,
          ] }))}
        />
      </div>
      <Dialog title={open?.kind === 'new' ? t('add') : (doc.data?.title ?? t('title'))} open={open !== null} onClose={() => setOpen(null)}>
        {open?.kind === 'read' ? (
          <>
            {doc.error ? <FormError error={doc.error} /> : !doc.data ? <Loading /> : (
              <>
                <p className="text-sm text-ink-soft">{t('versionLine', { number: doc.data.docNumber, version: doc.data.version })}</p>
                <p className="mt-3 max-h-[50dvh] overflow-y-auto whitespace-pre-line text-sm">{doc.data.body}</p>
              </>
            )}
            <div className="mt-4 flex justify-end"><Button variant="secondary" onClick={() => setOpen(null)}>{t('close')}</Button></div>
          </>
        ) : open?.kind === 'revise' && !doc.data ? (
          <Loading />
        ) : (
          <form className="flex flex-col gap-4" onSubmit={(e) => {
            e.preventDefault();
            if (!open) return;
            const f = new FormData(e.currentTarget);
            if (open.kind === 'new') act.mutate({ path: '/school-documents', body: { title: f.get('title'), category: f.get('category'), body: f.get('body') } });
            else act.mutate({ path: `/school-documents/${open.id}/versions`, body: { body: f.get('body'), changeNote: f.get('changeNote') } });
          }}>
            {open?.kind === 'new' && (
              <>
                <Field label={t('name')} name="title" required />
                <Select label={t('category')} name="category">
                  {documentCategories.map((k) => <option key={k} value={k}>{t(k)}</option>)}
                </Select>
              </>
            )}
            <label className="flex flex-col gap-1">
              <span className="text-sm font-semibold">{t('text')}</span>
              <textarea name="body" rows={10} required className={area} defaultValue={open?.kind === 'revise' ? doc.data?.body : ''} />
            </label>
            {open?.kind === 'revise' && <Field label={t('changeNote')} name="changeNote" required />}
            <FormError error={act.error} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setOpen(null)}>{c('cancel')}</Button>
              <Button type="submit" disabled={act.isPending}>{c('save')}</Button>
            </div>
          </form>
        )}
      </Dialog>
    </>
  );
}
