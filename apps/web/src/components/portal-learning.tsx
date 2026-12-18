'use client';
import type { CalendarItem, ChildCertificate, ChildHomework, ChildReportCard, LessonView, StudyMaterialView } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FileLinks } from '@/components/documents';
import { Button, Dialog, FormError, LoadError, Loading, Panel } from '@/components/ui';
import { dateTime, list, useSend } from '@/lib/learning';

const isoDay = (offset: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + offset * 86_400_000));
const dayOnly = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' });

function Homework({ studentId }: { studentId: string }) {
  const t = useTranslations('portalLearning');
  const c = useTranslations('common');
  const [open, setOpen] = useState<ChildHomework | null>(null);
  const send = useSend(() => setOpen(null));
  const q = useQuery({ queryKey: ['child-homework', studentId], queryFn: list<ChildHomework>(`/me/homework?student=${studentId}`) });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <Panel>
      <h2 className="mb-3 text-lg font-semibold">{t('homework')}</h2>
      {q.data.items.length === 0 ? <p className="text-sm text-ink-soft">{t('noHomework')}</p> : (
        <ul className="divide-y divide-line">
          {q.data.items.map((h) => (
            <li key={h.id} className="py-3 text-sm">
              <div className="font-semibold">{h.subject}: {h.title}</div>
              <p className="mt-1 whitespace-pre-line">{h.instructions}</p>
              <FileLinks files={h.files} />
              <p className="mt-1 text-ink-soft">{t('due', { when: dateTime.format(new Date(h.dueAt)) })}</p>
              <p className="mt-1">
                {h.online || h.state !== 'PENDING' ? t(h.state) : t('notebook')}
                {h.marks !== null && h.maxMarks !== null ? `, ${t('marks', { marks: h.marks, max: h.maxMarks })}` : ''}
              </p>
              {h.feedback && <p className="mt-1 text-ink-soft">{t('teacherSays', { feedback: h.feedback })}</p>}
              {h.online && (h.state === 'PENDING' || h.state === 'RETURNED') && (
                <Button variant="secondary" className="mt-2" onClick={() => { send.reset(); setOpen(h); }}>{t('handIn')}</Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <Dialog title={open ? t('handInTitle', { title: open.title }) : ''} open={open !== null} onClose={() => setOpen(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => {
          e.preventDefault();
          if (open) send.mutate({ path: `/me/homework/${open.id}/submissions`, body: { student: studentId, text: new FormData(e.currentTarget).get('text') } });
        }}>
          <label className="flex flex-col gap-1">
            <span className="text-sm font-semibold">{t('answer')}</span>
            <textarea name="text" rows={8} required className="rounded-control border border-[#8495a6] bg-paper px-3 py-2 text-base" />
          </label>
          <FormError error={send.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(null)}>{c('cancel')}</Button>
            <Button type="submit" disabled={send.isPending}>{t('handIn')}</Button>
          </div>
        </form>
      </Dialog>
    </Panel>
  );
}

function ReportCards({ studentId, student }: { studentId: string; student: boolean }) {
  const t = useTranslations('portalLearning');
  const cards = useQuery({ queryKey: ['child-report-cards', studentId], queryFn: list<ChildReportCard>(`/me/report-cards?student=${studentId}`) });
  const certificates = useQuery({ queryKey: ['child-certificates', studentId], enabled: !student, queryFn: list<ChildCertificate>(`/me/certificates?student=${studentId}`) });
  const error = cards.error ?? (student ? null : certificates.error);
  if (error) return <LoadError error={error} retry={() => { void cards.refetch(); void certificates.refetch(); }} />;
  if (!cards.data || (!student && !certificates.data)) return <Loading />;
  return (
    <Panel>
      <h2 className="mb-3 text-lg font-semibold">{t('reportCards')}</h2>
      {cards.data.items.length === 0 ? <p className="text-sm text-ink-soft">{t('noReportCards')}</p> : (
        <ul className="divide-y divide-line">
          {cards.data.items.map((r) => (
            <li key={r.id} className="py-3 text-sm">
              <div className="font-semibold">{r.title}</div>
              {r.result === 'WITHHELD' ? <p className="mt-1">{t('withheld')}</p> : (
                <dl className="mt-2 grid grid-cols-[1fr_auto] gap-y-1">
                  {r.subjects.map((s) => (
                    <div key={s.name} className="contents">
                      <dt>{s.name}</dt>
                      <dd className="text-right">{s.pct === null ? t('exempt') : `${s.pct}%`}{s.grade ? `, ${s.grade}` : ''}</dd>
                    </div>
                  ))}
                  {r.overallPct !== null && (
                    <div className="contents font-semibold">
                      <dt>{t('overall')}</dt>
                      <dd className="text-right">{r.overallPct}%{r.grade ? `, ${r.grade}` : ''}</dd>
                    </div>
                  )}
                </dl>
              )}
              {r.remarks && <p className="mt-2 text-ink-soft">{r.remarks}</p>}
              <a className="mt-2 inline-flex min-h-10 items-center underline" href={`/api/v1/me/report-cards/${r.id}/pdf`} download>{t('download', { title: r.title })}</a>
            </li>
          ))}
        </ul>
      )}
      {certificates.data && certificates.data.items.length > 0 && (
        <>
          <h3 className="mb-2 mt-5 text-sm font-semibold">{t('certificates')}</h3>
          <ul>
            {certificates.data.items.map((x) => (
              <li key={x.id}>
                <a className="inline-flex min-h-10 items-center text-sm underline" href={`/api/v1/me/certificates/${x.id}/pdf`} download>{t('download', { title: x.title })}</a>
              </li>
            ))}
          </ul>
        </>
      )}
    </Panel>
  );
}

function Week({ studentId }: { studentId: string }) {
  const t = useTranslations('portalLearning');
  const d = useTranslations('timetable');
  const q = useQuery({ queryKey: ['child-timetable', studentId], queryFn: list<LessonView>(`/me/children/${studentId}/timetable`) });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  const days = [...new Set(q.data.items.map((l) => l.weekday))];
  return (
    <Panel>
      <h2 className="mb-3 text-lg font-semibold">{t('timetable')}</h2>
      {days.length === 0 ? <p className="text-sm text-ink-soft">{t('noTimetable')}</p> : days.map((day) => (
        <details key={day} className="border-b border-line last:border-0">
          <summary className="min-h-10 cursor-pointer py-2 text-sm font-semibold">{d(`day${day}`)}</summary>
          <ul className="pb-3 text-sm">
            {q.data.items.filter((l) => l.weekday === day).map((l) => (
              <li key={l.period} className="py-1">{l.startsAt} to {l.endsAt}: {l.subject}, {l.teacher}</li>
            ))}
          </ul>
        </details>
      ))}
    </Panel>
  );
}

function Materials({ studentId }: { studentId: string }) {
  const t = useTranslations('portalLearning');
  const q = useQuery({ queryKey: ['child-materials', studentId], queryFn: list<StudyMaterialView>(`/me/study-materials?student=${studentId}`) });
  if (!q.data || q.data.items.length === 0) return null;
  return (
    <Panel>
      <h2 className="mb-3 text-lg font-semibold">{t('materials')}</h2>
      <ul>
        {q.data.items.map((m) => (
          <li key={m.id}>
            {m.kind === 'FILE' ? <span className="text-sm">{m.subject}: {m.title}</span> : <a className="inline-flex min-h-10 items-center text-sm underline" href={m.url} target="_blank" rel="noopener noreferrer">{m.subject}: {m.title}</a>}
            <FileLinks files={m.files} />
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export function Learning({ studentId, student = false }: { studentId: string; student?: boolean }) {
  return (
    <>
      <Homework studentId={studentId} />
      <ReportCards studentId={studentId} student={student} />
      <Week studentId={studentId} />
      <Materials studentId={studentId} />
    </>
  );
}

/** Events, holidays and exams for the next two months. */
export function UpcomingCalendar() {
  const t = useTranslations('portalLearning');
  const q = useQuery({ queryKey: ['my-calendar'], queryFn: list<CalendarItem>(`/me/calendar?from=${isoDay(0)}&to=${isoDay(60)}`) });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <Panel>
      <h2 className="mb-3 text-lg font-semibold">{t('calendar')}</h2>
      {q.data.items.length === 0 ? <p className="text-sm text-ink-soft">{t('noCalendar')}</p> : (
        <ul className="divide-y divide-line">
          {q.data.items.map((i) => (
            <li key={`${i.kind}:${i.id}`} className="py-2 text-sm">
              <span className="font-semibold">{i.title}</span>
              <span className="block text-ink-soft">{i.allDay ? dayOnly.format(new Date(i.startsAt)) : dateTime.format(new Date(i.startsAt))}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
