'use client';
import type { AttendanceSectionView, Page, ReportCardView, SectionView, TeachingPair, TermView } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { list, useCan, useSend, useYear } from '@/lib/learning';

type Open = { kind: 'remarks'; card: ReportCardView } | { kind: 'revoke'; card: ReportCardView };

export default function ReportCardsPage() {
  const t = useTranslations('reportCards');
  const c = useTranslations('common');
  const can = useCan();
  const office = can('report_cards.manage') || can('report_cards.publish');
  const { years, yearId } = useYear();
  const [chosen, setChosen] = useState('');
  const [period, setPeriod] = useState('ANNUAL');
  const [open, setOpen] = useState<Open | null>(null);
  const act = useSend(() => setOpen(null));
  const on = yearId !== '';
  const terms = useQuery({ queryKey: ['terms', yearId], enabled: on, queryFn: list<TermView>(`/academic-years/${yearId}/terms`) });
  const sections = useQuery({
    queryKey: ['report-sections', yearId, office],
    enabled: on,
    queryFn: async () => {
      if (office) {
        const res = await api<Page<SectionView | AttendanceSectionView>>(`/sections?academicYearId=${yearId}`);
        return (res.items as SectionView[]).map((s) => ({ id: s.id, label: `${s.class.name} ${s.name}` }));
      }
      const res = await api<Page<TeachingPair>>('/me/teaching');
      return [...new Map(res.items.map((p) => [p.sectionId, { id: p.sectionId, label: `${p.class} ${p.section}` }])).values()];
    },
  });
  const sectionId = chosen || sections.data?.[0]?.id || '';
  const target: Record<string, string> = period === 'ANNUAL' ? { sectionId, kind: 'ANNUAL' } : { sectionId, kind: 'TERM', termId: period };
  const cards = useQuery({
    queryKey: ['report-cards', sectionId, period],
    enabled: sectionId !== '',
    queryFn: () => api<Page<ReportCardView>>(`/report-cards?${new URLSearchParams(target)}`),
  });
  const error = years.error ?? terms.error ?? sections.error ?? cards.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (!years.data || !sections.data) return <Loading />;
  const items = cards.data?.items ?? [];
  const has = (status: ReportCardView['status']) => items.some((x) => x.status === status);
  const show = (next: Open) => { act.reset(); setOpen(next); };
  return (
    <>
      <PageTitle help={office ? t('help') : t('helpTeacher')}>{t('title')}</PageTitle>
      {sections.data.length === 0 ? (
        <p className="text-sm text-ink-soft">{t('noSections')}</p>
      ) : (
        <div className="flex flex-col gap-6">
          <div className="grid gap-3 md:grid-cols-2">
            <Select label={t('section')} value={sectionId} onChange={(e) => { act.reset(); setChosen(e.target.value); }}>
              {sections.data.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </Select>
            <Select label={t('period')} value={period} onChange={(e) => { act.reset(); setPeriod(e.target.value); }}>
              <option value="ANNUAL">{t('annual')}</option>
              {(terms.data?.items ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </Select>
          </div>
          {!open && <FormError error={act.error} />}
          {!cards.data ? <Loading /> : (
            <TablePanel
              title={t('cards')}
              action={
                <span className="flex flex-wrap gap-2">
                  {can('report_cards.manage') && <Button variant="secondary" disabled={act.isPending} onClick={() => act.mutate({ path: '/report-cards/compute', body: target })}>{t('compute')}</Button>}
                  {can('report_cards.manage') && has('DRAFT') && <Button disabled={act.isPending} onClick={() => act.mutate({ path: '/report-cards/submit', body: target })}>{t('sendForApproval')}</Button>}
                  {can('report_cards.publish') && has('APPROVED') && <Button disabled={act.isPending} onClick={() => act.mutate({ path: '/report-cards/publish', body: target })}>{t('publish')}</Button>}
                </span>
              }
              head={[t('student'), t('percent'), t('grade'), t('result'), t('remarks'), t('status'), t('actions')]}
              empty={t('none')}
              rows={items.map((x) => ({ key: x.id, cells: [x.student,
                x.snapshot.overallPct === null ? '' : `${x.snapshot.overallPct}%`, x.snapshot.grade ?? '', t(x.snapshot.result), x.remarks ?? '',
                x.version > 1 ? t('statusVersion', { status: t(x.status), version: x.version }) : t(x.status),
                <span key="a" className="flex flex-wrap items-center gap-2">
                  {can('report_cards.remarks') && x.status === 'DRAFT' && <Button variant="secondary" onClick={() => show({ kind: 'remarks', card: x })}>{t('writeRemarks')}</Button>}
                  <a className="underline" href={`/api/v1/report-cards/${x.id}/pdf`} download>{t('pdf')}</a>
                  {can('report_cards.publish') && x.status === 'PUBLISHED' && <Button variant="secondary" onClick={() => show({ kind: 'revoke', card: x })}>{t('revoke')}</Button>}
                </span>,
              ] }))}
            />
          )}
        </div>
      )}
      <Dialog title={open?.kind === 'revoke' ? t('revokeTitle', { name: open.card.student }) : open ? t('remarksTitle', { name: open.card.student }) : ''} open={open !== null} onClose={() => setOpen(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => {
          e.preventDefault();
          if (!open) return;
          const text = String(new FormData(e.currentTarget).get('text') ?? '');
          if (open.kind === 'remarks') act.mutate({ path: `/report-cards/${open.card.id}/remarks`, method: 'PUT', body: { remarks: text } });
          else act.mutate({ path: `/report-cards/${open.card.id}/revoke`, body: { reason: text } });
        }}>
          {open?.kind === 'remarks' ? (
            <Field label={t('remarks')} name="text" defaultValue={open.card.remarks ?? ''} maxLength={1000} />
          ) : (
            <Field label={t('reason')} name="text" required />
          )}
          <FormError error={act.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(null)}>{c('cancel')}</Button>
            <Button type="submit" disabled={act.isPending}>{c('save')}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
