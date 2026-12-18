'use client';
import type { InterviewView, JobApplicationView } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { upload, useDownload } from '@/components/documents';
import { Button, Dialog, Field, FormError, Loading, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime, list, inIndia } from '@/lib/learning';

const TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
const OUTCOMES = ['RECOMMENDED', 'ON_HOLD', 'NOT_RECOMMENDED'] as const;

/** A candidate's CV and interviews, in one place. */
export function CandidateDialog({ application, onClose }: { application: JobApplicationView | null; onClose: () => void }) {
  const t = useTranslations('recruit');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const id = application?.id ?? '';
  const interviews = useQuery({ queryKey: ['interviews', id], enabled: !!id, queryFn: list<InterviewView>(`/job-applications/${id}/interviews`) });
  const done = () => Promise.all([qc.invalidateQueries({ queryKey: ['interviews', id] }), qc.invalidateQueries({ queryKey: ['job-applications'] })]);
  const download = useDownload();
  const cv = useMutation({
    mutationFn: async (file: File) => {
      if (!TYPES.includes(file.type)) throw new Error(t('wrongType'));
      const fileId = await upload(file, 'RESTRICTED', t('uploadFailed'));
      await api(`/job-applications/${id}/resume`, { method: 'POST', body: { fileId } });
    },
    onSuccess: done,
  });
  const schedule = useMutation({
    mutationFn: (f: FormData) => api(`/job-applications/${id}/interviews`, { method: 'POST', body: { scheduledAt: inIndia(String(f.get('at'))), panel: String(f.get('panel')).trim() } }),
    onSuccess: done,
  });
  const score = useMutation({
    mutationFn: (v: { id: string; f: FormData }) => api(`/interviews/${v.id}/score`, { method: 'POST', body: { score: Number(v.f.get('score')), outcome: String(v.f.get('outcome')) } }),
    onSuccess: done,
  });
  const resume = application?.resume;
  const now = Date.now();
  return (
    <Dialog title={application ? t('title', { name: application.name }) : ''} open={application !== null} onClose={onClose}>
      {application && (
        <div className="flex flex-col gap-5 text-sm">
          <section aria-labelledby="cv-h" className="flex flex-col gap-2">
            <h3 id="cv-h" className="font-semibold">{t('cv')}</h3>
            {resume ? (
              <p className="flex flex-wrap items-center gap-2">
                <span className="break-all">{resume.name}</span>
                {resume.scan === 'CLEAN'
                  ? <Button variant="secondary" aria-label={t('downloadCv')} onClick={() => download.mutate(resume.id)}>{t('download')}</Button>
                  : <span role="status" className="text-ink-soft">{t(`scan_${resume.scan}`)}</span>}
              </p>
            ) : <p className="text-ink-soft">{t('noCv')}</p>}
            <Field label={resume ? t('replaceCv') : t('addCv')} name="cv" type="file" accept={TYPES.join(',')} disabled={cv.isPending}
              onChange={(e) => { const file = e.target.files?.[0]; if (file) cv.mutate(file); e.target.value = ''; }} />
            {cv.isPending && <p role="status">{t('uploading')}</p>}
            <FormError error={cv.error ?? download.error} />
          </section>

          <section aria-labelledby="iv-h" className="flex flex-col gap-3">
            <h3 id="iv-h" className="font-semibold">{t('interviews')}</h3>
            {!interviews.data ? <Loading /> : interviews.data.items.length === 0 ? <p className="text-ink-soft">{t('noInterviews')}</p> : (
              <ul className="divide-y divide-line">
                {interviews.data.items.map((i) => (
                  <li key={i.id} className="flex flex-col gap-2 py-2">
                    <span>{dateTime.format(new Date(i.scheduledAt))}<span className="ml-2 text-ink-soft">{i.panel}</span></span>
                    {i.score !== null && i.outcome && <span>{t('result', { score: i.score, outcome: t(i.outcome) })}</span>}
                    {Date.parse(i.scheduledAt) <= now && (
                      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); score.mutate({ id: i.id, f: new FormData(e.currentTarget) }); }}>
                        <Field label={t('score')} name="score" type="number" min={0} max={100} required defaultValue={i.score ?? ''} />
                        <Select label={t('outcome')} name="outcome" defaultValue={i.outcome ?? 'ON_HOLD'}>
                          {OUTCOMES.map((o) => <option key={o} value={o}>{t(o)}</option>)}
                        </Select>
                        <Button type="submit" variant="secondary" disabled={score.isPending}>{i.score === null ? t('saveScore') : t('changeScore')}</Button>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <FormError error={score.error} />
            {application.status === 'INTERVIEW' && (
              <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); const form = e.currentTarget; schedule.mutate(new FormData(form), { onSuccess: () => form.reset() }); }}>
                <Field label={t('when')} name="at" type="datetime-local" required />
                <Field label={t('panel')} name="panel" required maxLength={300} />
                <FormError error={schedule.error} />
                <div><Button type="submit" variant="secondary" disabled={schedule.isPending}>{t('schedule')}</Button></div>
              </form>
            )}
          </section>
          <div className="flex justify-end"><Button variant="secondary" onClick={onClose}>{c('close')}</Button></div>
        </div>
      )}
    </Dialog>
  );
}
