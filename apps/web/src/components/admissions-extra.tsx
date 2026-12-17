'use client';
import type { ApplicationView, EnquiryListItem, EnquiryView, FunnelView, Page } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { upload } from '@/components/documents';
import { useForms } from '@/components/ops';
import { Button, Dialog, Field, FormError, Loading, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';

export function Funnel({ cycleId }: { cycleId: string }) {
  const t = useTranslations('admissions');
  const q = useQuery({ queryKey: ['funnel', cycleId], queryFn: () => api<FunnelView>(`/admission-cycles/${cycleId}/funnel`) });
  if (!q.data) return null;
  const f = q.data;
  return (
    <ul>
      {(['enquiries', 'applications', 'underReview', 'offered', 'accepted', 'registered', 'closed'] as const).map((k) => (
        <li key={k}>{t(`f_${k}`, { count: f[k] })}</li>
      ))}
    </ul>
  );
}

export function FollowUp({ enquiry, onClose }: { enquiry: EnquiryListItem | null; onClose: () => void }) {
  const t = useTranslations('admissions');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const id = enquiry?.id;
  const q = useQuery({ queryKey: ['enquiry', id], enabled: !!id, queryFn: () => api<EnquiryView>(`/enquiries/${id}`) });
  const officers = useQuery({ queryKey: ['enquiry-officers'], enabled: !!id, queryFn: () => api<Page<{ id: string; name: string }>>('/enquiry-officers') });
  const act = useMutation({
    mutationFn: (v: { path: string; method?: string; body?: unknown }) => api(v.path, { method: v.method ?? 'POST', body: v.body ?? {} }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['enquiry', id] }),
  });
  return (
    <Dialog title={enquiry ? t('followUpFor', { name: enquiry.childName }) : ''} open={enquiry !== null} onClose={onClose}>
      {!q.data || !officers.data ? (
        <Loading />
      ) : (
        <div className="flex flex-col gap-4">
          <Select label={t('handledBy')} value={q.data.assignedTo?.id ?? ''} disabled={act.isPending} onChange={(e) => act.mutate({ path: `/enquiries/${id}`, method: 'PATCH', body: { assignedTo: e.target.value || null } })}>
            <option value="">{t('nobody')}</option>
            {officers.data.items.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </Select>
          {q.data.followups.length === 0 ? (
            <p className="text-sm text-ink-soft">{t('noFollowups')}</p>
          ) : (
            <ul className="divide-y divide-line">
              {q.data.followups.map((f) => (
                <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <span className={f.done ? 'text-ink-soft line-through' : ''}>{f.dueOn}: {f.note}</span>
                  {!f.done && <Button variant="secondary" disabled={act.isPending} onClick={() => act.mutate({ path: `/enquiries/${id}/followups/${f.id}/done` })}>{t('markDone')}</Button>}
                </li>
              ))}
            </ul>
          )}
          <form className="flex flex-col gap-3 border-t border-line pt-4" onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const f = new FormData(form);
            act.mutate({ path: `/enquiries/${id}/followups`, body: { dueOn: f.get('dueOn'), note: f.get('note') } }, { onSuccess: () => form.reset() });
          }}>
            <Field label={t('followUpOn')} name="dueOn" type="date" required />
            <Field label={t('followUpNote')} name="note" required />
            <div><Button type="submit" disabled={act.isPending}>{t('addFollowUp')}</Button></div>
          </form>
          <FormError error={act.error} />
          <div className="flex justify-end"><Button variant="secondary" onClick={onClose}>{c('close')}</Button></div>
        </div>
      )}
    </Dialog>
  );
}

type Doc = ApplicationView['documents'][number];

/** The scan attached to one document of an application: upload, progress of the virus check, download. */
export function DocumentScan({ applicationId, doc, canManage }: { applicationId: string; doc: Doc; canManage: boolean }) {
  const t = useTranslations('admissions');
  const d = useTranslations('documents');
  const qc = useQueryClient();
  const add = useMutation({
    mutationFn: async (file: File) => {
      const fileId = await upload(file, 'CONFIDENTIAL', d('uploadFailed'));
      await api(`/applications/${applicationId}/documents/${doc.documentTypeId}/file`, { method: 'POST', body: { fileId } });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['application', applicationId] }),
  });
  const download = useMutation({
    mutationFn: (fileId: string) => api<{ url: string }>(`/files/${fileId}/download-url`),
    onSuccess: ({ url }) => {
      const a = document.createElement('a');
      a.href = url;
      a.download = '';
      a.click();
    },
  });
  const scan = doc.file?.scan;
  return (
    <span className="flex w-full flex-wrap items-center gap-3">
      {doc.file && <span className="break-all text-ink-soft">{doc.file.name}</span>}
      {scan && scan !== 'CLEAN' && <span role="status" className={scan === 'PENDING' ? 'text-ink-soft' : 'text-alarm'}>{d(`scan_${scan}`)}</span>}
      {doc.file && scan === 'CLEAN' && <Button variant="secondary" aria-label={d('downloadNamed', { name: doc.name })} onClick={() => download.mutate(doc.file!.id)}>{d('download')}</Button>}
      {canManage && (
        <label className="text-sm text-board underline focus-within:outline-2">
          {add.isPending ? d('uploading') : t(doc.file ? 'replaceScan' : 'uploadScan', { name: doc.name })}
          <input type="file" className="sr-only" accept="application/pdf,image/jpeg,image/png,image/webp" disabled={add.isPending}
            onChange={(e) => { const file = e.target.files?.[0]; if (file) add.mutate(file); e.target.value = ''; }} />
        </label>
      )}
      <FormError error={add.error ?? download.error} />
    </span>
  );
}

export function Assessments({ application, canManage }: { application: ApplicationView; canManage: boolean }) {
  const t = useTranslations('admissions');
  const forms = useForms();
  const base = `/applications/${application.id}/assessments`;
  return (
    <Panel>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{t('assessments')}</h2>
        {canManage && <Button onClick={() => forms.show({
          title: t('addAssessment'), path: base,
          fields: [{ name: 'kind', label: t('assessmentKind'), options: (['TEST', 'INTERVIEW'] as const).map((k) => ({ value: k, label: t(k) })) }, { name: 'at', label: t('assessmentAt'), type: 'datetime-local' }],
          body: (v) => ({ kind: v.kind, scheduledAt: new Date(v.at!).toISOString() }),
        })}>{t('addAssessment')}</Button>}
      </div>
      {application.assessments.length === 0 ? (
        <p className="text-sm text-ink-soft">{t('noAssessments')}</p>
      ) : (
        <ul className="divide-y divide-line">
          {application.assessments.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
              <span>
                <span className="font-semibold">{t(x.kind)}</span>, {new Date(x.scheduledAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' })}
                {x.score !== null && <span className="ml-2">{t('scoreIs', { score: x.score })}</span>}
                {x.remarks && <span className="block text-ink-soft">{x.remarks}</span>}
              </span>
              {canManage && <Button variant="secondary" onClick={() => forms.show({
                title: t('recordResult'), path: `${base}/${x.id}`, method: 'PATCH',
                fields: [{ name: 'score', label: t('score'), type: 'number', optional: true, value: x.score === null ? '' : String(x.score) }, { name: 'remarks', label: t('remarks'), optional: true, value: x.remarks ?? '' }],
                body: (v) => ({ score: v.score === '' ? null : Number(v.score), remarks: v.remarks || null }),
              })}>{t('recordResult')}</Button>}
            </li>
          ))}
        </ul>
      )}
      {forms.ui}
    </Panel>
  );
}
