'use client';
import type { CashClosingView, Page, PaymentListItem, RefundView, StudentListItem } from '@erp/contracts';
import { counterMethods } from '@erp/contracts';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/me';
import { rupees, toPaise, todayInIndia } from '@/lib/money';

type Open =
  | { kind: 'record'; key: string }
  | { kind: 'bounce' | 'reverse' | 'refund'; payment: PaymentListItem }
  | { kind: 'refundPaid'; refund: RefundView }
  | { kind: 'closing' };

export default function PaymentsPage() {
  const t = useTranslations('payments');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const me = useMe();
  const can = (p: string) => me.data?.permissions.includes(p) ?? false;
  const [open, setOpen] = useState<Open | null>(null);
  const [method, setMethod] = useState<string>('CASH');
  const payments = useInfiniteQuery({
    queryKey: ['payments'],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => api<Page<PaymentListItem>>(`/payments${pageParam ? `?cursor=${pageParam}` : ''}`),
    getNextPageParam: (last) => last.nextCursor,
  });
  const refunds = useQuery({ queryKey: ['refunds'], queryFn: () => api<Page<RefundView>>('/refunds') });
  const closings = useQuery({ queryKey: ['cash-closings'], queryFn: () => api<Page<CashClosingView>>('/cash-closings') });
  const students = useQuery({ queryKey: ['students-for-payment'], enabled: open?.kind === 'record', queryFn: () => api<Page<StudentListItem>>('/students?limit=100') });
  const act = useMutation({
    mutationFn: (v: { path: string; body?: unknown; key?: string }) =>
      api(v.path, { method: 'POST', ...(v.body !== undefined ? { body: v.body } : {}), ...(v.key ? { idempotencyKey: v.key } : {}) }),
    onSuccess: async () => {
      setOpen(null);
      await qc.invalidateQueries();
    },
  });
  const show = (next: Open) => {
    act.reset();
    setMethod('CASH');
    setOpen(next);
  };
  const submit = (f: FormData) => {
    if (!open) return;
    const text = (k: string) => String(f.get(k) ?? '').trim();
    switch (open.kind) {
      // The key belongs to this opening of the dialog, so pressing Save twice records one payment.
      case 'record':
        return act.mutate({ path: '/payments/counter', key: open.key, body: { studentId: text('studentId'), method: text('method'), amount: toPaise(f.get('amount')), instrumentRef: text('reference') || undefined, receivedOn: text('date') } });
      case 'bounce':
        return act.mutate({ path: `/payments/${open.payment.id}/bounce`, body: { reason: text('reason') } });
      case 'reverse':
        return act.mutate({ path: `/payments/${open.payment.id}/reverse`, body: { reason: text('reason') } });
      case 'refund':
        return act.mutate({ path: '/refunds', body: { paymentId: open.payment.id, amount: toPaise(f.get('amount')), reason: text('reason') } });
      case 'refundPaid':
        return act.mutate({ path: `/refunds/${open.refund.id}/complete`, body: { reference: text('reference'), paidFrom: text('paidFrom') } });
      case 'closing':
        return act.mutate({ path: '/cash-closings', body: { date: text('date'), counted: toPaise(f.get('counted')) } });
    }
  };

  const error = payments.error ?? refunds.error ?? closings.error;
  if (error) return <LoadError error={error} retry={() => void qc.invalidateQueries()} />;
  if (!payments.data || !refunds.data || !closings.data) return <Loading />;
  const rows = payments.data.pages.flatMap((p) => p.items);
  const collect = can('payments.collect');
  const title =
    open === null ? ''
    : open.kind === 'record' ? t('record')
    : open.kind === 'closing' ? t('closeDay')
    : open.kind === 'refundPaid' ? t('recordRefundTitle')
    : t(`${open.kind}Title`, { receipt: open.payment.receiptNo ?? '' });
  return (
    <>
      <PageTitle action={collect && <Button onClick={() => show({ kind: 'record', key: crypto.randomUUID() })}>{t('record')}</Button>}>{t('title')}</PageTitle>
      <div className="flex flex-col gap-6">
        {!open && <FormError error={act.error} />}
        <TablePanel
          title={t('title')}
          head={[t('receipt'), t('student'), t('methodShort'), t('amount'), t('status'), t('actions')]}
          empty={t('none')}
          rows={rows.map((p) => ({ key: p.id, cells: [
            p.receiptNo ? <Link key="r" href={`/app/payments/${p.id}`} className="text-board underline">{p.receiptNo}</Link> : '',
            p.student, t(p.method), rupees(p.amount), p.issue ? `${t(p.status)} (${p.issue})` : t(p.status),
            <span key="a" className="flex flex-wrap gap-2">
              {collect && p.status === 'PENDING' && (p.method === 'CHEQUE' || p.method === 'DD') && (
                <Button variant="secondary" onClick={() => act.mutate({ path: `/payments/${p.id}/clear`, body: { clearedOn: todayInIndia() } })}>{t('clear')}</Button>
              )}
              {collect && (p.status === 'PENDING' || p.status === 'CAPTURED') && (p.method === 'CHEQUE' || p.method === 'DD') && (
                <Button variant="secondary" onClick={() => show({ kind: 'bounce', payment: p })}>{t('bounce')}</Button>
              )}
              {collect && p.status === 'CAPTURED' && <Button variant="secondary" onClick={() => show({ kind: 'reverse', payment: p })}>{t('reverse')}</Button>}
              {can('refunds.manage') && p.status === 'CAPTURED' && <Button variant="secondary" onClick={() => show({ kind: 'refund', payment: p })}>{t('refund')}</Button>}
            </span>,
          ] }))}
        />
        {payments.hasNextPage && <div><Button variant="secondary" onClick={() => void payments.fetchNextPage()}>{c('loadMore')}</Button></div>}
        <TablePanel
          title={t('refunds')}
          head={[t('receipt'), t('student'), t('amount'), t('status'), t('actions')]}
          empty={t('noRefunds')}
          rows={refunds.data.items.map((r) => ({ key: r.id, cells: [r.receiptNo, r.student, rupees(r.amount), t(r.status),
            can('refunds.manage') && r.status === 'APPROVED' && <Button variant="secondary" onClick={() => show({ kind: 'refundPaid', refund: r })}>{t('recordRefund')}</Button>,
          ] }))}
        />
        <TablePanel
          title={t('closings')}
          action={collect && <Button variant="secondary" onClick={() => show({ kind: 'closing' })}>{t('closeDay')}</Button>}
          head={[t('day'), t('cashier'), t('expected'), t('countedCol'), t('status'), t('actions')]}
          empty={t('noClosings')}
          rows={closings.data.items.map((x) => ({ key: x.id, cells: [x.date, x.cashier, rupees(x.expected), rupees(x.counted), t(x.status),
            can('cash_closings.verify') && x.status === 'SUBMITTED' && <Button variant="secondary" onClick={() => act.mutate({ path: `/cash-closings/${x.id}/verify` })}>{t('verify')}</Button>,
          ] }))}
        />
      </div>
      <Dialog title={title} open={open !== null} onClose={() => setOpen(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); submit(new FormData(e.currentTarget)); }}>
          {open?.kind === 'record' && (
            <>
              <Select label={t('student')} name="studentId">
                {students.data?.items.map((s) => <option key={s.id} value={s.id}>{[s.firstName, s.lastName].filter(Boolean).join(' ')} ({s.admissionNo})</option>)}
              </Select>
              <Select label={t('method')} name="method" value={method} onChange={(e) => setMethod(e.target.value)}>
                {counterMethods.map((k) => <option key={k} value={k}>{t(k)}</option>)}
              </Select>
              <Field label={t('amount')} name="amount" inputMode="decimal" required />
              {method !== 'CASH' && <Field label={t('reference')} name="reference" required />}
              <Field label={t('date')} name="date" type="date" defaultValue={todayInIndia()} max={todayInIndia()} required />
            </>
          )}
          {(open?.kind === 'bounce' || open?.kind === 'reverse') && <Field label={t('reason')} name="reason" required minLength={3} />}
          {open?.kind === 'refund' && (
            <>
              <Field label={t('amount')} name="amount" inputMode="decimal" required />
              <Field label={t('reason')} name="reason" required minLength={3} />
            </>
          )}
          {open?.kind === 'refundPaid' && (
            <>
              <Select label={t('paidFrom')} name="paidFrom">{(['BANK', 'CASH', 'GATEWAY_CLEARING'] as const).map((k) => <option key={k} value={k}>{t(`from${k}`)}</option>)}</Select>
              <Field label={t('refundRef')} name="reference" required />
            </>
          )}
          {open?.kind === 'closing' && (
            <>
              <Field label={t('day')} name="date" type="date" defaultValue={todayInIndia()} max={todayInIndia()} required />
              <Field label={t('counted')} name="counted" inputMode="decimal" required />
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
