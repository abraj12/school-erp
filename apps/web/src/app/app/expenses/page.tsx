'use client';
import type { BudgetRow, ExpenseView, Page } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Bills } from '@/components/finance-extra';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/me';
import { rupees, toPaise, todayInIndia } from '@/lib/money';

type Open = { kind: 'claim' } | { kind: 'category' } | { kind: 'budget' } | { kind: 'pay'; expense: ExpenseView };

function financialYear() {
  const [y, m] = todayInIndia().split('-').map(Number);
  const start = m! >= 4 ? y! : y! - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

export default function ExpensesPage() {
  const t = useTranslations('expenses');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const me = useMe();
  const manage = me.data?.permissions.includes('expenses.manage') ?? false;
  const [open, setOpen] = useState<Open | null>(null);
  const [billsOf, setBillsOf] = useState<ExpenseView | null>(null);
  const expenses = useQuery({ queryKey: ['expenses'], queryFn: () => api<Page<ExpenseView>>('/expenses') });
  const categories = useQuery({ queryKey: ['expense-categories'], queryFn: () => api<Page<{ id: string; name: string }>>('/expense-categories') });
  const fy = financialYear();
  const budgets = useQuery({ queryKey: ['budgets', fy], enabled: manage, queryFn: () => api<Page<BudgetRow>>(`/reports/budget-utilisation?financialYear=${fy}`) });
  const act = useMutation({
    mutationFn: (v: { path: string; method?: string; body?: unknown }) => api(v.path, { method: v.method ?? 'POST', ...(v.body !== undefined ? { body: v.body } : {}) }),
    onSuccess: async () => {
      setOpen(null);
      await qc.invalidateQueries();
    },
  });
  const show = (next: Open) => {
    act.reset();
    setOpen(next);
  };
  const submit = (f: FormData) => {
    if (!open) return;
    const text = (k: string) => String(f.get(k) ?? '').trim();
    switch (open.kind) {
      case 'category':
        return act.mutate({ path: '/expense-categories', body: { name: text('name') } });
      case 'claim':
        return act.mutate({ path: '/expenses', body: { categoryId: text('categoryId'), payee: text('payee'), amount: toPaise(f.get('amount')), incurredOn: text('date'), description: text('description') } });
      case 'budget':
        return act.mutate({ path: '/budgets', method: 'PUT', body: { financialYear: fy, categoryId: text('categoryId'), amount: toPaise(f.get('amount')) } });
      case 'pay':
        return act.mutate({ path: `/expenses/${open.expense.id}/pay`, body: { paidFrom: text('paidFrom'), reference: text('reference'), paidOn: text('paidOn') } });
    }
  };
  const error = expenses.error ?? categories.error;
  if (error) return <LoadError error={error} retry={() => void qc.invalidateQueries()} />;
  if (!expenses.data || !categories.data) return <Loading />;
  const title = open === null ? '' : open.kind === 'claim' ? t('add') : open.kind === 'category' ? t('addCategory') : open.kind === 'budget' ? t('setBudget') : t('payTitle', { number: open.expense.expenseNo });
  return (
    <>
      <PageTitle action={categories.data.items.length > 0 && <Button onClick={() => show({ kind: 'claim' })}>{t('add')}</Button>}>{t('title')}</PageTitle>
      <div className="flex flex-col gap-6">
        {!open && <FormError error={act.error} />}
        <TablePanel
          title={t('title')}
          head={[t('number'), t('payee'), t('category'), t('amountCol'), t('status'), t('actions')]}
          empty={t(categories.data.items.length > 0 || manage ? 'none' : 'noCategories')}
          rows={expenses.data.items.map((e) => ({ key: e.id, cells: [e.expenseNo, e.payee, e.category, rupees(e.amount), t(e.status),
            <span key="a" className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => setBillsOf(e)}>{t('bills')}</Button>
              {e.mine && e.status === 'DRAFT' && <Button variant="secondary" onClick={() => act.mutate({ path: `/expenses/${e.id}/submit` })}>{t('send')}</Button>}
              {manage && e.status === 'APPROVED' && <Button variant="secondary" onClick={() => show({ kind: 'pay', expense: e })}>{t('pay')}</Button>}
            </span>,
          ] }))}
        />
        {manage && (
          <TablePanel
            title={t('categories')}
            action={<Button variant="secondary" onClick={() => show({ kind: 'category' })}>{t('addCategory')}</Button>}
            head={[t('categoryName')]}
            empty={t('noCategories')}
            rows={categories.data.items.map((k) => ({ key: k.id, cells: [k.name] }))}
          />
        )}
        {budgets.data && (
          <TablePanel
            title={t('budgets')}
            action={categories.data.items.length > 0 && <Button variant="secondary" onClick={() => show({ kind: 'budget' })}>{t('setBudget')}</Button>}
            head={[t('category'), t('budget'), t('spent')]}
            empty={t('noBudgets', { year: fy })}
            rows={budgets.data.items.map((b) => ({ key: b.category, cells: [b.category, rupees(b.budget), rupees(b.spent)] }))}
          />
        )}
      </div>
      <Bills expense={billsOf} onClose={() => setBillsOf(null)} />
      <Dialog title={title} open={open !== null} onClose={() => setOpen(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); submit(new FormData(e.currentTarget)); }}>
          {open?.kind === 'category' && <Field label={t('categoryName')} name="name" required />}
          {open?.kind === 'claim' && (
            <>
              <Select label={t('category')} name="categoryId">{categories.data.items.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</Select>
              <Field label={t('payee')} name="payee" required />
              <Field label={t('amount')} name="amount" inputMode="decimal" required />
              <Field label={t('date')} name="date" type="date" defaultValue={todayInIndia()} required />
              <Field label={t('what')} name="description" required minLength={3} />
            </>
          )}
          {open?.kind === 'budget' && (
            <>
              <Select label={t('category')} name="categoryId">{categories.data.items.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</Select>
              <Field label={t('budgetAmount', { year: fy })} name="amount" inputMode="decimal" required />
            </>
          )}
          {open?.kind === 'pay' && (
            <>
              <Select label={t('paidFrom')} name="paidFrom">{(['BANK', 'CASH'] as const).map((k) => <option key={k} value={k}>{t(k)}</option>)}</Select>
              <Field label={t('reference')} name="reference" required />
              <Field label={t('paidOn')} name="paidOn" type="date" defaultValue={todayInIndia()} max={todayInIndia()} required />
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
