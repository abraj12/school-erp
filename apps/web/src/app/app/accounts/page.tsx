'use client';
import type { BalanceSheet, IncomeExpenditure, JournalEntryView, LedgerAccountView, MonthEndCheck, Page, TrialBalance } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { AccountDetail } from '@/components/finance-extra';
import { TablePanel } from '@/components/table';
import { useMe } from '@/lib/me';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { rupees, toPaise, todayInIndia } from '@/lib/money';

function startOfFinancialYear() {
  const [y, m] = todayInIndia().split('-').map(Number);
  return `${m! >= 4 ? y : y! - 1}-04-01`;
}

function StatementGroup({ title, lines, total }: { title: string; lines: { name: string; amount: number }[]; total: number }) {
  const t = useTranslations('accounts');
  return (
    <div>
      <h4 className="mb-1 text-sm font-semibold">{title}</h4>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
        {lines.map((l) => (
          <div key={l.name} className="contents"><dt>{l.name}</dt><dd className="text-right">{rupees(l.amount)}</dd></div>
        ))}
        <dt className="border-t border-line pt-1 font-semibold">{t('total')}</dt><dd className="border-t border-line pt-1 text-right font-semibold">{rupees(total)}</dd>
      </dl>
    </div>
  );
}

function Statements() {
  const t = useTranslations('accounts');
  const [range, setRange] = useState({ from: startOfFinancialYear(), to: todayInIndia() });
  const ie = useQuery({ queryKey: ['income-expenditure', range], staleTime: 0, queryFn: () => api<IncomeExpenditure>(`/reports/income-expenditure?from=${range.from}&to=${range.to}`) });
  const bs = useQuery({ queryKey: ['balance-sheet', range.to], staleTime: 0, queryFn: () => api<BalanceSheet>(`/reports/balance-sheet?asOf=${range.to}`) });
  return (
    <Panel>
      <h2 className="mb-3 text-lg font-semibold">{t('statements')}</h2>
      <form className="mb-4 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); setRange({ from: String(f.get('from')), to: String(f.get('to')) }); }}>
        <Field label={t('from_')} name="from" type="date" defaultValue={range.from} required />
        <Field label={t('to')} name="to" type="date" defaultValue={range.to} required />
        <Button type="submit" variant="secondary">{t('show')}</Button>
      </form>
      <FormError error={ie.error ?? bs.error} />
      <div className="grid gap-8 md:grid-cols-2">
        {ie.data && (
          <section className="flex flex-col gap-4">
            <h3 className="font-semibold">{t('ie')}</h3>
            <StatementGroup title={t('income')} lines={ie.data.income} total={ie.data.totalIncome} />
            <StatementGroup title={t('expenditure')} lines={ie.data.expenditure} total={ie.data.totalExpenditure} />
            <p className="flex justify-between text-sm font-semibold"><span>{t('surplus')}</span><span data-testid="surplus">{rupees(ie.data.surplus)}</span></p>
          </section>
        )}
        {bs.data && (
          <section className="flex flex-col gap-4">
            <h3 className="font-semibold">{t('bs')}</h3>
            <StatementGroup title={t('assets')} lines={bs.data.assets} total={bs.data.totalAssets} />
            <StatementGroup title={t('liabilities')} lines={bs.data.liabilities} total={bs.data.totalLiabilities} />
            <StatementGroup title={t('equity')} lines={bs.data.equity} total={bs.data.totalEquity} />
          </section>
        )}
      </div>
    </Panel>
  );
}

type Open = { kind: 'lock' } | { kind: 'voucher'; key: string };

export default function AccountsPage() {
  const t = useTranslations('accounts');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const me = useMe();
  const manage = me.data?.permissions.includes('ledger.manage') ?? false;
  const [open, setOpen] = useState<Open | null>(null);
  const [notice, setNotice] = useState('');
  const trial = useQuery({ queryKey: ['trial-balance'], staleTime: 0, queryFn: () => api<TrialBalance>('/reports/trial-balance') });
  const journal = useQuery({ queryKey: ['journal'], staleTime: 0, queryFn: () => api<Page<JournalEntryView>>('/journal-entries') });
  const checks = useQuery({ queryKey: ['month-end'], staleTime: 0, queryFn: () => api<Page<MonthEndCheck>>('/reports/month-end-checks') });
  const accounts = useQuery({ queryKey: ['ledger-accounts'], enabled: open?.kind === 'voucher', queryFn: () => api<Page<LedgerAccountView>>('/ledger-accounts') });
  const act = useMutation({
    mutationFn: (f: FormData) => {
      if (open!.kind === 'lock') return api('/period-locks', { method: 'POST', body: { throughDate: f.get('through'), reason: f.get('reason') } });
      const amount = toPaise(f.get('amount'));
      return api('/journal-vouchers', {
        method: 'POST',
        idempotencyKey: (open as { key: string }).key,
        body: { date: f.get('date'), memo: f.get('memo'), lines: [{ accountId: f.get('debit'), debit: amount }, { accountId: f.get('credit'), credit: amount }] },
      });
    },
    onSuccess: async () => {
      setNotice(t(open!.kind === 'lock' ? 'locked' : 'voucherSent'));
      setOpen(null);
      await qc.invalidateQueries();
    },
  });
  const show = (next: Open) => {
    act.reset();
    setNotice('');
    setOpen(next);
  };
  const error = trial.error ?? journal.error ?? checks.error;
  if (error) return <LoadError error={error} retry={() => void qc.invalidateQueries()} />;
  if (!trial.data || !journal.data || !checks.data) return <Loading />;
  const tb = trial.data;
  return (
    <>
      <PageTitle
        help={tb.rows.length === 0 ? undefined : tb.totalDebit === tb.totalCredit ? t('balanced') : <span className="text-alarm">{t('unbalanced')}</span>}
        action={
          <div className="flex flex-wrap items-center gap-3">
            <Link href="/app/accounts/bank" className="text-sm text-board underline">{t('bank')}</Link>
            {manage && <Button variant="secondary" onClick={() => show({ kind: 'voucher', key: crypto.randomUUID() })}>{t('voucher')}</Button>}
            {manage && <Button variant="secondary" onClick={() => show({ kind: 'lock' })}>{t('lock')}</Button>}
          </div>
        }
      >
        {t('title')}
      </PageTitle>
      <p role="status" className="mb-3 text-sm text-board">{notice}</p>
      <div className="flex flex-col gap-6">
        <TablePanel
          title={`${t('trial')}. ${t('asOf', { date: tb.asOf })}`}
          head={[t('account'), t('debit'), t('credit')]}
          empty={t('empty')}
          rows={tb.rows.length === 0 ? [] : [
            ...tb.rows.map((r) => ({ key: r.code, cells: [r.name, r.debit ? rupees(r.debit) : '', r.credit ? rupees(r.credit) : ''] })),
            { key: '__totals', cells: [<strong key="l">{t('totals')}</strong>, <strong key="d">{rupees(tb.totalDebit)}</strong>, <strong key="c">{rupees(tb.totalCredit)}</strong>] },
          ]}
        />
        <TablePanel
          title={t('checks')}
          head={[t('checkCol'), t('booksCol'), t('recordsCol'), t('resultCol')]}
          empty={t('empty')}
          rows={checks.data.items.map((k) => ({ key: k.key, cells: [t(k.key), rupees(k.books), rupees(k.records),
            k.ok ? t('agrees') : <span key="d" className="font-semibold text-alarm">{t('differs')}</span>,
          ] }))}
        />
        <Statements />
        <TablePanel
          title={t('journal')}
          head={[t('entry'), t('date'), t('memo'), t('account'), t('debit'), t('credit')]}
          empty={t('empty')}
          rows={journal.data.items.flatMap((e) => e.lines.map((l, i) => ({
            key: `${e.id}:${i}`,
            cells: [i === 0 ? e.entryNo : '', i === 0 ? e.date : '', i === 0 ? e.memo : '', l.account, l.debit ? rupees(l.debit) : '', l.credit ? rupees(l.credit) : ''],
          })))}
        />
        <AccountDetail canManage={me.data?.permissions.includes('ledger.manage') ?? false} />
      </div>
      <Dialog title={open ? t(open.kind === 'lock' ? 'lock' : 'voucher') : ''} open={open !== null} onClose={() => setOpen(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); act.mutate(new FormData(e.currentTarget)); }}>
          {open?.kind === 'lock' && (
            <>
              <p className="text-sm">{t('lockHelp')}</p>
              <Field label={t('through')} name="through" type="date" max={todayInIndia()} required />
              <Field label={t('reason')} name="reason" required minLength={3} />
            </>
          )}
          {open?.kind === 'voucher' && (
            <>
              <p className="text-sm">{t('voucherHelp')}</p>
              <Field label={t('date')} name="date" type="date" defaultValue={todayInIndia()} required />
              <Select label={t('debitAccount')} name="debit">{accounts.data?.items.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>
              <Select label={t('creditAccount')} name="credit">{accounts.data?.items.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>
              <Field label={t('voucherAmount')} name="amount" inputMode="decimal" required />
              <Field label={t('voucherMemo')} name="memo" required minLength={3} />
            </>
          )}
          <FormError error={act.error ?? accounts.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(null)}>{c('cancel')}</Button>
            <Button type="submit" variant={open?.kind === 'lock' ? 'danger' : 'primary'} disabled={act.isPending}>{open?.kind === 'lock' ? t('lock') : c('save')}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
