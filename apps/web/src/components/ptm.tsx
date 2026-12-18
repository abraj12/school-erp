'use client';
import type { ChildPtmEvent, PtmEventView, TeacherPtmView } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useForms } from '@/components/ops';
import { Button, Panel } from '@/components/ui';
import { api } from '@/lib/api';
import { list, useSend } from '@/lib/learning';

const time = new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });
const when = (iso: string) => time.format(new Date(iso));

/** The Vice Principal sets the day; teachers then publish the times they are free. */
export function PtmDays({ yearId }: { yearId: string }) {
  const t = useTranslations('ptm');
  const f = useForms();
  const q = useQuery({ queryKey: ['ptm-events'], queryFn: list<PtmEventView>('/ptm-events') });
  return (
    <Panel>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{t('days')}</h2>
        {yearId && (
          <Button onClick={() => f.show({
            title: t('addDay'), path: '/ptm-events',
            fields: [{ name: 'name', label: t('name') }, { name: 'date', label: t('date'), type: 'date' }],
            body: (v) => ({ academicYearId: yearId, name: v.name, date: v.date }),
          })}
          >
            {t('addDay')}
          </Button>
        )}
      </div>
      {f.ui}
      {!q.data || q.data.items.length === 0 ? <p className="mt-3 text-sm text-ink-soft">{t('noDays')}</p> : (
        <ul className="mt-3 divide-y divide-line text-sm">{q.data.items.map((e) => <li key={e.id} className="py-2">{e.name}<span className="ml-2 text-ink-soft">{e.date}</span></li>)}</ul>
      )}
    </Panel>
  );
}

function MySlots({ event }: { event: PtmEventView }) {
  const t = useTranslations('ptm');
  const f = useForms();
  const act = useSend();
  const q = useQuery({ queryKey: ['ptm-mine', event.id], queryFn: () => api<TeacherPtmView>(`/me/ptm-events/${event.id}`) });
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm font-semibold">{event.name}<span className="ml-2 font-normal text-ink-soft">{event.date}</span></span>
        <Button
          variant="secondary"
          onClick={() => f.show({
            title: t('publishFor', { name: event.name }), path: `/me/ptm-events/${event.id}/slots`,
            fields: [{ name: 'start', label: t('firstSlot'), type: 'time' }, { name: 'minutes', label: t('minutes'), type: 'number', value: '10' }, { name: 'count', label: t('howMany'), type: 'number', value: '6' }],
            body: (v) => ({ startsAt: `${event.date}T${v.start}:00+05:30`, minutes: Number(v.minutes), count: Number(v.count) }),
          })}
        >
          {t('publish')}
        </Button>
      </div>
      {f.ui}
      {q.data && q.data.slots.length > 0 && (
        <ul className="mt-2 divide-y divide-line text-sm">
          {q.data.slots.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                {when(s.startsAt)} to {when(s.endsAt)}
                <span className="ml-2 text-ink-soft">{s.student ? t('bookedBy', { student: s.student, guardian: s.guardian ?? '' }) : t('free')}</span>
                {s.notes && <span className="block text-ink-soft">{s.notes}</span>}
              </span>
              <span className="flex gap-2">
                {s.student && (
                  <Button
                    variant="secondary"
                    onClick={() => f.show({ title: t('notesFor', { student: s.student ?? '' }), path: `/me/ptm-slots/${s.id}/notes`, method: 'PUT', fields: [{ name: 'notes', label: t('notes'), type: 'textarea', value: s.notes ?? '' }], body: (v) => ({ notes: v.notes }) })}
                  >
                    {t('addNotes', { student: s.student })}
                  </Button>
                )}
                <Button variant="secondary" disabled={act.isPending} onClick={() => act.mutate({ path: `/me/ptm-slots/${s.id}/cancel` })}>{t('cancelSlot', { time: when(s.startsAt) })}</Button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** A teacher's meetings: publish free times, see who booked, cancel, and keep notes. */
export function PtmTeacher() {
  const t = useTranslations('ptm');
  const q = useQuery({ queryKey: ['ptm-upcoming'], queryFn: list<PtmEventView>('/me/ptm-events'), retry: false });
  if (!q.data || q.data.items.length === 0) return null;
  return (
    <Panel className="mt-6">
      <h2 className="text-lg font-semibold">{t('title')}</h2>
      <ul className="mt-2 divide-y divide-line">{q.data.items.map((e) => <MySlots key={e.id} event={e} />)}</ul>
    </Panel>
  );
}

/** A parent books one slot with each of their child's teachers. */
export function PtmBooking({ studentId }: { studentId: string }) {
  const t = useTranslations('ptm');
  const act = useSend();
  const [error, setError] = useState('');
  const q = useQuery({ queryKey: ['child-ptm', studentId], queryFn: list<ChildPtmEvent>(`/me/children/${studentId}/ptm`) });
  if (!q.data || q.data.items.length === 0) return null;
  return (
    <Panel>
      <h2 className="text-lg font-semibold">{t('meetTeachers')}</h2>
      {error && <p role="alert" className="mt-2 text-sm text-alarm">{error}</p>}
      {q.data.items.map((e) => (
        <div key={e.id} className="mt-3">
          <h3 className="text-sm font-semibold">{e.name}<span className="ml-2 font-normal text-ink-soft">{e.date}</span></h3>
          {e.teachers.map((tch) => (
            <div key={tch.employeeId} className="mt-2 text-sm">
              <div className="text-ink-soft">{tch.name}</div>
              <ul className="mt-1 flex flex-wrap gap-2">
                {tch.slots.map((s) => (
                  <li key={s.id}>
                    {s.mine ? (
                      <Button disabled={act.isPending} onClick={() => act.mutate({ path: `/me/ptm-slots/${s.id}/release` })}>{t('release', { time: when(s.startsAt), teacher: tch.name })}</Button>
                    ) : s.free ? (
                      <Button
                        variant="secondary" disabled={act.isPending}
                        onClick={() => { setError(''); act.mutate({ path: `/me/ptm-slots/${s.id}/book`, body: { studentId } }); }}
                      >
                        {t('book', { time: when(s.startsAt), teacher: tch.name })}
                      </Button>
                    ) : <span className="inline-flex min-h-10 items-center px-2 text-ink-soft">{when(s.startsAt)} {t('taken')}</span>}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ))}
    </Panel>
  );
}
