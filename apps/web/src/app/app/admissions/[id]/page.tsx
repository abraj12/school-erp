'use client';
import type { ApplicationStatus, ApplicationView } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { Assessments, DocumentScan } from '@/components/admissions-extra';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/me';

type To = 'SUBMITTED' | 'UNDER_REVIEW' | 'TEST_SCHEDULED' | 'WAITLISTED' | 'OFFERED' | 'ACCEPTED' | 'REJECTED' | 'WITHDRAWN';
// Which buttons to draw. The API decides what is actually allowed.
const NEXT: Record<ApplicationStatus, readonly To[]> = {
  DRAFT: ['SUBMITTED', 'WITHDRAWN'],
  SUBMITTED: ['UNDER_REVIEW', 'WITHDRAWN'],
  UNDER_REVIEW: ['TEST_SCHEDULED', 'OFFERED', 'WAITLISTED', 'REJECTED', 'WITHDRAWN'],
  TEST_SCHEDULED: ['OFFERED', 'WAITLISTED', 'REJECTED', 'WITHDRAWN'],
  WAITLISTED: ['OFFERED', 'REJECTED', 'WITHDRAWN'],
  OFFERED: ['ACCEPTED', 'WITHDRAWN'],
  ACCEPTED: ['WITHDRAWN'],
  REJECTED: [], WITHDRAWN: [], REGISTERED: [], EXPIRED: [],
};
const DECISIONS: ReadonlySet<To> = new Set(['OFFERED', 'WAITLISTED', 'REJECTED']);
type Open = { kind: 'move'; to: To } | { kind: 'register' };

export default function ApplicationPage() {
  const { id } = useParams<{ id: string }>();
  const t = useTranslations('admissions');
  const c = useTranslations('common');
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const can = (p: string) => me.data?.permissions.includes(p) ?? false;
  const [open, setOpen] = useState<Open | null>(null);
  const q = useQuery({
    queryKey: ['application', id],
    queryFn: () => api<ApplicationView>(`/applications/${id}`),
    // Keep looking while an uploaded scan is waiting for its virus check.
    refetchInterval: (x) => (x.state.data?.documents.some((doc) => doc.file?.scan === 'PENDING') ? 3000 : false),
  });
  const act = useMutation({
    mutationFn: (v: { path: string; method?: string; body: unknown }) => api<{ studentId?: string }>(v.path, { method: v.method ?? 'POST', body: v.body }),
    onSuccess: async (res) => {
      const registered = open?.kind === 'register' ? res.studentId : undefined;
      setOpen(null);
      await qc.invalidateQueries();
      if (registered) router.push(`/app/students/${registered}`);
    },
  });
  const show = (next: Open) => {
    act.reset();
    setOpen(next);
  };
  const submit = (f: FormData) => {
    if (!open || !q.data) return;
    const text = (k: string) => String(f.get(k) ?? '').trim();
    if (open.kind === 'register') {
      return act.mutate({ path: `/applications/${id}/register`, body: {
        admittedOn: text('admittedOn'),
        consent: { method: text('method'), noticeVersion: text('noticeVersion') },
        linkGuardians: q.data.guardianMatches.filter((m) => f.get(`link-${m.index}`) === m.guardianId).map((m) => ({ index: m.index, guardianId: m.guardianId })),
      } });
    }
    act.mutate({ path: `/applications/${id}/transitions`, body: {
      to: open.to,
      reason: text('reason') || undefined,
      offerExpiresOn: text('offerExpiresOn') || undefined,
      seatOverride: f.has('seatOverride'),
    } });
  };

  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  const a = q.data;
  const allowed = NEXT[a.status].filter((to) => can(DECISIONS.has(to) ? 'applications.approve' : 'applications.manage'));
  const simple = (to: To) => to === 'SUBMITTED' || to === 'UNDER_REVIEW' || to === 'TEST_SCHEDULED' || to === 'ACCEPTED';
  return (
    <>
      <PageTitle
        help={`${a.applicationNo}, ${a.className}, ${t(a.status)}`}
        action={<Link href="/app/admissions" className="text-sm text-board underline">{t('back')}</Link>}
      >
        {a.applicantName}
      </PageTitle>
      <div className="flex max-w-3xl flex-col gap-6">
        {(allowed.length > 0 || a.status === 'ACCEPTED' || a.studentId) && (
          <Panel>
            <div className="flex flex-wrap gap-2">
              {a.status === 'ACCEPTED' && can('applications.register') && <Button onClick={() => show({ kind: 'register' })}>{t('register')}</Button>}
              {allowed.map((to) => (
                <Button key={to} variant="secondary" disabled={act.isPending} onClick={() => (simple(to) ? act.mutate({ path: `/applications/${id}/transitions`, body: { to } }) : show({ kind: 'move', to }))}>
                  {t(`to_${to}`)}
                </Button>
              ))}
              {(a.status === 'OFFERED' || a.status === 'ACCEPTED') && <a href={`/api/v1/applications/${id}/offer-letter.pdf`} download className="self-center text-sm text-board underline">{t('offerLetter')}</a>}
              {a.studentId && <Link href={`/app/students/${a.studentId}`} className="text-sm text-board underline">{t('viewStudent')}</Link>}
            </div>
            {!open && <div className="mt-3"><FormError error={act.error} /></div>}
          </Panel>
        )}
        <Panel>
          <h2 className="mb-3 text-lg font-semibold">{t('guardians')}</h2>
          <ul className="flex flex-col gap-2 text-sm">
            {a.guardians.map((g, i) => (
              <li key={i}>{[g.firstName, g.lastName].filter(Boolean).join(' ')}, {g.phone}{g.email ? `, ${g.email}` : ''}</li>
            ))}
          </ul>
        </Panel>
        <Panel>
          <h2 className="mb-3 text-lg font-semibold">{t('documents')}</h2>
          {a.documents.length === 0 ? (
            <p className="text-sm text-ink-soft">{t('noDocuments')}</p>
          ) : (
            <ul className="divide-y divide-line">
              {a.documents.map((d) => (
                <li key={d.documentTypeId} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
                  <span>{d.name}{d.required ? ` (${t('required')})` : ''} <span className="ml-2 text-ink-soft">{t(d.verification === 'REJECTED' ? 'docREJECTED' : d.verification)}</span></span>
                  {can('applications.manage') && a.status !== 'REGISTERED' && d.verification !== 'VERIFIED' && (
                    <Button variant="secondary" onClick={() => act.mutate({ path: `/applications/${id}/documents/${d.documentTypeId}`, method: 'PUT', body: { verification: 'VERIFIED' } })}>{t('verify', { name: d.name })}</Button>
                  )}
                  <DocumentScan applicationId={id} doc={d} canManage={can('applications.manage') && a.status !== 'REGISTERED'} />
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Assessments application={a} canManage={can('applications.manage')} />
      </div>
      <Dialog title={open === null ? '' : open.kind === 'register' ? t('registerTitle', { name: a.applicantName }) : t(`to_${open.to}`)} open={open !== null} onClose={() => setOpen(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); submit(new FormData(e.currentTarget)); }}>
          {open?.kind === 'register' && (
            <>
              <Field label={t('admittedOn')} name="admittedOn" type="date" required />
              <Select label={t('consentMethod')} name="method">
                {(['PAPER_FORM', 'ONLINE_OTP'] as const).map((x) => <option key={x} value={x}>{t(x)}</option>)}
              </Select>
              <Field label={t('noticeVersion')} name="noticeVersion" required />
              {a.guardianMatches.map((match) => (
                <label key={match.guardianId} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name={`link-${match.index}`} value={match.guardianId} className="size-5 accent-board" />
                  {t('sameAs', { name: match.name })}
                </label>
              ))}
            </>
          )}
          {open?.kind === 'move' && (
            <>
              {open.to === 'OFFERED' && <Field label={t('offerUntil')} name="offerExpiresOn" type="date" required />}
              <Field label={t('reason')} name="reason" required={open.to === 'REJECTED'} />
              {open.to === 'OFFERED' && can('applications.seats.override') && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="seatOverride" className="size-5 accent-board" />
                  {t('seatOverride')}
                </label>
              )}
            </>
          )}
          <FormError error={act.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(null)}>{c('cancel')}</Button>
            <Button type="submit" disabled={act.isPending}>{open?.kind === 'register' ? t('register') : open?.kind === 'move' ? t(`to_${open.to}`) : c('save')}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
