'use client';
import type { Page, PromotionRunListItem, PromotionRunView, SectionView } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { list, useCan, useSend, useYear } from '@/lib/learning';

type Item = PromotionRunView['items'][number];
type Open = { kind: 'run' } | { kind: 'item'; item: Item } | { kind: 'rollover' };
const outcomes = ['PROMOTE', 'DETAIN', 'GRADUATE', 'LEAVE', 'HOLD'] as const;

export default function PromotionPage() {
  const t = useTranslations('promotion');
  const c = useTranslations('common');
  const can = useCan();
  const manage = can('promotion.manage');
  const { years, items: allYears } = useYear();
  const [runId, setRunId] = useState('');
  const [open, setOpen] = useState<Open | null>(null);
  const act = useSend(() => setOpen(null));
  const runs = useQuery({ queryKey: ['promotion-runs'], enabled: manage, queryFn: list<PromotionRunListItem>('/promotion-runs') });
  const run = useQuery({ queryKey: ['promotion-run', runId], enabled: runId !== '', queryFn: () => api<PromotionRunView>(`/promotion-runs/${runId}`) });
  const targets = useQuery({ queryKey: ['sections', run.data?.toYearId], enabled: run.data !== undefined, queryFn: () => api<Page<SectionView>>(`/sections?academicYearId=${run.data!.toYearId}`) });
  const error = years.error ?? runs.error ?? run.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (!years.data || (manage && !runs.data)) return <Loading />;
  const show = (next: Open) => { act.reset(); setOpen(next); };
  const openYears = allYears.filter((y) => y.status !== 'CLOSED');
  const submit = (f: FormData) => {
    const text = (k: string) => String(f.get(k) ?? '');
    switch (open?.kind) {
      case 'run':
        return act.mutate({ path: '/promotion-runs', body: { fromYearId: text('from'), toYearId: text('to') } });
      case 'item':
        return act.mutate({ path: `/promotion-runs/${runId}/items/${open.item.id}`, method: 'PUT', body: { outcome: text('outcome'), ...(text('section') ? { targetSectionId: text('section') } : {}), ...(text('note') ? { note: text('note') } : {}) } });
      case 'rollover':
        return act.mutate({ path: '/academic-years/rollover', body: { fromYearId: text('from'), toYearId: text('to'), ...(text('reason') ? { overrideReason: text('reason') } : {}) } });
    }
  };
  const status = run.data?.status;
  return (
    <>
      <PageTitle help={t('help')}>{t('title')}</PageTitle>
      <div className="flex flex-col gap-6">
        {!open && <FormError error={act.error} />}
        {manage && runs.data && (
          <TablePanel
            title={t('lists')}
            action={<Button onClick={() => show({ kind: 'run' })}>{t('newList')}</Button>}
            head={[t('from'), t('to'), t('status'), t('actions')]}
            empty={t('noLists')}
            rows={runs.data.items.map((r) => ({ key: r.id, cells: [r.from, r.to, t(r.status),
              <Button key="o" variant="secondary" onClick={() => { act.reset(); setRunId(r.id); }}>{t('openList')}</Button>,
            ] }))}
          />
        )}
        {run.data && (
          <TablePanel
            title={t('students', { from: run.data.from, to: run.data.to })}
            action={
              <span className="flex gap-2">
                {status === 'DRAFT' && <Button disabled={act.isPending} onClick={() => act.mutate({ path: `/promotion-runs/${runId}/submit` })}>{t('sendForApproval')}</Button>}
                {(status === 'APPROVED' || status === 'FAILED') && <Button disabled={act.isPending} onClick={() => act.mutate({ path: `/promotion-runs/${runId}/execute` })}>{status === 'FAILED' ? t('retry') : t('execute')}</Button>}
              </span>
            }
            head={[t('student'), t('now'), t('decision'), t('nextYear'), t('note'), t('actions')]}
            empty={t('noStudents')}
            rows={run.data.items.map((i) => ({ key: i.id, cells: [i.student, i.current, t(i.outcome), i.target ?? '',
              i.error ? <span key="e" className="text-alarm">{i.error}</span> : (i.done ? t('done') : (i.note ?? '')),
              status === 'DRAFT' && <Button variant="secondary" onClick={() => show({ kind: 'item', item: i })}>{t('change')}</Button>,
            ] }))}
          />
        )}
        {can('academic_years.rollover') && (
          <TablePanel
            title={t('changeover')}
            action={<Button onClick={() => show({ kind: 'rollover' })}>{t('startNewYear')}</Button>}
            head={[t('year'), t('status')]}
            empty={t('noYears')}
            rows={allYears.map((y) => ({ key: y.id, cells: [y.name, t(`year${y.status}`)] }))}
          />
        )}
      </div>
      <Dialog title={open?.kind === 'item' ? open.item.student : open?.kind === 'rollover' ? t('startNewYear') : t('newList')} open={open !== null} onClose={() => setOpen(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); submit(new FormData(e.currentTarget)); }}>
          {(open?.kind === 'run' || open?.kind === 'rollover') && (
            <>
              <Select label={t('from')} name="from">
                {openYears.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
              </Select>
              <Select label={t('to')} name="to">
                {[...openYears].reverse().map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
              </Select>
            </>
          )}
          {open?.kind === 'rollover' && (
            <>
              <p className="text-sm text-ink-soft">{t('rolloverWarning')}</p>
              <Field label={t('overrideReason')} name="reason" />
            </>
          )}
          {open?.kind === 'item' && (
            <>
              <Select label={t('decision')} name="outcome" defaultValue={open.item.outcome}>
                {outcomes.map((o) => <option key={o} value={o}>{t(o)}</option>)}
              </Select>
              <Select label={t('nextYear')} name="section" defaultValue={open.item.targetSectionId ?? ''}>
                <option value="">{t('noSection')}</option>
                {(targets.data?.items ?? []).map((s) => <option key={s.id} value={s.id}>{s.class.name} {s.name}</option>)}
              </Select>
              <Field label={t('note')} name="note" defaultValue={open.item.note ?? ''} />
            </>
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
