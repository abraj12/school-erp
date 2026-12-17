'use client';
import type { AcademicYearView, AwardView, ClassView, FeeHeadView, FeeOverrideView, FeeStructureView, Page, ReminderRuleView, SchemeView, StopFareView, StudentListItem } from '@erp/contracts';
import { feeHeadKinds, schemeKinds } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { LateFeeRules } from '@/components/finance-extra';
import { useForms } from '@/components/ops';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/me';
import { rupees, toPaise } from '@/lib/money';

type Open = 'head' | 'structure' | 'scheme' | 'award' | 'override';
const SCHEDULES = {
  MONTHLY: { months: [4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2, 3], once: false },
  QUARTERLY: { months: [4, 7, 10, 1], once: false },
  ANNUAL: { months: [4], once: false },
  ONE_TIME: { months: [4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2, 3], once: true },
} as const;

function useList<T>(key: string, path: string, enabled = true) {
  return useQuery({ queryKey: [key], enabled, queryFn: () => api<Page<T>>(path) });
}

function ReminderRow({ rule }: { rule: ReminderRuleView }) {
  const t = useTranslations('fees');
  const save = useMutation({
    mutationFn: (f: FormData) => api(`/reminder-rules/${rule.key}`, { method: 'PUT', body: { enabled: f.has('enabled'), offsetDays: Number(f.get('offsetDays')) } }),
  });
  const due = rule.key === 'fee_due_soon';
  return (
    <form className="flex flex-wrap items-end gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate(new FormData(e.currentTarget)); }}>
      <label className="flex min-h-10 w-52 items-center gap-2 text-sm font-semibold">
        <input type="checkbox" name="enabled" defaultChecked={rule.enabled} className="size-5 accent-board" />
        {t(due ? 'fee_due_soon' : 'fee_overdue')}
      </label>
      <div className="w-56"><Field label={t(due ? 'daysBefore' : 'daysAfter')} name="offsetDays" type="number" min={1} defaultValue={rule.offsetDays} required /></div>
      <Button type="submit" variant="secondary" disabled={save.isPending}>{t('save')}</Button>
      <p role="status" className="pb-2 text-sm text-board">{save.isSuccess ? t('saved') : ''}</p>
      <FormError error={save.error} />
    </form>
  );
}

export default function FeesPage() {
  const t = useTranslations('fees');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const me = useMe();
  const can = (p: string) => me.data?.permissions.includes(p) ?? false;
  const [open, setOpen] = useState<Open | null>(null);
  const [lines, setLines] = useState(1);
  const heads = useList<FeeHeadView>('fee-heads', '/fee-heads');
  const structures = useList<FeeStructureView>('fee-structures', '/fee-structures');
  const years = useList<AcademicYearView>('academic-years', '/academic-years');
  const classes = useList<ClassView>('classes', '/classes');
  const schemes = useList<SchemeView>('schemes', '/scholarship-schemes', can('scholarships.read'));
  const awards = useList<AwardView>('awards', '/scholarship-awards', can('scholarships.read'));
  const students = useList<StudentListItem>('students-for-award', '/students?limit=100', open === 'award' || open === 'override');
  const overrides = useList<FeeOverrideView>('fee-overrides', '/fee-overrides');
  const [ending, setEnding] = useState<FeeOverrideView | null>(null);
  const fares = useList<StopFareView>('transport-fares', '/transport-fares');
  const forms = useForms();
  const rules = useList<ReminderRuleView>('reminder-rules', '/reminder-rules', can('reminders.manage'));
  const act = useMutation({
    mutationFn: (v: { path: string; body?: unknown }) => api(v.path, { method: 'POST', ...(v.body !== undefined ? { body: v.body } : {}) }),
    onSuccess: async () => {
      setOpen(null);
      setEnding(null);
      await qc.invalidateQueries();
    },
  });
  const show = (next: Open) => {
    act.reset();
    setLines(1);
    setOpen(next);
  };
  const submit = (f: FormData) => {
    const text = (k: string) => String(f.get(k) ?? '').trim();
    switch (open) {
      case 'head':
        return act.mutate({ path: '/fee-heads', body: { code: text('code').toUpperCase(), name: text('name'), kind: text('kind') } });
      case 'structure':
        return act.mutate({ path: '/fee-structures', body: {
          academicYearId: text('academicYearId'), name: text('name'), classId: text('classId') || undefined,
          items: Array.from({ length: lines }, (_, i) => ({
            feeHeadId: text(`head-${i}`), amount: toPaise(f.get(`amount-${i}`)), dueDay: Number(text(`dueDay-${i}`)),
            prorate: f.has(`prorate-${i}`),
            ...SCHEDULES[text(`when-${i}`) as keyof typeof SCHEDULES],
          })),
        } });
      case 'scheme':
        return act.mutate({ path: '/scholarship-schemes', body: {
          name: text('name'), kind: text('kind'), calc: text('calc'),
          value: text('calc') === 'PERCENT' ? Number(text('value')) : toPaise(f.get('value')),
          feeHeadIds: f.getAll('feeHeadIds'),
        } });
      case 'override':
        return act.mutate({ path: '/fee-overrides', body: { studentId: text('studentId'), academicYearId: text('academicYearId'), feeHeadId: text('feeHeadId'), amount: toPaise(f.get('amount')), reason: text('reason') } });
      case 'award':
        return act.mutate({ path: '/scholarship-awards', body: { schemeId: text('schemeId'), studentId: text('studentId'), academicYearId: text('academicYearId'), reason: text('reason') } });
    }
  };

  const error = heads.error ?? structures.error ?? years.error ?? classes.error;
  if (error) return <LoadError error={error} retry={() => void qc.invalidateQueries()} />;
  if (!heads.data || !structures.data || !years.data || !classes.data) return <Loading />;
  const openYears = years.data.items.filter((y) => y.status !== 'CLOSED');
  const titles: Record<Open, string> = { head: t('addHead'), structure: t('addStructure'), scheme: t('addScheme'), award: t('propose'), override: t('addOverride') };
  const manage = can('fees.manage');
  return (
    <>
      <PageTitle>{t('title')}</PageTitle>
      <div className="flex flex-col gap-6">
        <TablePanel
          title={t('structures')}
          action={manage && heads.data.items.length > 0 && openYears.length > 0 && <Button onClick={() => show('structure')}>{t('addStructure')}</Button>}
          head={[t('structureName'), t('year'), t('forClass'), t('status'), t('actions')]}
          empty={t('noStructures')}
          rows={structures.data.items.map((s) => ({ key: s.id, cells: [s.name, s.year, s.className ?? t('allClasses'), t(s.status),
            manage && s.status === 'DRAFT' && <Button variant="secondary" onClick={() => act.mutate({ path: `/fee-structures/${s.id}/submit` })}>{t('send')}</Button>,
          ] }))}
        />
        {!open && <FormError error={act.error} />}
        <TablePanel
          title={t('heads')}
          action={manage && <Button onClick={() => show('head')}>{t('addHead')}</Button>}
          head={[t('code'), t('name'), t('account')]}
          empty={t('noHeads')}
          rows={heads.data.items.map((h) => ({ key: h.id, cells: [h.code, h.name, h.account] }))}
        />
        {fares.data && fares.data.items.length > 0 && (
          <div>
            <TablePanel
              title={t('stopFares')}
              head={[t('fareRoute'), t('fareStop'), t('fare'), t('actions')]}
              empty=""
              rows={fares.data.items.map((s) => ({ key: s.stopId, cells: [s.route, s.stop, heads.data.items.find((h) => h.id === s.feeHeadId)?.name ?? t('generalFare'),
                manage && <Button variant="secondary" onClick={() => forms.show({
                  title: t('fareFor', { stop: s.stop }), path: `/transport-fares/${s.stopId}`, method: 'PUT',
                  fields: [{ name: 'head', label: t('fare'), value: s.feeHeadId ?? '', options: [{ value: '', label: t('generalFare') }, ...heads.data.items.filter((h) => h.kind === 'TRANSPORT').map((h) => ({ value: h.id, label: h.name }))] }],
                  body: (v) => ({ feeHeadId: v.head || null }),
                })}>{t('changeFare')}</Button>,
              ] }))}
            />
            <p className="mt-2 max-w-prose text-sm text-ink-soft">{t('stopFaresHint')}</p>
            {forms.ui}
          </div>
        )}
        <LateFeeRules heads={heads.data.items} canManage={manage} />
        {schemes.data && (
          <TablePanel
            title={t('schemes')}
            action={can('scholarships.propose') && heads.data.items.length > 0 && <Button onClick={() => show('scheme')}>{t('addScheme')}</Button>}
            head={[t('name'), t('schemeKind'), t('calc')]}
            empty={t('noSchemes')}
            rows={schemes.data.items.map((s) => ({ key: s.id, cells: [s.name, t(s.kind), s.calc === 'PERCENT' ? `${s.value}%` : rupees(s.value)] }))}
          />
        )}
        {awards.data && schemes.data && (
          <TablePanel
            title={t('awards')}
            action={can('scholarships.propose') && schemes.data.items.length > 0 && <Button onClick={() => show('award')}>{t('propose')}</Button>}
            head={[t('student'), t('scheme'), t('year'), t('status')]}
            empty={t('noAwards')}
            rows={awards.data.items.map((a) => ({ key: a.id, cells: [a.student, a.scheme, a.year, t(a.status)] }))}
          />
        )}
        {overrides.data && (
          <TablePanel
            title={t('overrides')}
            action={manage && heads.data.items.length > 0 && openYears.length > 0 && <Button onClick={() => show('override')}>{t('addOverride')}</Button>}
            head={[t('student'), t('head'), t('instead'), t('status'), t('actions')]}
            empty={t('noOverrides')}
            rows={overrides.data.items.map((o) => ({ key: o.id, cells: [o.student, o.head, rupees(o.amount), t(o.status),
              can('scholarships.revoke') && o.status === 'APPROVED' && <Button variant="secondary" onClick={() => { act.reset(); setEnding(o); }}>{t('endOverride')}</Button>,
            ] }))}
          />
        )}
        {rules.data && (
          <Panel>
            <h2 className="mb-4 text-lg font-semibold">{t('reminders')}</h2>
            <div className="flex flex-col gap-4">
              {rules.data.items.map((r) => <ReminderRow key={r.key} rule={r} />)}
            </div>
          </Panel>
        )}
      </div>
      <Dialog title={ending ? t('endTitle', { name: ending.student }) : ''} open={ending !== null} onClose={() => setEnding(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (ending) act.mutate({ path: `/fee-overrides/${ending.id}/end`, body: { reason: String(new FormData(e.currentTarget).get('reason')) } }); }}>
          <Field label={t('reason')} name="reason" required minLength={3} />
          <FormError error={act.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setEnding(null)}>{c('cancel')}</Button>
            <Button type="submit" disabled={act.isPending}>{t('endOverride')}</Button>
          </div>
        </form>
      </Dialog>
      <Dialog title={open ? titles[open] : ''} open={open !== null} onClose={() => setOpen(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); submit(new FormData(e.currentTarget)); }}>
          {open === 'head' && (
            <>
              <Field label={t('name')} name="name" required />
              <Field label={t('code')} name="code" placeholder="TUITION" required />
              <Select label={t('kind')} name="kind">{feeHeadKinds.map((k) => <option key={k} value={k}>{t(k)}</option>)}</Select>
            </>
          )}
          {open === 'structure' && (
            <>
              <Field label={t('structureName')} name="name" required />
              <Select label={t('year')} name="academicYearId">{openYears.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}</Select>
              <Select label={t('forClass')} name="classId">
                <option value="">{t('allClasses')}</option>
                {classes.data.items.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
              </Select>
              {Array.from({ length: lines }, (_, i) => (
                <fieldset key={i} className="flex flex-col gap-3 border-t border-line pt-3">
                  <Select label={t('head')} name={`head-${i}`}>{heads.data.items.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</Select>
                  <Field label={t('amount')} name={`amount-${i}`} inputMode="decimal" required />
                  <Select label={t('when')} name={`when-${i}`}>{(Object.keys(SCHEDULES) as (keyof typeof SCHEDULES)[]).map((k) => <option key={k} value={k}>{t(k)}</option>)}</Select>
                  <Field label={t('dueDay')} name={`dueDay-${i}`} type="number" min={1} max={28} defaultValue={10} required />
                  <label className="flex min-h-10 items-center gap-2 text-sm">
                    <input type="checkbox" name={`prorate-${i}`} className="size-5 accent-board" />
                    {t('prorate')}
                  </label>
                </fieldset>
              ))}
              <div><Button variant="secondary" onClick={() => setLines(lines + 1)}>{t('addLine')}</Button></div>
            </>
          )}
          {open === 'scheme' && (
            <>
              <Field label={t('name')} name="name" required />
              <Select label={t('schemeKind')} name="kind">{schemeKinds.map((k) => <option key={k} value={k}>{t(k)}</option>)}</Select>
              <Select label={t('calc')} name="calc">{(['PERCENT', 'FLAT'] as const).map((k) => <option key={k} value={k}>{t(k)}</option>)}</Select>
              <Field label={t('value')} name="value" inputMode="decimal" required />
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 text-sm font-semibold">{t('appliesTo')}</legend>
                {heads.data.items.map((h) => (
                  <label key={h.id} className="flex min-h-10 items-center gap-2 text-sm">
                    <input type="checkbox" name="feeHeadIds" value={h.id} className="size-5 accent-board" />
                    {h.name}
                  </label>
                ))}
              </fieldset>
            </>
          )}
          {open === 'override' && (
            <>
              <Select label={t('student')} name="studentId">{students.data?.items.map((s) => <option key={s.id} value={s.id}>{[s.firstName, s.lastName].filter(Boolean).join(' ')} ({s.admissionNo})</option>)}</Select>
              <Select label={t('year')} name="academicYearId">{openYears.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}</Select>
              <Select label={t('head')} name="feeHeadId">{heads.data.items.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</Select>
              <Field label={t('overrideAmount')} name="amount" inputMode="decimal" required />
              <Field label={t('reason')} name="reason" required minLength={3} />
            </>
          )}
          {open === 'award' && schemes.data && (
            <>
              <Select label={t('scheme')} name="schemeId">{schemes.data.items.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
              <Select label={t('student')} name="studentId">{students.data?.items.map((s) => <option key={s.id} value={s.id}>{[s.firstName, s.lastName].filter(Boolean).join(' ')} ({s.admissionNo})</option>)}</Select>
              <Select label={t('year')} name="academicYearId">{openYears.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}</Select>
              <Field label={t('reason')} name="reason" required minLength={3} />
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
