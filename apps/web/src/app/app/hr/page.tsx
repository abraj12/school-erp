'use client';
import type { DepartmentView, DutyView, EmployeeView, JobApplicationView, JobOpeningView, LeaveTypeView, Page, RegularisationView, StaffAttendanceRow, StaffDocumentView, StaffHoursView, StaffLeaveView } from '@erp/contracts';
import { dutyKinds, staffAttendanceStatuses } from '@erp/contracts';
import { useState } from 'react';
import { DocumentsPanel } from '@/components/documents';
import { CandidateDialog } from '@/components/recruitment';
import { Field, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { TablePanel } from '@/components/table';
import { Button, LoadError, Loading, PageTitle } from '@/components/ui';
import { list, useCan, dateTime, inIndia } from '@/lib/learning';
import { useForms, opts } from '@/components/ops';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

function Attendance({ f }: { f: ReturnType<typeof useForms> }) {
  const t = useTranslations('ops');
  const [date, setDate] = useState(today());
  const rows = useQuery({ queryKey: ['staff-attendance', date], queryFn: list<StaffAttendanceRow>(`/staff-attendance?date=${date}`) });
  const locks = useQuery({ queryKey: ['staff-month-locks'], queryFn: list<{ month: string }>('/staff-month-locks') });
  const hours = useQuery({ queryKey: ['staff-hours'], queryFn: () => api<StaffHoursView>('/staff-hours') });
  const fixes = useQuery({ queryKey: ['staff-regularisations'], queryFn: list<RegularisationView>('/staff-regularisations') });
  const error = rows.error ?? locks.error ?? fixes.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (!rows.data || !locks.data || !fixes.data || !hours.data) return <Loading />;
  const clock = new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });
  const at = (iso: string | null) => (iso ? clock.format(new Date(iso)) : '');
  return (
    <>
      <div className="max-w-56"><Field label={t('day')} type="date" value={date} max={today()} onChange={(e) => e.target.value && setDate(e.target.value)} /></div>
      <TablePanel
        title={t('staffAttendance')}
        action={<Button variant="secondary" onClick={() => f.show({
          title: t('workingHours'), path: '/staff-hours', method: 'PUT',
          fields: [{ name: 'startsAt', label: t('dayStartsAt'), type: 'time', value: hours.data!.startsAt }, { name: 'grace', label: t('graceMinutes'), type: 'number', value: String(hours.data!.graceMinutes) }],
          body: (v) => ({ startsAt: v.startsAt, graceMinutes: Number(v.grace) }),
        })}>{t('workingHours')}</Button>}
        head={[t('name'), t('status'), t('arrived'), t('left')]}
        empty={t('noStaff')}
        rows={rows.data.items.map((r) => ({ key: r.employeeId, cells: [r.name,
          <select key="s" aria-label={t('attendanceFor', { name: r.name })} className="min-h-10 rounded-control border border-[#8495a6] bg-paper px-2 text-sm" value={r.status ?? ''} onChange={(e) => e.target.value && f.act('/staff-attendance', { date, records: [{ employeeId: r.employeeId, status: e.target.value }] }, 'PUT')}>
            <option value="">{t('notRecorded')}</option>
            {staffAttendanceStatuses.map((s) => <option key={s} value={s}>{t(s)}</option>)}
          </select>,
          r.firstIn ? <span key="in">{at(r.firstIn)}{r.late && <span className="ml-2 font-semibold text-alarm">{t('late')}</span>}</span> : '',
          at(r.lastOut),
        ] }))}
      />
      {fixes.data.items.length > 0 && (
        <TablePanel
          title={t('corrections')}
          head={[t('name'), t('date'), t('shouldBe'), t('reason'), t('actions')]}
          empty=""
          rows={fixes.data.items.map((r) => ({ key: r.id, cells: [r.employee, r.date, t(r.requested), r.reason,
            <span key="a" className="flex gap-2">
              <Button variant="secondary" onClick={() => f.act(`/staff-regularisations/${r.id}/decision`, { approve: true })}>{t('approve')}</Button>
              <Button variant="secondary" onClick={() => f.act(`/staff-regularisations/${r.id}/decision`, { approve: false })}>{t('refuse')}</Button>
            </span>,
          ] }))}
        />
      )}
      <TablePanel
        title={t('lockedMonths')}
        action={<Button variant="secondary" onClick={() => f.show({ title: t('lockMonth'), path: '/staff-month-locks', fields: [{ name: 'month', label: t('month'), type: 'month' }], body: (v) => ({ month: v.month }) })}>{t('lockMonth')}</Button>}
        head={[t('month')]}
        empty={t('noLocks')}
        rows={locks.data.items.map((l) => ({ key: l.month, cells: [l.month] }))}
      />
    </>
  );
}

function Leave({ f }: { f: ReturnType<typeof useForms> }) {
  const t = useTranslations('ops');
  const pending = useQuery({ queryKey: ['staff-leave-requests'], queryFn: list<StaffLeaveView>('/staff-leave-requests') });
  const types = useQuery({ queryKey: ['leave-types'], queryFn: list<LeaveTypeView>('/leave-types') });
  if (!pending.data || !types.data) return <Loading />;
  return (
    <>
      <TablePanel
        title={t('leaveToDecide')}
        head={[t('name'), t('leaveType'), t('firstDay'), t('lastDay'), t('days'), t('reason'), t('actions')]}
        empty={t('noLeaveToDecide')}
        rows={pending.data.items.map((r) => ({ key: r.id, cells: [r.employee, r.type, r.fromDate, r.toDate, r.days, r.reason,
          <span key="a" className="flex gap-2">
            <Button variant="secondary" onClick={() => f.act(`/staff-leave-requests/${r.id}/decision`, { approve: true })}>{t('approve')}</Button>
            <Button variant="secondary" onClick={() => f.act(`/staff-leave-requests/${r.id}/decision`, { approve: false })}>{t('refuse')}</Button>
          </span>,
        ] }))}
      />
      <TablePanel
        title={t('leaveTypes')}
        action={<><Button variant="secondary" onClick={() => f.show({
          title: t('addLeaveType'), path: '/leave-types',
          fields: [{ name: 'code', label: t('code') }, { name: 'name', label: t('name') }, { name: 'quota', label: t('daysAYear'), type: 'number' }, { name: 'accrual', label: t('accrual'), options: [{ value: 'YEARLY', label: t('YEARLY') }, { value: 'MONTHLY', label: t('MONTHLY') }] }, { name: 'carry', label: t('carryMax'), type: 'number', value: '0' }, { name: 'paid', label: t('paidLeave'), type: 'checkbox', value: 'on' }],
          body: (v) => ({ code: v.code, name: v.name, annualQuota: Number(v.quota), accrual: v.accrual, carryForwardMax: Number(v.carry || 0), paid: v.paid === 'on' }),
        })}>{t('addLeaveType')}</Button>
          <Button variant="secondary" onClick={() => f.show({
            title: t('carryTitle'), path: '/leave/carry-forward',
            fields: [{ name: 'year', label: t('carryFrom'), type: 'number', value: String(new Date().getFullYear()) }],
            body: (v) => ({ fromYear: v.year }),
          })}>{t('carryNow')}</Button></>}
        head={[t('code'), t('name'), t('daysAYear'), t('paid'), t('accrual'), t('carry')]}
        empty={t('noLeaveTypes')}
        rows={types.data.items.map((x) => ({ key: x.id, cells: [x.code, x.name, x.annualQuota, x.paid ? t('yes') : t('no'), t(x.accrual), x.carryForwardMax] }))}
      />
    </>
  );
}

function Roster({ f }: { f: ReturnType<typeof useForms> }) {
  const t = useTranslations('ops');
  const duties = useQuery({ queryKey: ['duties'], queryFn: list<DutyView>('/duties') });
  const staff = useQuery({ queryKey: ['employees'], queryFn: list<EmployeeView>('/employees') });
  if (!duties.data || !staff.data) return <Loading />;
  const people = staff.data.items.filter((e) => e.status !== 'EXITED').map((e) => ({ value: e.id, label: [e.firstName, e.lastName].filter(Boolean).join(' ') }));
  return (
    <TablePanel
      title={t('dutyRoster')}
      action={<Button variant="secondary" onClick={() => f.show({
        title: t('addDuty'), path: '/duties',
        fields: [{ name: 'who', label: t('name'), options: people }, { name: 'duty', label: t('duty'), options: dutyKinds.map((k) => ({ value: k, label: t(k) })) }, { name: 'from', label: t('starts'), type: 'datetime-local' }, { name: 'to', label: t('ends'), type: 'datetime-local' }, { name: 'place', label: t('place'), optional: true }],
        body: (v) => ({ employeeId: v.who, duty: v.duty, startsAt: inIndia(v.from!), endsAt: inIndia(v.to!), ...(v.place ? { location: v.place } : {}) }),
      })}>{t('addDuty')}</Button>}
      head={[t('name'), t('duty'), t('starts'), t('place')]}
      empty={t('noDutiesPlanned')}
      rows={duties.data.items.map((d) => ({ key: d.id, cells: [d.employee, t(d.duty), dateTime.format(new Date(d.startsAt)), d.location ?? ''] }))}
    />
  );
}

function Hiring({ f }: { f: ReturnType<typeof useForms> }) {
  const t = useTranslations('ops');
  const openings = useQuery({ queryKey: ['job-openings'], queryFn: list<JobOpeningView>('/job-openings') });
  const applications = useQuery({ queryKey: ['job-applications'], queryFn: list<JobApplicationView>('/job-applications'),
    // The virus check on a CV runs in the background.
    refetchInterval: (q) => (q.state.data?.items.some((x) => x.resume?.scan === 'PENDING') ? 3000 : false) });
  const [candidate, setCandidate] = useState<string | null>(null);
  const departments = useQuery({ queryKey: ['departments'], queryFn: () => api<Page<DepartmentView>>('/departments') });
  const expiring = useQuery({ queryKey: ['staff-documents-expiring'], queryFn: list<StaffDocumentView>('/staff-documents/expiring') });
  if (!openings.data || !applications.data || !departments.data || !expiring.data) return <Loading />;
  const move = (id: string, to: string, label: string) => <Button key={to} variant="secondary" onClick={() => f.act(`/job-applications/${id}/transitions`, { to })}>{label}</Button>;
  const open = openings.data.items.filter((o) => o.status === 'OPEN');
  return (
    <>
      <TablePanel
        title={t('vacancies')}
        action={departments.data.items.length > 0 && <Button variant="secondary" onClick={() => f.show({
          title: t('addVacancy'), path: '/job-openings',
          fields: [{ name: 'title', label: t('jobTitle') }, { name: 'dept', label: t('department'), options: opts(departments.data!.items) }, { name: 'positions', label: t('positions'), type: 'number', value: '1' }, { name: 'description', label: t('description') }],
          body: (v) => ({ title: v.title, departmentId: v.dept, positions: Number(v.positions), description: v.description }),
        })}>{t('addVacancy')}</Button>}
        head={[t('jobTitle'), t('department'), t('positions'), t('status')]}
        empty={t('noVacancies')}
        rows={openings.data.items.map((o) => ({ key: o.id, cells: [o.title, o.department, o.positions, t(o.status)] }))}
      />
      <TablePanel
        title={t('candidates')}
        action={open.length > 0 && <Button variant="secondary" onClick={() => f.show({
          title: t('addCandidate'), path: '/job-applications',
          fields: [{ name: 'opening', label: t('vacancy'), options: open.map((o) => ({ value: o.id, label: o.title })) }, { name: 'first', label: t('firstName') }, { name: 'last', label: t('lastName'), optional: true }, { name: 'email', label: t('email'), optional: true }],
          body: (v) => ({ openingId: v.opening, firstName: v.first, ...(v.last ? { lastName: v.last } : {}), ...(v.email ? { email: v.email } : {}) }),
        })}>{t('addCandidate')}</Button>}
        head={[t('name'), t('vacancy'), t('status'), t('actions')]}
        empty={t('noCandidates')}
        rows={applications.data.items.map((a) => ({ key: a.id, cells: [a.name, a.opening, t(a.status),
          <span key="a" className="flex flex-wrap gap-2">
            <Button variant="secondary" aria-label={t('detailsOf', { name: a.name })} onClick={() => setCandidate(a.id)}>{t('details')}</Button>
            {a.status === 'RECEIVED' && move(a.id, 'SHORTLISTED', t('shortlist'))}
            {a.status === 'SHORTLISTED' && move(a.id, 'INTERVIEW', t('toInterview'))}
            {(a.status === 'INTERVIEW' || a.status === 'DEMO') && <Button variant="secondary" onClick={() => f.act(`/job-applications/${a.id}/offer`)}>{t('proposeOffer')}</Button>}
            {a.status === 'OFFERED' && move(a.id, 'ACCEPTED', t('theyAccepted'))}
            {a.status === 'ACCEPTED' && (!a.policeVerified || !a.qualificationsVerified) && <Button variant="secondary" onClick={() => f.act(`/job-applications/${a.id}/checks`, { policeVerified: true, qualificationsVerified: true }, 'PUT')}>{t('checksDone')}</Button>}
            {a.status === 'ACCEPTED' && a.policeVerified && a.qualificationsVerified && <Button variant="secondary" onClick={() => f.show({
              title: t('hireTitle', { name: a.name }), path: `/job-applications/${a.id}/hire`, submit: t('hire'),
              fields: [{ name: 'designation', label: t('designation') }, { name: 'category', label: t('category'), options: (['TEACHING', 'NON_TEACHING', 'SUPPORT'] as const).map((k) => ({ value: k, label: t(k) })) }, { name: 'employment', label: t('employment'), options: (['PERMANENT', 'PROBATION', 'CONTRACT', 'PART_TIME'] as const).map((k) => ({ value: k, label: t(k) })) }, { name: 'joined', label: t('joiningDate'), type: 'date' }],
              body: (v) => ({ designation: v.designation, category: v.category, employment: v.employment, joinedOn: v.joined }),
            })}>{t('hire')}</Button>}
          </span>,
        ] }))}
      />
      <CandidateDialog application={applications.data.items.find((a) => a.id === candidate) ?? null} onClose={() => setCandidate(null)} />
      {expiring.data.items.length > 0 && (
        <TablePanel
          title={t('documentsExpiring')}
          head={[t('name'), t('document'), t('expires')]}
          empty=""
          rows={expiring.data.items.map((d) => ({ key: d.id, cells: [d.employee, d.kind, d.expiresOn ?? ''] }))}
        />
      )}
    </>
  );
}

function StaffDocuments() {
  const t = useTranslations('documents');
  const [id, setId] = useState('');
  const staff = useQuery({ queryKey: ['employees'], queryFn: list<EmployeeView>('/employees') });
  if (staff.error) return <LoadError error={staff.error} retry={() => void staff.refetch()} />;
  if (!staff.data) return <Loading />;
  return (
    <section aria-labelledby="staff-documents" className="flex flex-col gap-3">
      <h2 id="staff-documents" className="text-lg font-semibold">{t('staffTitle')}</h2>
      <div className="max-w-80">
        <Select label={t('staffFor')} value={id} onChange={(e) => setId(e.target.value)}>
          <option value="">{t('choose')}</option>
          {staff.data.items.map((e) => (
            <option key={e.id} value={e.id}>{[e.firstName, e.lastName].filter(Boolean).join(' ')}</option>
          ))}
        </Select>
      </div>
      {id && <DocumentsPanel key={id} path={`/employees/${id}/documents`} decisionPath={(doc) => `/staff-documents/${doc}/decision`} classification="RESTRICTED" canManage />}
    </section>
  );
}

export default function HrPage() {
  const t = useTranslations('ops');
  const can = useCan();
  const f = useForms();
  return (
    <>
      <PageTitle>{t('hr')}</PageTitle>
      <div className="flex flex-col gap-6">
        {can('staff_attendance.manage') && <Attendance f={f} />}
        {can('staff_leave.manage') && <Leave f={f} />}
        {can('duties.manage') && <Roster f={f} />}
        {can('recruitment.manage') && <Hiring f={f} />}
        {can('staff_documents.manage') && can('employees.read') && <StaffDocuments />}
      </div>
      {f.ui}
    </>
  );
}
