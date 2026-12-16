'use client';
import type { EmployeeView, LessonView, Page, PeriodTemplateView, SectionView, SubjectView, SubstituteSuggestion, SubstitutionView, TimetableListItem } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { list, useCan, useSend, useYear } from '@/lib/learning';

type Open = 'template' | 'absent';
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

function parsePeriods(text: string) {
  return text.split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
    const m = /^(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})(\s+break)?$/i.exec(line);
    // An unreadable line is sent as it is, so the server's validation message is what the person sees.
    return m ? { startsAt: m[1], endsAt: m[2], isBreak: Boolean(m[3]) } : { startsAt: line, endsAt: line, isBreak: false };
  });
}

function Editor({ yearId, templates, close }: { yearId: string; templates: PeriodTemplateView[]; close: () => void }) {
  const t = useTranslations('timetable');
  const c = useTranslations('common');
  const sections = useQuery({ queryKey: ['sections', yearId], queryFn: list<SectionView>(`/sections?academicYearId=${yearId}`) });
  const subjects = useQuery({ queryKey: ['subjects'], queryFn: list<SubjectView>('/subjects') });
  const staff = useQuery({ queryKey: ['employees'], queryFn: list<EmployeeView>('/employees') });
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? '');
  const [sectionId, setSectionId] = useState('');
  const [from, setFrom] = useState(today());
  const [cells, setCells] = useState<Record<string, { subjectId: string; employeeId: string }>>({});
  const save = useSend(close);
  const error = sections.error ?? subjects.error ?? staff.error;
  if (error) return <LoadError error={error} retry={close} />;
  if (!sections.data || !subjects.data || !staff.data) return <Loading />;
  const template = templates.find((x) => x.id === templateId);
  const section = sectionId || sections.data.items[0]?.id || '';
  const set = (key: string, patch: Partial<{ subjectId: string; employeeId: string }>) =>
    setCells((old) => ({ ...old, [key]: { subjectId: '', employeeId: '', ...old[key], ...patch } }));
  const slots = Object.entries(cells)
    .filter(([, v]) => v.subjectId || v.employeeId)
    .map(([key, v]) => {
      const [weekday, periodId] = key.split(':');
      return { weekday: Number(weekday), periodId, ...v };
    });
  const cell = 'min-h-10 w-full min-w-32 rounded-control border border-[#8495a6] bg-paper px-2 text-sm';
  return (
    <Panel>
      <h2 className="mb-3 text-lg font-semibold">{t('newTimetable')}</h2>
      <div className="grid gap-3 md:grid-cols-3">
        <Select label={t('section')} value={section} onChange={(e) => setSectionId(e.target.value)}>
          {sections.data.items.map((s) => <option key={s.id} value={s.id}>{s.class.name} {s.name}</option>)}
        </Select>
        <Select label={t('bell')} value={templateId} onChange={(e) => { setTemplateId(e.target.value); setCells({}); }}>
          {templates.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </Select>
        <Field label={t('from')} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
      </div>
      {template && (
        <div className="mt-4 overflow-x-auto">
          <table className="text-left text-sm">
            <thead>
              <tr>
                <th scope="col" className="px-1 py-2 font-semibold">{t('period')}</th>
                {template.days.map((d) => <th key={d} scope="col" className="px-1 py-2 font-semibold">{t(`day${d}`)}</th>)}
              </tr>
            </thead>
            <tbody>
              {template.periods.map((p) => (
                <tr key={p.id} className="border-t border-line">
                  <th scope="row" className="whitespace-nowrap px-1 py-2 align-top font-normal">{p.startsAt} to {p.endsAt}</th>
                  {template.days.map((d) => (
                    <td key={d} className="px-1 py-2 align-top">
                      {p.isBreak ? <span className="text-ink-soft">{t('break')}</span> : (
                        <div className="flex flex-col gap-1">
                          <select className={cell} aria-label={t('subjectFor', { day: t(`day${d}`), time: p.startsAt })} value={cells[`${d}:${p.id}`]?.subjectId ?? ''} onChange={(e) => set(`${d}:${p.id}`, { subjectId: e.target.value })}>
                            <option value="">{t('free')}</option>
                            {subjects.data.items.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                          </select>
                          <select className={cell} aria-label={t('teacherFor', { day: t(`day${d}`), time: p.startsAt })} value={cells[`${d}:${p.id}`]?.employeeId ?? ''} onChange={(e) => set(`${d}:${p.id}`, { employeeId: e.target.value })}>
                            <option value="">{t('noTeacher')}</option>
                            {staff.data.items.filter((x) => x.category === 'TEACHING' && x.status === 'ACTIVE').map((x) => <option key={x.id} value={x.id}>{[x.firstName, x.lastName].filter(Boolean).join(' ')}</option>)}
                          </select>
                        </div>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="mt-4 flex flex-col gap-3">
        <FormError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={close}>{c('cancel')}</Button>
          <Button disabled={save.isPending} onClick={() => save.mutate({ path: '/timetables', body: { sectionId: section, periodTemplateId: templateId, effectiveFrom: from, slots } })}>{t('saveDraft')}</Button>
        </div>
      </div>
    </Panel>
  );
}

function CoverBoard() {
  const t = useTranslations('timetable');
  const c = useTranslations('common');
  const [date, setDate] = useState(today());
  const [open, setOpen] = useState(false);
  const [finding, setFinding] = useState<SubstitutionView | null>(null);
  const close = () => { setOpen(false); setFinding(null); };
  const act = useSend(close);
  const staff = useQuery({ queryKey: ['employees'], queryFn: list<EmployeeView>('/employees') });
  const board = useQuery({ queryKey: ['substitutions', date], queryFn: list<SubstitutionView>(`/substitutions?date=${date}`) });
  const suggestions = useQuery({
    queryKey: ['suggestions', finding?.id],
    enabled: finding !== null,
    queryFn: () => api<Page<SubstituteSuggestion>>(`/substitutions/${finding!.id}/suggestions`),
  });
  if (board.error) return <LoadError error={board.error} retry={() => void board.refetch()} />;
  if (!board.data) return <Loading />;
  return (
    <>
      <Field label={t('coverDate')} type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
      <TablePanel
        title={t('cover')}
        action={<Button onClick={() => { act.reset(); setOpen(true); }}>{t('markAbsent')}</Button>}
        head={[t('time'), t('section'), t('subject'), t('absentTeacher'), t('coveredBy'), t('status'), t('actions')]}
        empty={t('noCover')}
        rows={board.data.items.map((s) => ({ key: s.id, cells: [s.startsAt, `${s.class} ${s.section}`, s.subject, s.absent, s.substitute ?? '', t(s.status),
          ['OPEN', 'ASSIGNED', 'DECLINED'].includes(s.status) && <Button variant="secondary" onClick={() => { act.reset(); setFinding(s); }}>{t('findCover')}</Button>,
        ] }))}
      />
      <Dialog title={t('markAbsent')} open={open} onClose={close}>
        <form className="flex flex-col gap-4" onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          act.mutate({ path: '/substitutions', body: { employeeId: f.get('employeeId'), date, reason: f.get('reason') } });
        }}>
          <Select label={t('teacher')} name="employeeId">
            {(staff.data?.items ?? []).filter((x) => x.category === 'TEACHING').map((x) => <option key={x.id} value={x.id}>{[x.firstName, x.lastName].filter(Boolean).join(' ')}</option>)}
          </Select>
          <Field label={t('reason')} name="reason" required />
          <FormError error={act.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={close}>{c('cancel')}</Button>
            <Button type="submit" disabled={act.isPending}>{c('save')}</Button>
          </div>
        </form>
      </Dialog>
      <Dialog title={t('findCover')} open={finding !== null} onClose={close}>
        {!suggestions.data ? <Loading /> : suggestions.data.items.length === 0 ? <p className="text-sm text-ink-soft">{t('nobodyFree')}</p> : (
          <ul className="divide-y divide-line">
            {suggestions.data.items.map((p) => (
              <li key={p.employeeId} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span>
                  <span className="font-semibold">{p.name}</span>
                  <span className="block text-ink-soft">{p.teachesSubject ? t('teachesSubject') : t('otherSubject')} {t('lessonsThatDay', { count: p.lessonsThatDay })}</span>
                </span>
                <Button variant="secondary" disabled={act.isPending} onClick={() => act.mutate({ path: `/substitutions/${finding!.id}/assign`, body: { employeeId: p.employeeId } })}>{t('ask', { name: p.name })}</Button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4 flex flex-col gap-3">
          <FormError error={act.error ?? suggestions.error} />
          <div className="flex justify-end"><Button variant="secondary" onClick={close}>{c('cancel')}</Button></div>
        </div>
      </Dialog>
    </>
  );
}

export default function TimetablePage() {
  const t = useTranslations('timetable');
  const c = useTranslations('common');
  const can = useCan();
  const { years, yearId } = useYear();
  const [open, setOpen] = useState<Open | null>(null);
  const [editing, setEditing] = useState(false);
  const act = useSend(() => setOpen(null));
  const mine = useQuery({ queryKey: ['my-timetable'], queryFn: list<LessonView>('/me/timetable') });
  const covers = useQuery({ queryKey: ['my-covers'], queryFn: list<SubstitutionView>('/me/substitutions') });
  const templates = useQuery({ queryKey: ['period-templates', yearId], enabled: yearId !== '', queryFn: list<PeriodTemplateView>(`/period-templates?academicYearId=${yearId}`) });
  const all = useQuery({ queryKey: ['timetables', yearId], enabled: yearId !== '', queryFn: list<TimetableListItem>(`/timetables?academicYearId=${yearId}`) });
  const error = years.error ?? mine.error ?? covers.error ?? templates.error ?? all.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (!years.data || !mine.data || !covers.data || (yearId && (!templates.data || !all.data))) return <Loading />;
  const bells = templates.data?.items ?? [];
  return (
    <>
      <PageTitle help={can('timetables.manage') ? t('help') : undefined}>{t('title')}</PageTitle>
      <div className="flex flex-col gap-6">
        {covers.data.items.length > 0 && (
          <TablePanel
            title={t('coverForYou')}
            head={[t('date'), t('time'), t('section'), t('subject'), t('status'), t('actions')]}
            empty=""
            rows={covers.data.items.map((s) => ({ key: s.id, cells: [s.date, s.startsAt, `${s.class} ${s.section}`, s.subject, t(s.status),
              s.status === 'ASSIGNED' && (
                <span className="flex gap-2">
                  <Button variant="secondary" onClick={() => act.mutate({ path: `/substitutions/${s.id}/respond`, body: { accept: true } })}>{t('accept')}</Button>
                  <Button variant="secondary" onClick={() => act.mutate({ path: `/substitutions/${s.id}/respond`, body: { accept: false } })}>{t('decline')}</Button>
                </span>
              ),
            ] }))}
          />
        )}
        {!open && <FormError error={act.error} />}
        <TablePanel
          title={t('mine')}
          head={[t('day'), t('time'), t('section'), t('subject'), t('room')]}
          empty={t('noLessons')}
          rows={mine.data.items.map((l, i) => ({ key: String(i), cells: [t(`day${l.weekday}`), `${l.startsAt} to ${l.endsAt}`, `${l.class} ${l.section}`, l.subject, l.room ?? ''] }))}
        />
        {editing ? (
          <Editor yearId={yearId} templates={bells} close={() => setEditing(false)} />
        ) : (
          <TablePanel
            title={t('classTimetables')}
            action={can('timetables.manage') && bells.length > 0 && <Button onClick={() => setEditing(true)}>{t('newTimetable')}</Button>}
            head={[t('section'), t('from'), t('lessons'), t('status'), t('actions')]}
            empty={t('noTimetables')}
            rows={(all.data?.items ?? []).map((x) => ({ key: x.id, cells: [`${x.class} ${x.section}`, x.effectiveFrom, x.lessons, t(x.status),
              can('timetables.manage') && x.status === 'DRAFT' && <Button variant="secondary" onClick={() => act.mutate({ path: `/timetables/${x.id}/submit` })}>{t('sendForApproval')}</Button>,
            ] }))}
          />
        )}
        <TablePanel
          title={t('bells')}
          action={can('timetables.manage') && yearId && <Button onClick={() => { act.reset(); setOpen('template'); }}>{t('addBell')}</Button>}
          head={[t('name'), t('periods')]}
          empty={t('noBells')}
          rows={bells.map((x) => ({ key: x.id, cells: [x.name, x.periods.map((p) => `${p.startsAt} to ${p.endsAt}${p.isBreak ? ` (${t('break')})` : ''}`).join(', ')] }))}
        />
        {can('substitutions.manage') && <CoverBoard />}
      </div>
      <Dialog title={t('addBell')} open={open === 'template'} onClose={() => setOpen(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          act.mutate({ path: '/period-templates', body: { academicYearId: yearId, name: f.get('name'), days: f.getAll('days').map(Number), periods: parsePeriods(String(f.get('periods') ?? '')) } });
        }}>
          <Field label={t('name')} name="name" required />
          <fieldset>
            <legend className="text-sm font-semibold">{t('schoolDays')}</legend>
            <div className="mt-1 flex flex-wrap gap-x-4">
              {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                <label key={d} className="flex min-h-10 items-center gap-2 text-sm">
                  <input type="checkbox" name="days" value={d} defaultChecked={d >= 1 && d <= 5} />
                  {t(`day${d}`)}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="flex flex-col gap-1">
            <span className="text-sm font-semibold">{t('periodsField')}</span>
            <textarea name="periods" rows={6} required className="rounded-control border border-[#8495a6] bg-paper px-3 py-2 text-base" placeholder={'08:30-09:15\n09:15-10:00\n10:00-10:20 break'} />
          </label>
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
