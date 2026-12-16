'use client';
import type { HealthProfileData, HealthStudentOption, HealthVisitView } from '@erp/contracts';
import { useState } from 'react';
import { api } from '@/lib/api';
import { Field, Panel } from '@/components/ui';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { TablePanel } from '@/components/table';
import { Button, LoadError, Loading, PageTitle } from '@/components/ui';
import { list, dateTime } from '@/lib/learning';
import { useForms } from '@/components/ops';

function Record_({ student, f }: { student: HealthStudentOption; f: ReturnType<typeof useForms> }) {
  const t = useTranslations('ops');
  // Every read of a medical record is logged, so it is fetched once per opening and not refetched in the background.
  const profile = useQuery({ queryKey: ['health-profile', student.id], staleTime: Infinity, queryFn: () => api<{ profile: HealthProfileData | null }>(`/students/${student.id}/health-profile`) });
  const visits = useQuery({ queryKey: ['health-visits', student.id], staleTime: Infinity, queryFn: list<HealthVisitView>(`/students/${student.id}/health-visits`) });
  const error = profile.error ?? visits.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (!profile.data || !visits.data) return <Loading />;
  const p = profile.data.profile;
  const fields = ['bloodGroup', 'allergies', 'conditions', 'medications', 'emergencySummary'] as const;
  return (
    <>
      <Panel>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">{student.name}</h2>
          <Button variant="secondary" onClick={() => f.show({
            title: t('medicalDetailsOf', { name: student.name }), path: `/students/${student.id}/health-profile`, method: 'PUT',
            fields: fields.map((k) => ({ name: k, label: t(k), optional: true, value: p?.[k] ?? '' })),
            body: (v) => v,
          })}>{t('editMedical')}</Button>
        </div>
        {p ? (
          <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            {fields.map((k) => (<div key={k} className="contents"><dt className="text-ink-soft">{t(k)}</dt><dd>{p[k]}</dd></div>))}
          </dl>
        ) : <p className="mt-3 text-sm text-ink-soft">{t('noMedical')}</p>}
      </Panel>
      <TablePanel
        title={t('infirmaryVisits')}
        action={<Button variant="secondary" onClick={() => f.show({
          title: t('recordVisit'), path: `/students/${student.id}/health-visits`,
          fields: [{ name: 'complaint', label: t('whatWasWrong') }, { name: 'treatment', label: t('whatWasDone') }, { name: 'outcome', label: t('outcome'), options: (['RETURNED_TO_CLASS', 'SENT_HOME', 'REFERRED', 'OBSERVATION'] as const).map((k) => ({ value: k, label: t(k) })) }],
          body: (v) => ({ complaint: v.complaint, treatment: v.treatment, outcome: v.outcome }),
        })}>{t('recordVisit')}</Button>}
        head={[t('when'), t('whatWasWrong'), t('whatWasDone'), t('outcome')]}
        empty={t('noInfirmaryVisits')}
        rows={visits.data.items.map((v) => ({ key: v.id, cells: [dateTime.format(new Date(v.visitedAt)), v.complaint, v.treatment, t(v.outcome)] }))}
      />
    </>
  );
}

export default function HealthPage() {
  const t = useTranslations('ops');
  const f = useForms();
  const [q, setQ] = useState('');
  const [student, setStudent] = useState<HealthStudentOption | null>(null);
  const found = useQuery({ queryKey: ['health-students', q], enabled: q.trim().length >= 2 && !student, queryFn: list<HealthStudentOption>(`/health/students?q=${encodeURIComponent(q.trim())}`) });
  return (
    <>
      <PageTitle help={t('healthHelp')}>{t('health')}</PageTitle>
      <div className="flex flex-col gap-6">
        {student ? (
          <>
            <div><Button variant="secondary" onClick={() => setStudent(null)}>{t('anotherStudent')}</Button></div>
            <Record_ student={student} f={f} />
          </>
        ) : (
          <>
            <div className="max-w-md"><Field label={t('findStudent')} value={q} onChange={(e) => setQ(e.target.value)} /></div>
            {found.data && (
              <TablePanel
                title={t('students')}
                head={[t('name'), t('admissionNumber'), t('actions')]}
                empty={t('noStudentFound')}
                rows={found.data.items.map((s) => ({ key: s.id, cells: [s.name, s.admissionNo, <Button key="o" variant="secondary" onClick={() => setStudent(s)}>{t('open')}</Button>] }))}
              />
            )}
          </>
        )}
      </div>
      {f.ui}
    </>
  );
}
