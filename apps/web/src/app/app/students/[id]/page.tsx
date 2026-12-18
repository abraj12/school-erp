'use client';
import { StudentSignIn } from '@/components/student-account';
import type { AcademicYearView, AttendanceHistoryView, LeaveRequestView, Page, SectionView, StudentView } from '@erp/contracts';
import { genders, guardianRelations, studentDocumentKinds, studentStatuses } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { DocumentsPanel } from '@/components/documents';
import { FamilyPanel } from '@/components/finance-extra';
import { StudentPhoto } from '@/components/student-photo';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/me';

type Open = 'allocate' | 'section' | 'status' | 'guardian' | 'leave' | 'edit' | 'editGuardian';

function AttendancePanel({ studentId, academicYearId, year }: { studentId: string; academicYearId: string; year: string }) {
  const t = useTranslations('students');
  const a = useTranslations('attendance');
  const q = useQuery({
    queryKey: ['student-attendance', studentId, academicYearId],
    queryFn: () => api<AttendanceHistoryView>(`/students/${studentId}/attendance?academicYearId=${academicYearId}`),
  });
  if (q.error || !q.data) return null;
  const { percent, workingDays, unrecordedDays, counts } = q.data;
  return (
    <Panel>
      <h2 className="mb-3 text-lg font-semibold">{t('attendance')}, {year}</h2>
      {percent === null ? (
        <p className="text-sm text-ink-soft">{t('noAttendance')}</p>
      ) : (
        <div className="flex flex-col gap-2 text-sm">
          <p className="font-semibold">{t('percent', { percent, days: workingDays })}</p>
          <dl className="flex flex-wrap gap-x-6 gap-y-1">
            {(Object.keys(counts) as (keyof typeof counts)[]).filter((k) => counts[k] > 0).map((k) => (
              <div key={k} className="flex gap-1"><dt>{a(k)}</dt><dd className="font-semibold">{counts[k]}</dd></div>
            ))}
          </dl>
          {unrecordedDays > 0 && <p className="text-ink-soft">{t('unrecorded', { count: unrecordedDays })}</p>}
        </div>
      )}
    </Panel>
  );
}

function useOpenSections(enabled: boolean) {
  return useQuery({
    queryKey: ['open-sections'],
    enabled,
    queryFn: async () => {
      const years = await api<Page<AcademicYearView>>('/academic-years');
      const open = years.items.filter((y) => y.status !== 'CLOSED');
      const lists = await Promise.all(open.map((y) => api<Page<SectionView>>(`/sections?academicYearId=${y.id}`)));
      return lists.flatMap((l) => l.items);
    },
  });
}

export default function StudentPage() {
  const { id } = useParams<{ id: string }>();
  const t = useTranslations('students');
  const a = useTranslations('academics');
  const c = useTranslations('common');
  const d = useTranslations('documents');
  const qc = useQueryClient();
  const me = useMe();
  const can = (p: string) => me.data?.permissions.includes(p) ?? false;
  const [open, setOpen] = useState<Open | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  const student = useQuery({ queryKey: ['student', id], queryFn: () => api<StudentView>(`/students/${id}`) });
  const sections = useOpenSections(open === 'allocate' || open === 'section');
  const leave = useQuery({
    queryKey: ['leave-requests', id],
    enabled: can('student_leave.read'),
    queryFn: () => api<Page<LeaveRequestView>>(`/students/${id}/leave-requests`),
  });
  const invite = useMutation({
    mutationFn: (guardianId: string) => api(`/students/${id}/guardians/${guardianId}/invite`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries(),
  });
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
    const text = (k: string) => String(f.get(k) ?? '').trim();
    const overrideReason = text('overrideReason') || undefined;
    /** Only what was actually changed is sent. An emptied optional field is sent as null, which clears it. */
    const changes = (before: object) =>
      Object.fromEntries(
        Object.entries(before).flatMap(([k, was]): [string, string | boolean | null][] => {
          if (typeof was === 'boolean') return f.has(k) === was ? [] : [[k, f.has(k)]];
          if (!f.has(k)) return [];
          const now = text(k) || null;
          return now === was ? [] : [[k, now]];
        }),
      );
    switch (open) {
      case 'edit': {
        if (!student.data) return;
        const { firstName, lastName, dateOfBirth, gender } = student.data;
        return act.mutate({ path: `/students/${id}`, method: 'PATCH', body: changes({ firstName, lastName, dateOfBirth, gender }) });
      }
      case 'editGuardian': {
        const g = student.data?.guardians?.find((x) => x.guardianId === editingId);
        if (!g) return;
        const { firstName, lastName, phone, email, relation, isPrimary, pickupAllowed, isFeePayer } = g;
        return act.mutate({ path: `/students/${id}/guardians/${g.guardianId}`, method: 'PATCH', body: changes({ firstName, lastName, phone, email, relation, isPrimary, pickupAllowed, isFeePayer }) });
      }
      case 'allocate':
        return act.mutate({ path: '/sections/allocations', body: { sectionId: text('sectionId'), studentIds: [id], joinedOn: text('date'), overrideReason } });
      case 'section':
        return act.mutate({ path: `/students/${id}/section-change`, body: { sectionId: text('sectionId'), effectiveOn: text('date'), reason: text('reason'), overrideReason } });
      case 'status':
        return act.mutate({ path: `/students/${id}/status-changes`, body: { to: text('to'), effectiveOn: text('date'), reason: text('reason'), overrideClearance: f.has('overrideClearance') } });
      case 'leave':
        return act.mutate({ path: `/students/${id}/leave-requests`, body: { from: text('from'), to: text('to'), reason: text('reason') } });
      case 'guardian':
        return act.mutate({
          path: `/students/${id}/guardians`,
          body: {
            firstName: text('firstName'),
            lastName: text('lastName') || undefined,
            phone: text('phone') || undefined,
            email: text('email') || undefined,
            relation: text('relation'),
            isPrimary: f.has('isPrimary'),
            pickupAllowed: f.has('pickupAllowed'),
            isFeePayer: f.has('isFeePayer'),
          },
        });
    }
  };

  if (student.error) return <LoadError error={student.error} retry={() => void student.refetch()} />;
  if (!student.data) return <Loading />;
  const s = student.data;
  const current = s.enrollments.find((e) => e.status === 'ACTIVE');
  const editing = s.guardians?.find((g) => g.guardianId === editingId);
  const titles: Record<Open, string> = {
    allocate: t('allocate'),
    section: t('changeSection'),
    status: t('changeStatus'),
    guardian: t('addGuardian'),
    leave: t('addLeave'),
    edit: t('editStudent'),
    editGuardian: t('editGuardian'),
  };

  return (
    <>
      <PageTitle
        help={`${s.admissionNo}, ${t(s.status)}`}
        action={
          <span className="flex flex-wrap gap-2">
            {can('students.update') && <Button variant="secondary" onClick={() => show('edit')}>{t('editStudent')}</Button>}
            {can('students.status.change') && <Button variant="secondary" onClick={() => show('status')}>{t('changeStatus')}</Button>}
          </span>
        }
      >
        {[s.firstName, s.lastName].filter(Boolean).join(' ')}
      </PageTitle>
      {!open && <FormError error={act.error} />}
      <div className="flex flex-col gap-6">
        <StudentPhoto studentId={id} name={[s.firstName, s.lastName].filter(Boolean).join(' ')} canManage={can('students.update')} />
        <Panel>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">{t('enrolments')}</h2>
            {s.status === 'ACTIVE' && !current && can('enrollments.create') && (
              <Button onClick={() => show('allocate')}>{t('allocate')}</Button>
            )}
            {current && can('enrollments.section_change') && (
              <Button variant="secondary" onClick={() => show('section')}>{t('changeSection')}</Button>
            )}
          </div>
          {s.enrollments.length === 0 ? (
            <p className="text-sm text-ink-soft">{t('noEnrolments')}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-line">
                  <tr>
                    {(['year', 'classSection', 'rollNo', 'status', 'from', 'to'] as const).map((k) => (
                      <th key={k} scope="col" className="px-2 py-2 font-semibold">{t(k)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {s.enrollments.map((e) => (
                    <tr key={e.id} className="border-b border-line last:border-0">
                      <td className="px-2 py-2">{e.year}</td>
                      <td className="px-2 py-2">{e.class} {e.section}</td>
                      <td className="px-2 py-2">{e.rollNo}</td>
                      <td className="px-2 py-2">{t(`e_${e.status}`)}</td>
                      <td className="px-2 py-2">{e.joinedOn}</td>
                      <td className="px-2 py-2">{e.leftOn}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        {s.guardians && (
          <Panel>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-semibold">{t('guardians')}</h2>
              {can('guardians.manage') && <Button onClick={() => show('guardian')}>{t('addGuardian')}</Button>}
            </div>
            <FormError error={invite.error} />
            <p role="status" className="text-sm text-board">{invite.isSuccess ? t('invited') : ''}</p>
            {s.guardians.length === 0 ? (
              <p className="text-sm text-ink-soft">{t('noGuardians')}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-line">
                    <tr>
                      <th scope="col" className="px-2 py-2 font-semibold">{t('name')}</th>
                      <th scope="col" className="px-2 py-2 font-semibold">{t('relation')}</th>
                      <th scope="col" className="px-2 py-2 font-semibold">{t('contact')}</th>
                      <th scope="col" className="px-2 py-2 font-semibold">{c('actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.guardians.map((g) => {
                      const name = [g.firstName, g.lastName].filter(Boolean).join(' ');
                      return (
                        <tr key={g.guardianId} className="border-b border-line last:border-0">
                          <td className="px-2 py-2">{name}</td>
                          <td className="px-2 py-2">{t(g.relation)}{g.isPrimary ? `, ${t('isPrimary').toLowerCase()}` : ''}</td>
                          <td className="px-2 py-2">{[g.phone, g.email].filter(Boolean).join(', ')}</td>
                          <td className="px-2 py-2">
                            {can('guardians.manage') && (
                              <span className="flex flex-col items-start gap-1">
                                <button
                                  type="button"
                                  className="text-board underline"
                                  onClick={() => {
                                    setEditingId(g.guardianId);
                                    show('editGuardian');
                                  }}
                                >
                                  {t('edit', { name })}
                                </button>
                                {g.email && !g.portalAccess && (
                                  <button type="button" className="text-board underline" disabled={invite.isPending} onClick={() => invite.mutate(g.guardianId)}>
                                    {t('invite', { name })}
                                  </button>
                                )}
                                <button type="button" className="text-alarm underline" onClick={() => act.mutate({ path: `/students/${id}/guardians/${g.guardianId}`, method: 'DELETE' })}>
                                  {t('remove', { name })}
                                </button>
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        )}

        {can('invoices.read') && <FamilyPanel studentId={id} />}

        {can('student_documents.read') && (
          <DocumentsPanel
            path={`/students/${id}/documents`}
            decisionPath={(doc) => `/students/${id}/documents/${doc}/decision`}
            kinds={studentDocumentKinds.map((k) => ({ value: k, label: d(k) }))}
            classification="CONFIDENTIAL"
            canManage={can('student_documents.manage')}
          />
        )}

        {can('students.update') && s.status === 'ACTIVE' && <StudentSignIn studentId={id} name={s.firstName} />}

        {current && <AttendancePanel studentId={id} academicYearId={current.academicYearId} year={current.year} />}

        {leave.data && (
          <Panel>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-semibold">{t('leave')}</h2>
              {can('student_leave.manage') && <Button onClick={() => show('leave')}>{t('addLeave')}</Button>}
            </div>
            {leave.data.items.length === 0 ? (
              <p className="text-sm text-ink-soft">{t('noLeave')}</p>
            ) : (
              <ul className="divide-y divide-line">
                {leave.data.items.map((l) => (
                  <li key={l.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
                    <span>{l.from} to {l.to}: {l.reason} <span className="ml-2 text-ink-soft">{t(l.status)}</span></span>
                    {can('student_leave.manage') && (
                      <span className="flex gap-2">
                        {l.status === 'PENDING' && <>
                          <Button variant="secondary" onClick={() => act.mutate({ path: `/leave-requests/${l.id}/decision`, body: { decision: 'APPROVED' } })}>{t('approve')}</Button>
                          <Button variant="secondary" onClick={() => act.mutate({ path: `/leave-requests/${l.id}/decision`, body: { decision: 'REJECTED' } })}>{t('reject')}</Button>
                        </>}
                        {l.status === 'APPROVED' && <Button variant="secondary" onClick={() => act.mutate({ path: `/leave-requests/${l.id}/decision`, body: { decision: 'CANCELLED' } })}>{t('cancelLeave')}</Button>}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        )}

        {s.siblings && s.siblings.length > 0 && (
          <Panel>
            <h2 className="mb-3 text-lg font-semibold">{t('siblings')}</h2>
            <ul className="flex flex-col gap-2 text-sm">
              {s.siblings.map((b) => (
                <li key={b.id}>
                  <Link href={`/app/students/${b.id}`} className="text-board underline">{[b.firstName, b.lastName].filter(Boolean).join(' ')}</Link>
                  <span className="ml-2 text-ink-soft">{b.admissionNo}</span>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </div>

      <Dialog title={open ? titles[open] : ''} open={open !== null} onClose={() => setOpen(null)}>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit(new FormData(e.currentTarget));
          }}
        >
          {(open === 'allocate' || open === 'section') &&
            (!sections.data ? (
              sections.error ? <FormError error={sections.error} /> : <Loading />
            ) : sections.data.length === 0 ? (
              <p className="text-sm">{t('noOpenSections')}</p>
            ) : (
              <>
                <Select label={t('section')} name="sectionId">
                  {sections.data
                    .filter((x) => x.id !== current?.sectionId)
                    .map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.class.name} {x.name} ({a('seatCount', { enrolled: x.enrolled, capacity: x.capacity })})
                      </option>
                    ))}
                </Select>
                <Field label={t(open === 'allocate' ? 'joinsOn' : 'effectiveOn')} name="date" type="date" required />
                {open === 'section' && <Field label={t('reason')} name="reason" required minLength={3} />}
                <Field label={t('overCapacity')} name="overrideReason" />
              </>
            ))}
          {open === 'status' && (
            <>
              <Select label={t('newStatus')} name="to">
                {studentStatuses
                  .filter((x) => x !== s.status)
                  .map((x) => (
                    <option key={x} value={x}>{t(x)}</option>
                  ))}
              </Select>
              <Field label={t('effectiveOn')} name="date" type="date" required />
              <Field label={t('reason')} name="reason" required minLength={3} />
              {can('students.exit.override') && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="overrideClearance" className="size-5 accent-board" />
                  {t('overrideClearance')}
                </label>
              )}
            </>
          )}
          {open === 'leave' && (
            <>
              <Field label={t('leaveFrom')} name="from" type="date" required />
              <Field label={t('leaveTo')} name="to" type="date" required />
              <Field label={t('reason')} name="reason" required minLength={3} />
            </>
          )}
          {open === 'edit' && (
            <>
              <Field label={t('firstName')} name="firstName" defaultValue={s.firstName} required />
              <Field label={t('lastName')} name="lastName" defaultValue={s.lastName ?? ''} />
              <Field label={t('dob')} name="dateOfBirth" type="date" defaultValue={s.dateOfBirth ?? ''} />
              <Select label={t('gender')} name="gender" defaultValue={s.gender}>
                {genders.map((x) => (
                  <option key={x} value={x}>{t(`g_${x}`)}</option>
                ))}
              </Select>
            </>
          )}
          {open === 'editGuardian' && editing && (
            <>
              <Field label={t('firstName')} name="firstName" defaultValue={editing.firstName} required />
              <Field label={t('lastName')} name="lastName" defaultValue={editing.lastName ?? ''} />
              <Select label={t('relation')} name="relation" defaultValue={editing.relation}>
                {guardianRelations.map((r) => (
                  <option key={r} value={r}>{t(r)}</option>
                ))}
              </Select>
              <Field label={t('phone')} name="phone" type="tel" placeholder="+919876543210" defaultValue={editing.phone ?? ''} disabled={editing.phoneLocked} />
              <Field label={t('email')} name="email" type="email" defaultValue={editing.email ?? ''} disabled={editing.emailLocked} />
              {editing.phoneLocked && <p className="text-sm text-ink-soft">{t(editing.emailLocked ? 'contactLocked' : 'phoneLocked')}</p>}
              {(['isPrimary', 'pickupAllowed', 'isFeePayer'] as const).map((k) => (
                <label key={k} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name={k} defaultChecked={editing[k]} className="size-5 accent-board" />
                  {t(k)}
                </label>
              ))}
              <p className="text-sm text-ink-soft">{t('editGuardianHelp')}</p>
            </>
          )}
          {open === 'guardian' && (
            <>
              <Field label={t('firstName')} name="firstName" required />
              <Field label={t('lastName')} name="lastName" />
              <Select label={t('relation')} name="relation">
                {guardianRelations.map((r) => (
                  <option key={r} value={r}>{t(r)}</option>
                ))}
              </Select>
              <Field label={t('phone')} name="phone" type="tel" placeholder="+919876543210" />
              <Field label={t('email')} name="email" type="email" />
              {(['isPrimary', 'pickupAllowed', 'isFeePayer'] as const).map((k) => (
                <label key={k} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name={k} className="size-5 accent-board" />
                  {t(k)}
                </label>
              ))}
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
