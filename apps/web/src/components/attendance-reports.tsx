'use client';
import type { AttendanceSectionView, LowAttendanceRow, MonthlyRegisterView, Page } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Field, Loading, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { list, useYear } from '@/lib/learning';

const thisMonth = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const mark: Record<string, string> = { PRESENT: 'P', ABSENT: 'A', LATE: 'L', HALF_DAY: 'H', ON_LEAVE: 'OL', EXCUSED: 'E' };

/** Students against the days of one month, for a section the viewer can see. */
export function MonthlyRegister({ date }: { date: string }) {
  const t = useTranslations('attendanceReports');
  const sections = useQuery({ queryKey: ['attendance-sections', date], queryFn: () => api<Page<AttendanceSectionView>>(`/attendance/sections?date=${date}`) });
  const [chosen, setChosen] = useState('');
  const [month, setMonth] = useState(thisMonth);
  const sectionId = chosen || sections.data?.items[0]?.id || '';
  const view = useQuery({
    queryKey: ['attendance-monthly', sectionId, month],
    enabled: sectionId !== '' && month !== '',
    queryFn: () => api<MonthlyRegisterView>(`/attendance/monthly?sectionId=${sectionId}&month=${month}`),
  });
  if (!sections.data || sections.data.items.length === 0) return null;
  return (
    <Panel className="mt-6">
      <h2 className="mb-3 text-lg font-semibold">{t('monthly')}</h2>
      <div className="mb-4 flex flex-wrap gap-4">
        <Select label={t('section')} value={sectionId} onChange={(e) => setChosen(e.target.value)}>
          {sections.data.items.map((s) => <option key={s.id} value={s.id}>{s.class} {s.section}</option>)}
        </Select>
        <Field label={t('month')} type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
      </div>
      {!view.data ? <Loading /> : view.data.dates.length === 0 ? <p className="text-sm text-ink-soft">{t('noDays')}</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">{t('caption', { section: `${view.data.class} ${view.data.section}`, month })}</caption>
            <thead>
              <tr>
                <th scope="col" className="py-1 pr-3">{t('student')}</th>
                {view.data.dates.map((d) => <th key={d} scope="col" className="px-1 text-center">{d.slice(8)}</th>)}
                <th scope="col" className="px-2">{t('present')}</th><th scope="col" className="px-2">{t('absent')}</th><th scope="col" className="px-2">{t('percent')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {view.data.rows.map((r) => (
                <tr key={r.enrollmentId}>
                  <th scope="row" className="whitespace-nowrap py-1 pr-3 font-normal">{[r.firstName, r.lastName].filter(Boolean).join(' ')}</th>
                  {view.data.dates.map((d) => {
                    const s = r.days[d];
                    return <td key={d} className={`px-1 text-center ${s === 'ABSENT' ? 'font-semibold text-alarm' : ''}`} title={s ? t(s) : t('notTaken')}>{s ? mark[s] : '·'}</td>;
                  })}
                  <td className="px-2">{r.present}</td><td className="px-2">{r.absent}</td><td className="px-2">{r.percent === null ? '' : `${r.percent}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-ink-soft">{t('legend')}</p>
        </div>
      )}
    </Panel>
  );
}

/** Students whose attendance so far this year is under a chosen percentage. */
export function LowAttendance() {
  const t = useTranslations('attendanceReports');
  const { yearId } = useYear();
  const [below, setBelow] = useState('75');
  const q = useQuery({
    queryKey: ['attendance-low', yearId, below],
    enabled: yearId !== '' && Number(below) >= 1 && Number(below) <= 100,
    queryFn: list<LowAttendanceRow>(`/attendance/low?academicYearId=${yearId}&below=${below}`),
  });
  return (
    <Panel className="mt-6">
      <h2 className="mb-3 text-lg font-semibold">{t('low')}</h2>
      <div className="mb-4 max-w-xs"><Field label={t('below')} type="number" min={1} max={100} value={below} onChange={(e) => setBelow(e.target.value)} /></div>
      {!q.data ? <Loading /> : q.data.items.length === 0 ? <p className="text-sm text-ink-soft">{t('nobody')}</p> : (
        <table className="w-full text-left text-sm">
          <thead><tr><th scope="col" className="py-1">{t('student')}</th><th scope="col">{t('section')}</th><th scope="col">{t('daysAbsent')}</th><th scope="col">{t('percent')}</th></tr></thead>
          <tbody className="divide-y divide-line">
            {q.data.items.map((r) => (
              <tr key={r.studentId}><td className="py-2">{[r.firstName, r.lastName].filter(Boolean).join(' ')} <span className="text-ink-soft">{r.admissionNo}</span></td><td>{r.class} {r.section}</td><td>{r.absent} / {r.workingDays}</td><td>{r.percent}%</td></tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}
