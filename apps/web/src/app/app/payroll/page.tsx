'use client';
import type { EmployeeView, PayrollRunListItem, PayrollRunView, SalaryComponentView, StatutoryRuleView } from '@erp/contracts';
import { salaryComponentKinds } from '@erp/contracts';
import { useState } from 'react';
import { api } from '@/lib/api';
import { rupees } from '@/lib/money';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { TablePanel } from '@/components/table';
import { Button, LoadError, Loading, PageTitle } from '@/components/ui';
import { list, useCan } from '@/lib/learning';
import { useForms, paiseOf } from '@/components/ops';

function Run({ id, f }: { id: string; f: ReturnType<typeof useForms> }) {
  const t = useTranslations('ops');
  const can = useCan();
  const q = useQuery({ queryKey: ['payroll-run', id], queryFn: () => api<PayrollRunView>(`/payroll-runs/${id}`) });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  const r = q.data;
  const step = (what: string, label: string) => <Button onClick={() => f.act(`/payroll-runs/${id}/${what}`)}>{label}</Button>;
  return (
    <>
      {r.returnComment && <p role="status" className="rounded-control border border-line bg-paper px-3 py-2 text-sm">{t('sentBack', { comment: r.returnComment })}</p>}
      <TablePanel
        title={t('payrollFor', { month: r.month, status: t(r.status) })}
        action={
          <span className="flex flex-wrap items-center gap-2">
            {r.status === 'DRAFT' && can('payroll.prepare') && <>
              <Button variant="secondary" onClick={() => f.act(`/payroll-runs/${id}/recompute`)}>{t('recalculate')}</Button>
              {step('prepare', t('markPrepared'))}
            </>}
            {r.status === 'PREPARED' && can('payroll.verify') && step('verify', t('verifyAndSend'))}
            {r.status === 'APPROVED' && can('payroll.post') && step('post', t('postToBooks'))}
            {(r.status === 'POSTED' || r.status === 'PAID') && can('payroll.post') && <a className="text-sm underline" href={`/api/v1/payroll-runs/${id}/bank-file.csv`} download>{t('bankFile')}</a>}
            {r.status === 'POSTED' && can('payroll.post') && step('pay', t('markPaid'))}
          </span>
        }
        head={[t('name'), t('gross'), t('deductions'), t('net'), t('daysUnpaid'), t('payslipPdf')]}
        empty={t('noPayslipsInRun')}
        rows={r.payslips.map((p) => ({ key: p.id, cells: [p.employee, rupees(p.gross), rupees(p.deductions), rupees(p.net), p.lopDays, <a key="pdf" className="text-board underline" href={`/api/v1/payslips/${p.id}/pdf`} download aria-label={t('payslipFor', { name: p.employee })}>{t('payslipPdf')}</a>] }))}
      />
      {r.notInBankFile.length > 0 && <p className="text-sm text-ink-soft">{t('notInBankFile', { names: r.notInBankFile.join(', ') })}</p>}
    </>
  );
}

export default function PayrollPage() {
  const t = useTranslations('ops');
  const can = useCan();
  const f = useForms();
  const [open, setOpen] = useState('');
  const runs = useQuery({ queryKey: ['payroll-runs'], queryFn: list<PayrollRunListItem>('/payroll-runs') });
  const components = useQuery({ queryKey: ['salary-components'], queryFn: list<SalaryComponentView>('/salary-components') });
  const staff = useQuery({ queryKey: ['employees'], queryFn: list<EmployeeView>('/employees') });
  const rules = useQuery({ queryKey: ['statutory-rules'], queryFn: list<StatutoryRuleView>('/statutory-rules') });
  const error = runs.error ?? components.error ?? staff.error ?? rules.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (!runs.data || !components.data || !staff.data || !rules.data) return <Loading />;
  const comps = components.data.items;
  const deductions = comps.filter((c) => c.kind !== 'EARNING');
  const optionalPaise = (v: string) => (v.trim() === '' ? {} : { value: paiseOf(v) });
  const ruleFields = [
    { name: 'code', label: t('ruleCode') }, { name: 'name', label: t('ruleName') },
    { name: 'componentId', label: t('ruleFor'), options: deductions.map((c) => ({ value: c.id, label: c.name })) },
    { name: 'basis', label: t('ruleBasis'), optional: true },
  ];
  const common = (v: Record<string, string>) => ({
    code: v.code, name: v.name, componentId: v.componentId, basis: (v.basis ?? '').split(',').map((x) => x.trim()).filter(Boolean),
    ...(optionalPaise(v.minGross ?? '').value !== undefined ? { minGross: paiseOf(v.minGross!) } : {}),
    ...(optionalPaise(v.maxGross ?? '').value !== undefined ? { maxGross: paiseOf(v.maxGross!) } : {}),
  });
  const slabs = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const [limit = '', amount = '0'] = l.split(/[\s,]+/);
    return { upTo: /^above$/i.test(limit) ? null : paiseOf(limit), amount: paiseOf(amount) };
  });
  return (
    <>
      <PageTitle help={t('payrollHelp')}>{t('payroll')}</PageTitle>
      <div className="flex flex-col gap-6">
        <TablePanel
          title={t('months')}
          action={can('payroll.prepare') && <Button onClick={() => f.show({ title: t('newPayroll'), path: '/payroll-runs', fields: [{ name: 'month', label: t('month'), type: 'month' }], body: (v) => ({ month: v.month }) })}>{t('newPayroll')}</Button>}
          head={[t('month'), t('status'), t('actions')]}
          empty={t('noPayrolls')}
          rows={runs.data.items.map((r) => ({ key: r.id, cells: [r.month, t(r.status), <Button key="o" variant="secondary" onClick={() => setOpen(r.id)}>{t('open')}</Button>] }))}
        />
        {open && <Run id={open} f={f} />}
        <TablePanel
          title={t('salaries')}
          head={[t('name'), t('actions')]}
          empty={t('noStaff')}
          rows={staff.data.items.map((e) => {
            const name = [e.firstName, e.lastName].filter(Boolean).join(' ');
            return { key: e.id, cells: [name,
              <span key="a" className="flex flex-wrap gap-2">
                {can('payroll.prepare') && comps.length > 0 && <Button variant="secondary" onClick={() => f.show({
                  title: t('salaryOf', { name }), path: `/employees/${e.id}/salary-structure`, method: 'PUT',
                  fields: [{ name: 'from', label: t('appliesFrom'), type: 'date' }, ...comps.map((c) => ({ name: c.id, label: t('monthlyAmount', { name: c.name }), type: 'number' as const, optional: true }))],
                  body: (v) => ({ effectiveFrom: v.from, components: comps.filter((c) => v[c.id]).map((c) => ({ componentId: c.id, amount: paiseOf(v[c.id]!) })) }),
                })}>{t('setSalary')}</Button>}
                {can('payroll.prepare') && <Button variant="secondary" onClick={() => f.show({
                  title: t('bankOf', { name }), path: `/employees/${e.id}/bank-account`, method: 'PUT',
                  fields: [{ name: 'holder', label: t('accountHolder') }, { name: 'number', label: t('accountNumber') }, { name: 'ifsc', label: t('ifsc') }],
                  body: (v) => ({ holder: v.holder, accountNumber: v.number, ifsc: v.ifsc }),
                })}>{t('bankDetails')}</Button>}
                {can('payroll.verify') && <Button variant="secondary" onClick={() => f.act(`/employees/${e.id}/bank-account/verify`)}>{t('verifyBank')}</Button>}
              </span>,
            ] };
          })}
        />
        <TablePanel
          title={t('salaryParts')}
          action={can('payroll.prepare') && <Button variant="secondary" onClick={() => f.show({
            title: t('addSalaryPart'), path: '/salary-components',
            fields: [{ name: 'code', label: t('code') }, { name: 'name', label: t('name') }, { name: 'kind', label: t('kind'), options: salaryComponentKinds.map((k) => ({ value: k, label: t(k) })) }, { name: 'prorated', label: t('proratedBox'), type: 'checkbox', value: 'on' }],
            body: (v) => ({ code: v.code, name: v.name, kind: v.kind, prorated: v.prorated === 'on' }),
          })}>{t('addSalaryPart')}</Button>}
          head={[t('code'), t('name'), t('kind')]}
          empty={t('noSalaryParts')}
          rows={comps.map((c) => ({ key: c.id, cells: [c.code, c.name, t(c.kind)] }))}
        />
        <TablePanel
          title={t('rules')}
          action={can('payroll.prepare') && deductions.length > 0 && (
            <span className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => f.show({
                title: t('addPercentRule'), path: '/statutory-rules',
                fields: [...ruleFields, { name: 'percent', label: t('rulePercent'), type: 'number' }, { name: 'cap', label: t('ruleCap'), type: 'number', optional: true }, { name: 'minGross', label: t('ruleMinGross'), type: 'number', optional: true }, { name: 'maxGross', label: t('ruleMaxGross'), type: 'number', optional: true }],
                body: (v) => ({ ...common(v), percentBps: Math.round(Number(v.percent) * 100), ...(v.cap ? { baseCap: paiseOf(v.cap) } : {}) }),
              })}>{t('addPercentRule')}</Button>
              <Button variant="secondary" onClick={() => f.show({
                title: t('addSlabRule'), path: '/statutory-rules',
                fields: [...ruleFields, { name: 'slabs', label: t('ruleSlabs'), type: 'textarea' }],
                body: (v) => ({ ...common(v), slabs: slabs(v.slabs ?? '') }),
              })}>{t('addSlabRule')}</Button>
            </span>
          )}
          head={[t('name'), t('ruleFor'), t('ruleHow'), t('ruleActive')]}
          empty={t('noRules')}
          rows={rules.data.items.map((r) => ({ key: r.id, cells: [r.name, r.component,
            r.percentBps !== null ? t('percentOf', { percent: r.percentBps / 100, basis: r.basis.length ? r.basis.join(', ') : t('allEarnings') }) + (r.baseCap !== null ? t('upToCap', { cap: rupees(r.baseCap) }) : '') : t('byRanges'),
            can('payroll.prepare')
              ? <Button key="s" variant="secondary" aria-pressed={r.active} onClick={() => f.act(`/statutory-rules/${r.id}/active`, { active: !r.active })}>{r.active ? t('switchOff', { name: r.name }) : t('switchOn', { name: r.name })}</Button>
              : r.active ? t('ruleOn') : t('ruleOff'),
          ] }))}
        />
      </div>
      {f.ui}
    </>
  );
}
