'use client';
import type { AgeingReport, AttachedFileView, ExpenseView, FamilyStatement, FeeHeadView, LateFeeRuleView, LedgerAccountEntries, LedgerAccountView, Page } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { upload } from '@/components/documents';
import { opts, useForms } from '@/components/ops';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, Loading, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { rupees, toPaise, todayInIndia } from '@/lib/money';

export function LateFeeRules({ heads, canManage }: { heads: FeeHeadView[]; canManage: boolean }) {
  const t = useTranslations('financeMore');
  const forms = useForms();
  const q = useQuery({ queryKey: ['late-fee-rules'], queryFn: () => api<Page<LateFeeRuleView>>('/late-fee-rules') });
  if (!q.data) return null;
  const amount = (r: LateFeeRuleView) => (r.kind === 'PERCENT' ? `${r.value}%` : r.kind === 'PER_DAY' ? t('perDayAmount', { amount: rupees(r.value) }) : rupees(r.value));
  return (
    <div>
      <TablePanel
        title={t('lateFees')}
        action={canManage && heads.length > 0 && <Button onClick={() => forms.show({
          title: t('addLateFee'), path: '/late-fee-rules',
          fields: [
            { name: 'name', label: t('ruleName') },
            { name: 'head', label: t('ruleHead'), options: opts(heads) },
            { name: 'grace', label: t('graceDays'), type: 'number', value: '7' },
            { name: 'kind', label: t('ruleKind'), options: (['FLAT', 'PERCENT', 'PER_DAY'] as const).map((k) => ({ value: k, label: t(k) })) },
            { name: 'value', label: t('ruleValue'), type: 'number' },
          ],
          body: (v) => ({ name: v.name, feeHeadId: v.head, graceDays: Number(v.grace), kind: v.kind, value: v.kind === 'PERCENT' ? Number(v.value) : toPaise(v.value ?? '') }),
        })}>{t('addLateFee')}</Button>}
        head={[t('ruleName'), t('ruleHead'), t('graceDays'), t('charge'), t('actions')]}
        empty={t('noLateFees')}
        rows={q.data.items.map((r) => ({ key: r.id, cells: [r.name, r.head, r.graceDays, amount(r),
          canManage && <Button variant="secondary" aria-label={t('switchOffNamed', { name: r.name })} onClick={() => forms.act(`/late-fee-rules/${r.id}/archive`)}>{t('switchOff')}</Button>,
        ] }))}
      />
      {forms.ui}
    </div>
  );
}

export function Ageing() {
  const t = useTranslations('financeMore');
  const q = useQuery({ queryKey: ['ageing'], queryFn: () => api<AgeingReport>('/reports/ageing') });
  if (!q.data || q.data.total === 0) return null;
  const a = q.data;
  return (
    <TablePanel
      title={t('ageing')}
      head={[t('notDue'), t('upTo30'), t('upTo60'), t('upTo90'), t('over90'), t('totalOwed')]}
      empty=""
      rows={[{ key: 'ageing', cells: [rupees(a.notDue), rupees(a.upTo30), rupees(a.upTo60), rupees(a.upTo90), rupees(a.over90), rupees(a.total)] }]}
    />
  );
}

export function FamilyPanel({ studentId }: { studentId: string }) {
  const t = useTranslations('financeMore');
  const q = useQuery({ queryKey: ['family-statement', studentId], queryFn: () => api<FamilyStatement>(`/students/${studentId}/family-statement`) });
  if (!q.data) return null;
  return (
    <Panel>
      <h2 className="mb-3 text-lg font-semibold">{t('family')}</h2>
      <ul className="divide-y divide-line text-sm">
        {q.data.children.map((k) => (
          <li key={k.studentId} className="flex flex-wrap items-center justify-between gap-3 py-2">
            <span className={k.studentId === studentId ? 'font-semibold' : ''}>{k.name}</span>
            <span>{t('owes', { amount: rupees(k.outstanding) })}{k.advance > 0 ? `, ${t('inAdvance', { amount: rupees(k.advance) })}` : ''}</span>
          </li>
        ))}
      </ul>
      {q.data.children.length > 1 && <p className="mt-3 text-sm font-semibold">{t('familyTotal', { amount: rupees(q.data.outstanding) })}</p>}
    </Panel>
  );
}

export function Bills({ expense, onClose }: { expense: ExpenseView | null; onClose: () => void }) {
  const t = useTranslations('financeMore');
  const d = useTranslations('documents');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const id = expense?.id;
  const q = useQuery({
    queryKey: ['expense-bills', id],
    enabled: !!id,
    queryFn: () => api<Page<AttachedFileView>>(`/expenses/${id}/files`),
    refetchInterval: (x) => (x.state.data?.items.some((f) => f.scan === 'PENDING') ? 3000 : false),
  });
  const add = useMutation({
    mutationFn: async (file: File) => {
      const fileId = await upload(file, 'CONFIDENTIAL', d('uploadFailed'));
      await api(`/expenses/${id}/files`, { method: 'POST', body: { fileId } });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['expense-bills', id] }),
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
  return (
    <Dialog title={expense ? t('billsFor', { number: expense.expenseNo }) : ''} open={expense !== null} onClose={onClose}>
      {!q.data ? <Loading /> : (
        <div className="flex flex-col gap-4 text-sm">
          {q.data.items.length === 0 ? <p className="text-ink-soft">{t('noBills')}</p> : (
            <ul className="divide-y divide-line">
              {q.data.items.map((f) => (
                <li key={f.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                  <span className="min-w-0 break-all">{f.name}{f.scan !== 'CLEAN' && <span role="status" className={`block ${f.scan === 'PENDING' ? 'text-ink-soft' : 'text-alarm'}`}>{d(`scan_${f.scan}`)}</span>}</span>
                  {f.scan === 'CLEAN' && <Button variant="secondary" aria-label={d('downloadNamed', { name: f.name })} onClick={() => download.mutate(f.id)}>{d('download')}</Button>}
                </li>
              ))}
            </ul>
          )}
          <Field label={t('addBill')} name="bill" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" disabled={add.isPending}
            onChange={(e) => { const file = e.target.files?.[0]; if (file) add.mutate(file); e.target.value = ''; }} />
          {add.isPending && <p role="status">{d('uploading')}</p>}
          <FormError error={add.error ?? download.error} />
          <div className="flex justify-end"><Button variant="secondary" onClick={onClose}>{c('close')}</Button></div>
        </div>
      )}
    </Dialog>
  );
}

export function AccountDetail({ canManage }: { canManage: boolean }) {
  const t = useTranslations('financeMore');
  const forms = useForms();
  const today = todayInIndia();
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [chosen, setChosen] = useState('');
  const accounts = useQuery({ queryKey: ['ledger-accounts'], queryFn: () => api<Page<LedgerAccountView>>('/ledger-accounts') });
  const id = chosen || accounts.data?.items[0]?.id;
  const q = useQuery({
    queryKey: ['ledger-entries', id, from, to],
    enabled: !!id && !!from && !!to,
    queryFn: () => api<LedgerAccountEntries>(`/ledger-accounts/${id}/entries?from=${from}&to=${to}`),
  });
  if (!accounts.data) return null;
  return (
    <Panel>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{t('accountDetail')}</h2>
        <span className="flex flex-wrap items-center gap-4">
          {from && to && <a href={`/api/v1/reports/tally.xml?from=${from}&to=${to}`} download className="text-sm text-board underline">{t('tally')}</a>}
          {canManage && <Button variant="secondary" onClick={() => forms.show({
            title: t('reopen'), path: '/period-unlocks', submit: t('askPrincipal'),
            fields: [{ name: 'from', label: t('reopenFrom'), type: 'date' }, { name: 'reason', label: t('reopenReason') }],
            body: (v) => ({ from: v.from, reason: v.reason }),
          })}>{t('reopen')}</Button>}
        </span>
      </div>
      <div className="flex flex-wrap gap-3">
        <div className="min-w-48"><Select label={t('account')} value={id} onChange={(e) => setChosen(e.target.value)}>
          {accounts.data.items.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </Select></div>
        <Field label={t('fromDate')} name="from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <Field label={t('toDate')} name="to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      {q.data && (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line">
              <tr>{(['date', 'entry', 'memo', 'debit', 'credit', 'balance'] as const).map((k) => <th key={k} scope="col" className="px-2 py-2 font-semibold">{t(k)}</th>)}</tr>
            </thead>
            <tbody>
              <tr className="border-b border-line"><td className="px-2 py-2" colSpan={5}>{t('opening')}</td><td className="px-2 py-2">{rupees(q.data.opening)}</td></tr>
              {q.data.lines.map((l, i) => (
                <tr key={i} className="border-b border-line">
                  <td className="px-2 py-2">{l.date}</td><td className="px-2 py-2">{l.entryNo}</td><td className="px-2 py-2">{l.memo}</td>
                  <td className="px-2 py-2">{l.debit ? rupees(l.debit) : ''}</td><td className="px-2 py-2">{l.credit ? rupees(l.credit) : ''}</td><td className="px-2 py-2">{rupees(l.balance)}</td>
                </tr>
              ))}
              <tr><td className="px-2 py-2 font-semibold" colSpan={5}>{t('closing')}</td><td className="px-2 py-2 font-semibold">{rupees(q.data.closing)}</td></tr>
            </tbody>
          </table>
        </div>
      )}
      {forms.ui}
    </Panel>
  );
}
