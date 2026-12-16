'use client';
import type { CertificateView, StudentListItem } from '@erp/contracts';
import { certificateKinds } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Select } from '@/components/ui';
import { list, useCan, useSend } from '@/lib/learning';

type Open = { kind: 'prepare' } | { kind: 'revoke'; certificate: CertificateView };

export default function CertificatesPage() {
  const t = useTranslations('certificates');
  const c = useTranslations('common');
  const can = useCan();
  const [open, setOpen] = useState<Open | null>(null);
  const act = useSend(() => setOpen(null));
  const q = useQuery({ queryKey: ['certificates'], queryFn: list<CertificateView>('/certificates') });
  const students = useQuery({ queryKey: ['students-for-certificate'], enabled: open?.kind === 'prepare', queryFn: list<StudentListItem>('/students?limit=100') });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  const show = (next: Open) => { act.reset(); setOpen(next); };
  return (
    <>
      <PageTitle help={t('help')}>{t('title')}</PageTitle>
      <div className="flex flex-col gap-6">
        {!open && <FormError error={act.error} />}
        <TablePanel
          title={t('list')}
          action={can('certificates.prepare') && <Button onClick={() => show({ kind: 'prepare' })}>{t('prepare')}</Button>}
          head={[t('number'), t('kind'), t('student'), t('purpose'), t('status'), t('actions')]}
          empty={t('none')}
          rows={q.data.items.map((x) => ({ key: x.id, cells: [x.certificateNo, t(x.kind), x.student, x.purpose, t(x.status),
            <span key="a" className="flex flex-wrap items-center gap-2">
              {can('certificates.prepare') && x.status === 'APPROVED' && <Button variant="secondary" onClick={() => act.mutate({ path: `/certificates/${x.id}/issue` })}>{t('issue')}</Button>}
              {x.status === 'ISSUED' && <a className="underline" href={`/api/v1/certificates/${x.id}/pdf`} download>{t('pdf')}</a>}
              {can('certificates.revoke') && x.status === 'ISSUED' && <Button variant="secondary" onClick={() => show({ kind: 'revoke', certificate: x })}>{t('revoke')}</Button>}
            </span>,
          ] }))}
        />
      </div>
      <Dialog title={open?.kind === 'revoke' ? t('revokeTitle', { number: open.certificate.certificateNo }) : t('prepare')} open={open !== null} onClose={() => setOpen(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => {
          e.preventDefault();
          if (!open) return;
          const f = new FormData(e.currentTarget);
          if (open.kind === 'revoke') act.mutate({ path: `/certificates/${open.certificate.id}/revoke`, body: { reason: f.get('reason') } });
          else act.mutate({ path: '/certificates', body: { kind: f.get('kind'), studentId: f.get('studentId'), purpose: f.get('purpose') } });
        }}>
          {open?.kind === 'prepare' && (
            <>
              <Select label={t('student')} name="studentId">
                {(students.data?.items ?? []).map((s) => <option key={s.id} value={s.id}>{[s.firstName, s.lastName].filter(Boolean).join(' ')} ({s.admissionNo})</option>)}
              </Select>
              <Select label={t('kind')} name="kind">
                {certificateKinds.map((k) => <option key={k} value={k}>{t(k)}</option>)}
              </Select>
              <Field label={t('purpose')} name="purpose" required />
            </>
          )}
          {open?.kind === 'revoke' && <Field label={t('reason')} name="reason" required />}
          <FormError error={act.error ?? students.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(null)}>{c('cancel')}</Button>
            <Button type="submit" disabled={act.isPending}>{c('save')}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
