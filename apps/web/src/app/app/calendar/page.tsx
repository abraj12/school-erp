'use client';
import type { AcademicYearView, HolidayView, Page, SessionConfigView, TermView } from '@erp/contracts';
import { leaveTreatments } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Panel, Select } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useMe } from '@/lib/me';

type Open = 'HOLIDAY' | 'WORKING_DAY' | 'term';

function SchoolWeek({ yearId, config, editable }: { yearId: string; config: SessionConfigView; editable: boolean }) {
  const t = useTranslations('calendar');
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (f: FormData) =>
      api(`/academic-years/${yearId}/session-config`, {
        method: 'PUT',
        body: { weeklyOff: f.getAll('off').map(Number), leaveTreatment: f.get('leaveTreatment') },
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['session-config', yearId] }),
  });
  return (
    <Panel>
      <h2 className="mb-1 text-lg font-semibold">{t('week')}</h2>
      <p className="mb-3 text-sm text-ink-soft">{t('weekHelp')}</p>
      <form className="flex flex-col items-start gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate(new FormData(e.currentTarget)); }}>
        <fieldset disabled={!editable} className="flex flex-wrap gap-x-5 gap-y-2">
          <legend className="sr-only">{t('week')}</legend>
          {([1, 2, 3, 4, 5, 6, 0] as const).map((d) => (
            <label key={d} className="flex min-h-10 items-center gap-2 text-sm">
              <input type="checkbox" name="off" value={d} defaultChecked={config.weeklyOff.includes(d)} className="size-5 accent-board" />
              {t(`d${d}`)}
            </label>
          ))}
        </fieldset>
        <div className="w-full max-w-sm">
          <Select label={t('leaveTreatment')} name="leaveTreatment" defaultValue={config.leaveTreatment} disabled={!editable}>
            {leaveTreatments.map((x) => <option key={x} value={x}>{t(x)}</option>)}
          </Select>
        </div>
        <FormError error={save.error} />
        {editable && <Button type="submit" variant="secondary" disabled={save.isPending}>{t('saveWeek')}</Button>}
        <p role="status" className="text-sm text-board">{save.isSuccess ? t('saved') : ''}</p>
      </form>
    </Panel>
  );
}

export default function CalendarPage() {
  const t = useTranslations('calendar');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const me = useMe();
  const can = (p: string) => me.data?.permissions.includes(p) ?? false;
  const [chosen, setChosen] = useState('');
  const [open, setOpen] = useState<Open | null>(null);

  const years = useQuery({ queryKey: ['academic-years'], queryFn: () => api<Page<AcademicYearView>>('/academic-years') });
  const yearId = chosen || (years.data?.items.find((y) => y.status === 'ACTIVE') ?? years.data?.items[0])?.id;
  const enabled = yearId !== undefined;
  const config = useQuery({ queryKey: ['session-config', yearId], enabled, queryFn: () => api<SessionConfigView>(`/academic-years/${yearId}/session-config`) });
  const holidays = useQuery({ queryKey: ['holidays', yearId], enabled, queryFn: () => api<Page<HolidayView>>(`/holidays?academicYearId=${yearId}`) });
  const terms = useQuery({ queryKey: ['terms', yearId], enabled, queryFn: () => api<Page<TermView>>(`/academic-years/${yearId}/terms`) });

  const act = useMutation({
    mutationFn: (v: { path: string; method?: string; body?: unknown }) =>
      api(v.path, { method: v.method ?? 'POST', ...(v.body !== undefined ? { body: v.body } : {}) }),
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
    const text = (k: string) => String(f.get(k) ?? '');
    if (open === 'term') return act.mutate({ path: `/academic-years/${yearId}/terms`, body: { name: text('name'), startsOn: text('from'), endsOn: text('to') } });
    act.mutate({ path: '/holidays', body: { academicYearId: yearId, kind: open, title: text('name'), from: text('from'), to: text('to'), confirmVoid: f.has('confirmVoid') } });
  };

  const error = years.error ?? config.error ?? holidays.error ?? terms.error;
  if (error) return <LoadError error={error} retry={() => void qc.invalidateQueries()} />;
  if (!years.data) return <Loading />;
  if (years.data.items.length === 0) return (<><PageTitle>{t('title')}</PageTitle><Panel><p className="text-sm text-ink-soft">{t('noYears')}</p></Panel></>);
  if (!yearId || !config.data || !holidays.data || !terms.data) return <Loading />;

  const needsConfirm = act.error instanceof ApiError && act.error.code === 'ATTENDANCE_EXISTS';
  const titles: Record<Open, string> = { HOLIDAY: t('addHoliday'), WORKING_DAY: t('addWorkingDay'), term: t('addTerm') };
  return (
    <>
      <PageTitle action={
        <div className="w-56">
          <Select label={t('year')} value={yearId} onChange={(e) => setChosen(e.target.value)}>
            {years.data.items.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
          </Select>
        </div>
      }>{t('title')}</PageTitle>
      <div className="flex flex-col gap-6">
        <TablePanel
          title={t('holidays')}
          action={can('holidays.manage') && (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => show('HOLIDAY')}>{t('addHoliday')}</Button>
              <Button variant="secondary" onClick={() => show('WORKING_DAY')}>{t('addWorkingDay')}</Button>
            </div>
          )}
          head={[t('name'), t('kind'), t('firstDay'), t('lastDay'), c('actions')]}
          empty={t('noHolidays')}
          rows={holidays.data.items.map((h) => ({ key: h.id, cells: [h.title, t(h.kind), h.from, h.to,
            can('holidays.manage') && <button type="button" className="text-alarm underline" onClick={() => act.mutate({ path: `/holidays/${h.id}`, method: 'DELETE' })}>{t('cancelItem', { name: h.title })}</button>,
          ] }))}
        />
        <SchoolWeek key={yearId} yearId={yearId} config={config.data} editable={can('session_config.manage')} />
        <TablePanel
          title={t('terms')}
          action={can('session_config.manage') && <Button onClick={() => show('term')}>{t('addTerm')}</Button>}
          head={[t('name'), t('starts'), t('ends'), c('actions')]}
          empty={t('noTerms')}
          rows={terms.data.items.map((x) => ({ key: x.id, cells: [x.name, x.startsOn, x.endsOn,
            can('session_config.manage') && <button type="button" className="text-alarm underline" onClick={() => act.mutate({ path: `/terms/${x.id}`, method: 'DELETE' })}>{t('removeTerm', { name: x.name })}</button>,
          ] }))}
        />
      </div>
      {!open && <div className="mt-4"><FormError error={act.error} /></div>}
      <Dialog title={open ? titles[open] : ''} open={open !== null} onClose={() => setOpen(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); submit(new FormData(e.currentTarget)); }}>
          <Field label={t('name')} name="name" required />
          <Field label={t(open === 'term' ? 'starts' : 'firstDay')} name="from" type="date" required />
          <Field label={t(open === 'term' ? 'ends' : 'lastDay')} name="to" type="date" required />
          <FormError error={act.error} />
          {needsConfirm && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="confirmVoid" className="size-5 accent-board" />
              {t('confirmVoid')}
            </label>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(null)}>{c('cancel')}</Button>
            <Button type="submit" disabled={act.isPending}>{c('save')}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
