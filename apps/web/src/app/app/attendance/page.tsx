'use client';
import type { AttendanceBoardRow, AttendanceSectionView, AttendanceStatus, Page, RegisterView } from '@erp/contracts';
import { attendanceStatuses } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { LowAttendance, MonthlyRegister } from '@/components/attendance-reports';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/me';

const todayInIndia = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

type Student = RegisterView['students'][number];

function Register({ register, canMark, canCorrect, onBack }: { register: RegisterView; canMark: boolean; canCorrect: boolean; onBack: () => void }) {
  const t = useTranslations('attendance');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const [current, setCurrent] = useState(register);
  const [correcting, setCorrecting] = useState<Student | null>(null);
  const correct = useMutation({
    mutationFn: async (f: FormData) => {
      await api(`/attendance/records/${correcting!.recordId}/corrections`, { method: 'POST', body: { status: f.get('status'), reason: f.get('reason') } });
      return api<RegisterView>(`/attendance/registers/${current.id}`);
    },
    onSuccess: (r) => {
      setCurrent(r);
      setMarks(Object.fromEntries(r.students.map((s) => [s.enrollmentId, s.status ?? 'PRESENT'])));
      setCorrecting(null);
    },
  });
  // "All present, change the exceptions": unmarked students start as present on screen only.
  const [marks, setMarks] = useState<Record<string, AttendanceStatus>>(() =>
    Object.fromEntries(register.students.map((s) => [s.enrollmentId, s.status ?? (s.onLeave ? 'ON_LEAVE' : 'PRESENT')])),
  );
  const save = useMutation({
    mutationFn: async () => {
      const path = `/attendance/registers/${current.id}`;
      const saved = await api<RegisterView>(`${path}/records`, {
        method: 'PUT',
        body: { records: current.students.map((s) => ({ enrollmentId: s.enrollmentId, status: marks[s.enrollmentId] })) },
      });
      return saved.status === 'OPEN' ? api<RegisterView>(`${path}/submit`, { method: 'POST' }) : saved;
    },
    onSuccess: async (r) => {
      setCurrent(r);
      await qc.invalidateQueries({ queryKey: ['attendance-sections'] });
    },
  });
  const editable = canMark && current.status !== 'LOCKED';
  return (
    <>
      <PageTitle help={editable ? t('help') : undefined} action={<Button variant="secondary" onClick={onBack}>{t('back')}</Button>}>
        {current.class} {current.section}, {current.date}
      </PageTitle>
      <Panel>
        <p className="mb-3 text-sm font-semibold">{t(current.status)}</p>
        {current.students.length === 0 ? (
          <p className="text-sm text-ink-soft">{t('noStudents')}</p>
        ) : (
          <ul className="divide-y divide-line">
            {current.students.map((s) => {
              const name = [s.firstName, s.lastName].filter(Boolean).join(' ');
              return (
                <li key={s.enrollmentId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="text-sm">
                    {name} <span className="text-ink-soft">{s.admissionNo}</span>
                    {s.onLeave && <span className="ml-2 rounded-control bg-bell px-1.5 text-xs text-ink">{t('onLeave')}</span>}
                  </span>
                  {canCorrect && current.status === 'LOCKED' && s.recordId && (
                    <Button variant="secondary" onClick={() => { correct.reset(); setCorrecting(s); }}>{t('correct', { name })}</Button>
                  )}
                  <select
                    aria-label={t('statusFor', { name })}
                    className="min-h-11 rounded-control border border-[#8495a6] bg-paper px-3 text-base"
                    value={marks[s.enrollmentId]}
                    disabled={!editable}
                    onChange={(e) => setMarks({ ...marks, [s.enrollmentId]: e.target.value as AttendanceStatus })}
                  >
                    {attendanceStatuses.map((x) => (
                      <option key={x} value={x}>{t(x)}</option>
                    ))}
                  </select>
                </li>
              );
            })}
          </ul>
        )}
        <div className="mt-4 flex flex-col items-start gap-3">
          <FormError error={save.error} />
          {editable && current.students.length > 0 && (
            <Button onClick={() => save.mutate()} disabled={save.isPending}>
              {t(current.status === 'OPEN' ? 'submit' : 'save')}
            </Button>
          )}
          <p role="status" className="text-sm text-board">{save.isSuccess ? t('saved') : ''}</p>
        </div>
      </Panel>
      <Dialog title={correcting ? t('correctTitle', { name: correcting.firstName }) : ''} open={correcting !== null} onClose={() => setCorrecting(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); correct.mutate(new FormData(e.currentTarget)); }}>
          <Select label={t('newStatus')} name="status" defaultValue={correcting?.status ?? 'PRESENT'}>
            {attendanceStatuses.map((x) => <option key={x} value={x}>{t(x)}</option>)}
          </Select>
          <Field label={t('reason')} name="reason" required minLength={3} />
          <FormError error={correct.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setCorrecting(null)}>{c('cancel')}</Button>
            <Button type="submit" disabled={correct.isPending}>{t('saveCorrection')}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

function Board({ date }: { date: string }) {
  const t = useTranslations('attendance');
  const q = useQuery({ queryKey: ['attendance-board', date], enabled: date !== '', queryFn: () => api<Page<AttendanceBoardRow>>(`/attendance/board?date=${date}`) });
  if (q.error || !q.data) return null;
  return (
    <div className="mt-6">
      <TablePanel
        title={t('board')}
        head={[t('title'), t('enrolled'), t('state'), t('absentCount')]}
        empty={t('boardEmpty')}
        rows={q.data.items.map((r) => ({ key: r.sectionId, cells: [`${r.class} ${r.section}`, r.enrolled, t(r.state), r.absent] }))}
      />
    </div>
  );
}

export default function AttendancePage() {
  const t = useTranslations('attendance');
  const me = useMe();
  const canMark = me.data?.permissions.includes('attendance.mark') ?? false;
  const canCorrect = me.data?.permissions.includes('attendance.correct') ?? false;
  // The school-wide board needs attendance.read for every section, which teachers do not have.
  const schoolWide = me.data?.permissions.includes('employees.read') ?? false;
  const [date, setDate] = useState(todayInIndia);
  const [register, setRegister] = useState<RegisterView | null>(null);
  const sections = useQuery({
    queryKey: ['attendance-sections', date],
    enabled: date !== '',
    queryFn: () => api<Page<AttendanceSectionView>>(`/attendance/sections?date=${date}`),
  });
  const open = useMutation({
    mutationFn: (s: AttendanceSectionView) =>
      canMark
        ? api<RegisterView>('/attendance/registers', { method: 'POST', body: { sectionId: s.id, date } })
        : api<RegisterView>(`/attendance/registers/${s.register!.id}`),
    onSuccess: setRegister,
  });

  if (register) return <Register key={register.id} register={register} canMark={canMark} canCorrect={canCorrect} onBack={() => setRegister(null)} />;
  return (
    <>
      <PageTitle>{t('title')}</PageTitle>
      <div className="mb-4 max-w-xs">
        <Field label={t('date')} type="date" value={date} max={todayInIndia()} onChange={(e) => setDate(e.target.value)} />
      </div>
      <FormError error={open.error} />
      {sections.error ? (
        <LoadError error={sections.error} retry={() => void sections.refetch()} />
      ) : !sections.data ? (
        <Loading />
      ) : (
        <Panel>
          {sections.data.items.length === 0 ? (
            <p className="text-sm text-ink-soft">{t('none')}</p>
          ) : (
            <ul className="divide-y divide-line">
              {sections.data.items.map((s) => {
                const section = `${s.class} ${s.section}`;
                return (
                  <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                    <span>
                      <span className="font-semibold">{section}</span>
                      <span className="ml-3 text-ink-soft">{t(s.register?.status ?? 'notTaken')}</span>
                    </span>
                    {(canMark || s.register) && (
                      <Button variant="secondary" disabled={open.isPending} onClick={() => open.mutate(s)}>
                        {t(canMark && s.register?.status !== 'LOCKED' ? 'take' : 'view', { section })}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      )}
      {schoolWide && <Board date={date} />}
      <MonthlyRegister date={date} />
      {schoolWide && <LowAttendance />}
    </>
  );
}
