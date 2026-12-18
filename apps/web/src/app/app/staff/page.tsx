'use client';
import type { AcademicYearView, DepartmentView, EmployeeView, Page, SectionView, SubjectView, TeachingAssignmentView } from '@erp/contracts';
import { departmentKinds, employeeCategories, employmentTypes, subjectKinds } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { opts, useForms } from '@/components/ops';
import { StudentPhoto } from '@/components/student-photo';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/me';

type Open = 'department' | 'person' | 'subject' | 'assignment';

function Table({ title, action, head, empty, rows }: { title: string; action: ReactNode; head: string[]; empty: string; rows: ReactNode[][] }) {
  return (
    <Panel>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        {action}
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-ink-soft">{empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line">
              <tr>{head.map((h) => <th key={h} scope="col" className="px-2 py-2 font-semibold">{h}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((cells, i) => (
                <tr key={i} className="border-b border-line last:border-0">
                  {cells.map((cell, j) => <td key={j} className="px-2 py-2">{cell}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

function useList<T>(key: string, path: string, enabled = true) {
  return useQuery({ queryKey: [key], enabled, queryFn: () => api<Page<T>>(path) });
}

export default function StaffPage() {
  const t = useTranslations('staff');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const me = useMe();
  const can = (p: string) => me.data?.permissions.includes(p) ?? false;
  const [open, setOpen] = useState<Open | null>(null);
  const [leaving, setLeaving] = useState<EmployeeView | null>(null);
  const [photoOf, setPhotoOf] = useState<EmployeeView | null>(null);
  const exit = useMutation({
    mutationFn: (f: FormData) => api(`/employees/${leaving!.id}/exit`, { method: 'POST', body: { exitedOn: f.get('exitedOn'), reason: f.get('reason') } }),
    onSuccess: async () => {
      setLeaving(null);
      await qc.invalidateQueries();
    },
  });

  const departments = useList<DepartmentView>('departments', '/departments');
  const employees = useList<EmployeeView>('employees', '/employees');
  const subjects = useList<SubjectView>('subjects-all', '/subjects?includeArchived=true');
  const forms = useForms();
  const assignments = useList<TeachingAssignmentView>('teaching-assignments', '/teaching-assignments', can('teaching_assignments.read'));
  const users = useList<{ id: string; loginIdentifier: string }>('users-for-staff', '/users?limit=100', open === 'person' && can('users.read'));
  const sections = useQuery({
    queryKey: ['sections-for-assignment'],
    enabled: open === 'assignment',
    queryFn: async () => {
      const years = await api<Page<AcademicYearView>>('/academic-years');
      const lists = await Promise.all(
        years.items
          .filter((y) => y.status !== 'CLOSED')
          .map(async (y) => (await api<Page<SectionView>>(`/sections?academicYearId=${y.id}`)).items.map((s) => ({ id: s.id, label: `${s.class.name} ${s.name} (${y.name})` }))),
      );
      return lists.flat();
    },
  });

  const save = useMutation({
    mutationFn: (v: { path: string; body: unknown }) => api(v.path, { method: 'POST', body: v.body }),
    onSuccess: async () => {
      setOpen(null);
      await qc.invalidateQueries();
    },
  });
  const show = (next: Open) => {
    save.reset();
    setOpen(next);
  };
  const submit = (f: FormData) => {
    const text = (k: string) => String(f.get(k) ?? '').trim();
    switch (open) {
      case 'department':
        return save.mutate({ path: '/departments', body: { name: text('name'), kind: text('kind') } });
      case 'subject':
        return save.mutate({ path: '/subjects', body: { code: text('code'), name: text('name'), kind: text('kind') } });
      case 'person':
        return save.mutate({ path: '/employees', body: {
          userId: text('userId') || undefined, firstName: text('firstName'), lastName: text('lastName') || undefined,
          departmentId: text('departmentId'), designation: text('designation'), category: text('category'),
          employment: text('employment'), joinedOn: text('joinedOn'),
        } });
      case 'assignment':
        return save.mutate({ path: '/teaching-assignments', body: {
          employeeId: text('employeeId'), sectionId: text('sectionId'), subjectId: text('subjectId'), validFrom: text('validFrom'),
        } });
    }
  };

  const error = departments.error ?? employees.error ?? subjects.error ?? assignments.error;
  if (error) return <LoadError error={error} retry={() => void qc.invalidateQueries()} />;
  if (!departments.data || !employees.data || !subjects.data) return <Loading />;

  const titles: Record<Open, string> = {
    department: t('addDepartment'), person: t('addPerson'), subject: t('addSubject'), assignment: t('addAssignment'),
  };
  const fullName = (e: EmployeeView) => [e.firstName, e.lastName].filter(Boolean).join(' ');
  const onStaff = employees.data.items.filter((e) => e.status !== 'EXITED');
  const setHead = (d: DepartmentView) => forms.show({
    title: t('headOf', { name: d.name }), path: `/departments/${d.id}`, method: 'PATCH',
    fields: [{ name: 'head', label: t('head'), value: d.head?.id ?? '', options: [{ value: '', label: t('noHead') }, ...onStaff.map((e) => ({ value: e.id, label: fullName(e) }))] }],
    body: (v) => ({ headId: v.head || null }),
  });
  const editPerson = (e: EmployeeView) => forms.show({
    title: t('editNamed', { name: fullName(e) }), path: `/employees/${e.id}`, method: 'PATCH',
    fields: [
      { name: 'firstName', label: t('firstName'), value: e.firstName },
      { name: 'lastName', label: t('lastName'), value: e.lastName ?? '', optional: true },
      { name: 'departmentId', label: t('department'), value: e.departmentId, options: opts(departments.data!.items) },
      { name: 'designation', label: t('designation'), value: e.designation },
      { name: 'category', label: t('category'), value: e.category, options: employeeCategories.map((k) => ({ value: k, label: t(k) })) },
      { name: 'employment', label: t('employment'), value: e.employment, options: employmentTypes.map((k) => ({ value: k, label: t(k) })) },
      { name: 'joinedOn', label: t('joinedOn'), type: 'date', value: e.joinedOn },
    ],
    body: (v) => ({ ...v, lastName: v.lastName || null }),
  });
  const editSubject = (s: SubjectView) => forms.show({
    title: t('editNamed', { name: s.name }), path: `/subjects/${s.id}`, method: 'PATCH',
    fields: [{ name: 'name', label: t('name'), value: s.name }, { name: 'kind', label: t('kind'), value: s.kind, options: subjectKinds.map((k) => ({ value: k, label: t(k) })) }],
    body: (v) => ({ name: v.name, kind: v.kind }),
  });
  const activeSubjects = subjects.data.items.filter((s) => !s.archived);
  return (
    <>
      <PageTitle>{t('title')}</PageTitle>
      <div className="flex flex-col gap-6">
        <Table
          title={t('departments')}
          action={can('departments.manage') && <Button onClick={() => show('department')}>{t('addDepartment')}</Button>}
          head={[t('name'), t('kind'), t('head'), c('actions')]}
          empty={t('noDepartments')}
          rows={departments.data.items.map((d) => [d.name, t(d.kind), d.head?.name,
            can('departments.manage') && <Button variant="secondary" aria-label={t('headOf', { name: d.name })} onClick={() => setHead(d)}>{t('setHead')}</Button>,
          ])}
        />
        <Table
          title={t('people')}
          action={can('employees.manage') && departments.data.items.length > 0 && <Button onClick={() => show('person')}>{t('addPerson')}</Button>}
          head={[t('code'), t('name'), t('department'), t('designation'), c('actions')]}
          empty={t('noPeople')}
          rows={employees.data.items.map((e) => [e.employeeCode, fullName(e), e.department, e.designation,
            can('employees.manage') && e.status !== 'EXITED' && (
              <span className="flex flex-wrap gap-2">
                <Button variant="secondary" aria-label={t('editNamed', { name: fullName(e) })} onClick={() => editPerson(e)}>{t('edit')}</Button>
                <Button variant="secondary" aria-label={t('photoOf', { name: fullName(e) })} onClick={() => setPhotoOf(e)}>{t('photo')}</Button>
                <Button variant="secondary" onClick={() => { exit.reset(); setLeaving(e); }}>{t('exit')}</Button>
              </span>
            ),
          ])}
        />
        <Table
          title={t('subjects')}
          action={can('subjects.manage') && <Button onClick={() => show('subject')}>{t('addSubject')}</Button>}
          head={[t('code'), t('name'), t('kind'), c('actions')]}
          empty={t('noSubjects')}
          rows={subjects.data.items.map((s) => [s.code, s.archived ? t('archivedName', { name: s.name }) : s.name, t(s.kind),
            can('subjects.manage') && (
              <span className="flex flex-wrap gap-2">
                <Button variant="secondary" aria-label={t('editNamed', { name: s.name })} onClick={() => editSubject(s)}>{t('edit')}</Button>
                <Button variant="secondary" aria-label={t(s.archived ? 'restoreNamed' : 'archiveNamed', { name: s.name })} onClick={() => forms.act(`/subjects/${s.id}`, { archived: !s.archived }, 'PATCH')}>{t(s.archived ? 'restore' : 'archive')}</Button>
              </span>
            ),
          ])}
        />
        {assignments.data && (
          <Table
            title={t('assignments')}
            action={can('teaching_assignments.manage') && employees.data.items.length > 0 && subjects.data.items.length > 0 && <Button onClick={() => show('assignment')}>{t('addAssignment')}</Button>}
            head={[t('teacher'), t('section'), t('subject'), t('validFrom'), t('validUntil'), c('actions')]}
            empty={t('noAssignments')}
            rows={assignments.data.items.map((a) => [a.teacher, `${a.class} ${a.section}`, a.subject, a.validFrom, a.validUntil,
              can('teaching_assignments.manage') && !a.validUntil && <Button variant="secondary" onClick={() => forms.show({
                title: t('endAssignment', { name: a.teacher }), path: `/teaching-assignments/${a.id}/end`,
                fields: [{ name: 'until', label: t('lastDay'), type: 'date' }],
                body: (v) => ({ validUntil: v.until }),
              })}>{t('end')}</Button>,
            ])}
          />
        )}
      </div>

      {forms.ui}
      <Dialog title={photoOf ? t('photoNamed', { name: fullName(photoOf) }) : ''} open={photoOf !== null} onClose={() => setPhotoOf(null)}>
        {photoOf && (
          <div className="flex flex-col gap-4">
            <StudentPhoto base="/employees" studentId={photoOf.id} name={fullName(photoOf)} canManage />
            <div className="flex justify-end"><Button variant="secondary" onClick={() => setPhotoOf(null)}>{c('close')}</Button></div>
          </div>
        )}
      </Dialog>
      <Dialog title={leaving ? t('exitTitle', { name: fullName(leaving) }) : ''} open={leaving !== null} onClose={() => setLeaving(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); exit.mutate(new FormData(e.currentTarget)); }}>
          <p className="text-sm">{t('exitHelp')}</p>
          <Field label={t('exitedOn')} name="exitedOn" type="date" required />
          <Field label={t('reason')} name="reason" required minLength={3} />
          <FormError error={exit.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setLeaving(null)}>{c('cancel')}</Button>
            <Button type="submit" variant="danger" disabled={exit.isPending}>{t('confirmExit')}</Button>
          </div>
        </form>
      </Dialog>
      <Dialog title={open ? titles[open] : ''} open={open !== null} onClose={() => setOpen(null)}>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit(new FormData(e.currentTarget));
          }}
        >
          {open === 'department' && (
            <>
              <Field label={t('name')} name="name" required />
              <Select label={t('kind')} name="kind">
                {departmentKinds.map((k) => <option key={k} value={k}>{t(k)}</option>)}
              </Select>
            </>
          )}
          {open === 'subject' && (
            <>
              <Field label={t('code')} name="code" required />
              <Field label={t('name')} name="name" required />
              <Select label={t('kind')} name="kind">
                {subjectKinds.map((k) => <option key={k} value={k}>{t(k)}</option>)}
              </Select>
            </>
          )}
          {open === 'person' && (
            <>
              {can('users.read') && (
                <Select label={t('account')} name="userId">
                  <option value="">{t('noAccount')}</option>
                  {users.data?.items.map((u) => <option key={u.id} value={u.id}>{u.loginIdentifier}</option>)}
                </Select>
              )}
              <Field label={t('firstName')} name="firstName" required />
              <Field label={t('lastName')} name="lastName" />
              <Select label={t('department')} name="departmentId">
                {departments.data.items.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </Select>
              <Field label={t('designation')} name="designation" required />
              <Select label={t('category')} name="category">
                {employeeCategories.map((k) => <option key={k} value={k}>{t(k)}</option>)}
              </Select>
              <Select label={t('employment')} name="employment">
                {employmentTypes.map((k) => <option key={k} value={k}>{t(k)}</option>)}
              </Select>
              <Field label={t('joinedOn')} name="joinedOn" type="date" required />
            </>
          )}
          {open === 'assignment' && (
            <>
              <Select label={t('teacher')} name="employeeId">
                {employees.data.items.filter((e) => e.category === 'TEACHING' && e.status === 'ACTIVE').map((e) => <option key={e.id} value={e.id}>{fullName(e)}</option>)}
              </Select>
              <Select label={t('section')} name="sectionId">
                {sections.data?.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </Select>
              <Select label={t('subject')} name="subjectId">
                {activeSubjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
              <Field label={t('validFrom')} name="validFrom" type="date" required />
            </>
          )}
          <FormError error={save.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(null)}>{c('cancel')}</Button>
            <Button type="submit" disabled={save.isPending}>{c('save')}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
