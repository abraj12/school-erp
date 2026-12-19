'use client';
import type { AcademicYearView, DefaulterRow, FeeHeadView, InvoiceListItem, InvoiceRunView, Page, StudentListItem } from '@erp/contracts';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Ageing } from '@/components/finance-extra';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/me';
import { rupees, toPaise, todayInIndia } from '@/lib/money';

export default function InvoicesPage() {
  const t = useTranslations('invoices');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const me = useMe();
  const manage = me.data?.permissions.includes('invoices.manage') ?? false;
  const [generating, setGenerating] = useState(false);
  const [run, setRun] = useState<InvoiceRunView | null>(null);
  const [cancelling, setCancelling] = useState<InvoiceListItem | null>(null);
  const [oneOffKey, setOneOffKey] = useState<string | null>(null);

  const invoices = useInfiniteQuery({
    queryKey: ['invoices'],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => api<Page<InvoiceListItem>>(`/invoices${pageParam ? `?cursor=${pageParam}` : ''}`),
    getNextPageParam: (last) => last.nextCursor,
  });
  const defaulters = useQuery({ queryKey: ['defaulters'], queryFn: () => api<Page<DefaulterRow>>('/reports/defaulters') });
  const years = useQuery({ queryKey: ['academic-years'], enabled: generating || oneOffKey !== null, queryFn: () => api<Page<AcademicYearView>>('/academic-years') });
  const students = useQuery({ queryKey: ['students-for-invoice'], enabled: oneOffKey !== null, queryFn: () => api<Page<StudentListItem>>('/students?limit=100') });
  const heads = useQuery({ queryKey: ['fee-heads'], enabled: oneOffKey !== null, queryFn: () => api<Page<FeeHeadView>>('/fee-heads') });
  const oneOff = useMutation({
    mutationFn: (f: FormData) =>
      api('/invoices', {
        method: 'POST',
        idempotencyKey: oneOffKey!,
        body: {
          studentId: f.get('studentId'), academicYearId: f.get('academicYearId'), dueDate: f.get('dueDate'),
          lines: [{ feeHeadId: f.get('feeHeadId'), amount: toPaise(f.get('amount')), description: f.get('description') }],
        },
      }),
    onSuccess: async () => {
      setOneOffKey(null);
      await qc.invalidateQueries();
    },
  });
  const preview = useMutation({
    mutationFn: (f: FormData) => api<InvoiceRunView>('/invoice-runs', { method: 'POST', body: { academicYearId: f.get('academicYearId'), period: f.get('period') } }),
    onSuccess: setRun,
  });
  // Approving hands the run to the worker. The dialog stays open and follows it until it is done.
  const issue = useMutation({
    mutationFn: (id: string) => api<InvoiceRunView>(`/invoice-runs/${id}/approve`, { method: 'POST' }),
    onSuccess: setRun,
  });
  const retry = useMutation({
    mutationFn: (id: string) => api<InvoiceRunView>(`/invoice-runs/${id}/retry`, { method: 'POST' }),
    onSuccess: setRun,
  });
  const working = run !== null && (run.status === 'APPROVED' || run.status === 'RUNNING');
  const progress = useQuery({
    queryKey: ['invoice-run', run?.id],
    enabled: working,
    refetchInterval: 1500,
    queryFn: () => api<InvoiceRunView>(`/invoice-runs/${run!.id}`),
  });
  const live = progress.data && progress.data.id === run?.id ? progress.data : run;
  useEffect(() => {
    if (live?.status === 'DONE') {
      setGenerating(false);
      setRun(null);
      void qc.invalidateQueries();
    }
  }, [live?.status, qc]);
  const cancel = useMutation({
    mutationFn: (v: { id: string; reason: string; release: boolean }) => api(`/invoices/${v.id}/cancel`, { method: 'POST', body: { reason: v.reason, releasePayments: v.release } }),
    onSuccess: () => setCancelling(null),
  });

  if (invoices.error) return <LoadError error={invoices.error} retry={() => void invoices.refetch()} />;
  if (!invoices.data) return <Loading />;
  const rows = invoices.data.pages.flatMap((p) => p.items);
  const close = () => {
    setGenerating(false);
    setRun(null);
  };
  return (
    <>
      <PageTitle action={manage && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => { preview.reset(); issue.reset(); setRun(null); setGenerating(true); }}>{t('generate')}</Button>
          <Button variant="secondary" onClick={() => { oneOff.reset(); setOneOffKey(crypto.randomUUID()); }}>{t('oneOff')}</Button>
        </div>
      )}>{t('title')}</PageTitle>
      <p role="status" className="mb-3 text-sm text-board">{cancel.isSuccess ? t('sent') : ''}</p>
      <div className="flex flex-col gap-6">
        <TablePanel
          title={t('title')}
          head={[t('number'), t('student'), t('due'), t('total'), t('paid'), t('status'), t('actions')]}
          empty={t('none')}
          rows={rows.map((i) => ({ key: i.id, cells: [i.invoiceNo, i.student, i.dueDate, rupees(i.total), rupees(i.paid), t(i.status),
            manage && i.status !== 'CANCELLED' && <Button variant="secondary" onClick={() => { cancel.reset(); setCancelling(i); }}>{t('cancel')}</Button>,
          ] }))}
        />
        {invoices.hasNextPage && <div><Button variant="secondary" onClick={() => void invoices.fetchNextPage()}>{c('loadMore')}</Button></div>}
        <Ageing />
        {defaulters.data && (
          <TablePanel
            title={t('defaulters')}
            action={defaulters.data.items.length > 0 && (
              <a href="/api/v1/reports/defaulters.csv" download className="text-sm text-board underline">{t('export')}</a>
            )}
            head={[t('student'), t('owes'), t('since'), t('days')]}
            empty={t('noDefaulters')}
            rows={defaulters.data.items.map((d) => ({ key: d.studentId, cells: [d.student, rupees(d.outstanding), d.oldestDue, d.daysOverdue] }))}
          />
        )}
      </div>

      <Dialog title={t('generate')} open={generating} onClose={close}>
        {run ? (
          <div className="flex flex-col gap-4">
            <p className="text-sm">{t('previewResult', { count: run.invoices, total: rupees(run.total) })}</p>
            {run.unbilled.length > 0 && (
              <div role="alert" className="rounded-control border border-[#8495a6] p-3 text-sm">
                <p className="font-semibold">{t('unbilledTitle')}</p>
                <ul className="mt-2 max-h-48 list-disc space-y-1 overflow-y-auto pl-5">
                  {run.unbilled.map((u, n) => <li key={n}>{t(`unbilled${u.service}`, { student: u.student })}</li>)}
                </ul>
                <p className="mt-2">{t('unbilledHelp')}</p>
              </div>
            )}
            <FormError error={issue.error ?? retry.error} />
            {live && (live.status === 'APPROVED' || live.status === 'RUNNING') && (
              <p role="status" className="text-sm">{t('running', { done: live.status === 'RUNNING' ? live.invoices : 0, total: live.expected ?? live.invoices })}</p>
            )}
            {live?.status === 'FAILED' && <p role="alert" className="text-sm">{t('runFailed', { done: live.invoices })}</p>}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={close}>{live?.status === 'APPROVED' || live?.status === 'RUNNING' ? t('closeWhileRunning') : c('cancel')}</Button>
              {run.status === 'PREVIEW' && run.invoices > 0 && <Button disabled={issue.isPending} onClick={() => issue.mutate(run.id)}>{t('issue')}</Button>}
              {live?.status === 'FAILED' && <Button disabled={retry.isPending} onClick={() => retry.mutate(run.id)}>{t('tryAgain')}</Button>}
            </div>
          </div>
        ) : !years.data ? (
          years.error ? <FormError error={years.error} /> : <Loading />
        ) : (
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); preview.mutate(new FormData(e.currentTarget)); }}>
            <Select label={t('year')} name="academicYearId">
              {years.data.items.filter((y) => y.status !== 'CLOSED').map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
            </Select>
            <Field label={t('month')} name="period" type="month" defaultValue={todayInIndia().slice(0, 7)} required />
            <FormError error={preview.error} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={close}>{c('cancel')}</Button>
              <Button type="submit" disabled={preview.isPending}>{t('preview')}</Button>
            </div>
          </form>
        )}
      </Dialog>
      <Dialog title={t('oneOff')} open={oneOffKey !== null} onClose={() => setOneOffKey(null)}>
        {!years.data || !students.data || !heads.data ? (
          years.error || students.error || heads.error ? <FormError error={years.error ?? students.error ?? heads.error} /> : <Loading />
        ) : (
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); oneOff.mutate(new FormData(e.currentTarget)); }}>
            <Select label={t('oneOffStudent')} name="studentId">
              {students.data.items.map((s) => <option key={s.id} value={s.id}>{[s.firstName, s.lastName].filter(Boolean).join(' ')} ({s.admissionNo})</option>)}
            </Select>
            <Select label={t('year')} name="academicYearId">
              {years.data.items.filter((y) => y.status !== 'CLOSED').map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
            </Select>
            <Select label={t('oneOffHead')} name="feeHeadId">
              {heads.data.items.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
            </Select>
            <Field label={t('oneOffAmount')} name="amount" inputMode="decimal" required />
            <Field label={t('oneOffWhat')} name="description" required />
            <Field label={t('oneOffDue')} name="dueDate" type="date" defaultValue={todayInIndia()} required />
            <FormError error={oneOff.error} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setOneOffKey(null)}>{c('cancel')}</Button>
              <Button type="submit" disabled={oneOff.isPending}>{t('issue')}</Button>
            </div>
          </form>
        )}
      </Dialog>
      <Dialog title={cancelling ? t('cancelTitle', { number: cancelling.invoiceNo }) : ''} open={cancelling !== null} onClose={() => setCancelling(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (cancelling) { const f = new FormData(e.currentTarget); cancel.mutate({ id: cancelling.id, reason: String(f.get('reason')), release: f.has('release') }); } }}>
          <Field label={t('reason')} name="reason" required minLength={3} />
          {cancelling && cancelling.paid > 0 && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="release" defaultChecked className="size-5 accent-board" />
              {t('release')}
            </label>
          )}
          <FormError error={cancel.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setCancelling(null)}>{c('cancel')}</Button>
            <Button type="submit" disabled={cancel.isPending}>{t('sendRequest')}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
