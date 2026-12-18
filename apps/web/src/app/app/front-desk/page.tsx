'use client';
import type { GatePassOptions, GatePassView, IncidentView, PersonOption, VisitView } from '@erp/contracts';
import { useState } from 'react';
import { api } from '@/lib/api';
import { Dialog, Field, FormError, Select } from '@/components/ui';
import { useSend } from '@/lib/learning';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { TablePanel } from '@/components/table';
import { Button, LoadError, Loading, PageTitle } from '@/components/ui';
import { list, useCan, dateTime, inIndia } from '@/lib/learning';
import { useForms, opts } from '@/components/ops';
import { MaterialPasses, Scan } from '@/components/gate-scan';

type Forms = ReturnType<typeof useForms>;

function Visits({ f }: { f: Forms }) {
  const t = useTranslations('ops');
  const visits = useQuery({ queryKey: ['visits'], queryFn: list<VisitView>('/visits') });
  const hosts = useQuery({ queryKey: ['visit-hosts'], queryFn: list<PersonOption>('/visit-hosts') });
  const error = visits.error ?? hosts.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (!visits.data || !hosts.data) return <Loading />;
  return (
    <TablePanel
      title={t('visitors')}
      action={hosts.data.items.length > 0 && <Button onClick={() => f.show({
        title: t('newVisitor'), path: '/visits',
        fields: [{ name: 'name', label: t('name') }, { name: 'phone', label: t('phone') }, { name: 'host', label: t('hereToSee'), options: opts(hosts.data!.items) }, { name: 'purpose', label: t('purpose') }],
        body: (v) => ({ name: v.name, phone: v.phone, hostEmployeeId: v.host, purpose: v.purpose }),
      })}>{t('newVisitor')}</Button>}
      head={[t('visitor'), t('hereToSee'), t('purpose'), t('status'), t('actions')]}
      empty={t('noVisitors')}
      rows={visits.data.items.map((v) => ({ key: v.id, cells: [v.visitor, v.host, v.purpose, t(`visit${v.status}`),
        v.status === 'APPROVED' ? <Button key="i" variant="secondary" onClick={() => f.act(`/visits/${v.id}/check-in`)}>{t('checkIn')}</Button>
        : v.status === 'CHECKED_IN' && <Button key="o" variant="secondary" onClick={() => f.act(`/visits/${v.id}/check-out`)}>{t('checkOut')}</Button>,
      ] }))}
    />
  );
}

function NewPass({ options }: { options: GatePassOptions }) {
  const t = useTranslations('ops');
  const c = useTranslations('common');
  const [open, setOpen] = useState(false);
  const [studentId, setStudentId] = useState(options.students[0]?.id ?? '');
  const save = useSend(() => setOpen(false));
  const student = options.students.find((s) => s.id === studentId);
  return (
    <>
      <Button onClick={() => { save.reset(); setOpen(true); }}>{t('newGatePass')}</Button>
      <Dialog title={t('newGatePass')} open={open} onClose={() => setOpen(false)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          save.mutate({ path: '/gate-passes', body: { kind: 'STUDENT_EARLY_EXIT', studentId, escortId: form.get('escort') ?? undefined, reason: form.get('reason'), validFrom: inIndia(String(form.get('from'))), validUntil: inIndia(String(form.get('until'))) } });
        }}>
          <Select label={t('student')} value={studentId} onChange={(e) => setStudentId(e.target.value)}>
            {options.students.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
          {student && student.guardians.length > 0 ? (
            <Select label={t('leavingWith')} name="escort">
              {student.guardians.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </Select>
          ) : <p className="text-sm text-ink-soft">{t('noGuardians')}</p>}
          <Field label={t('reason')} name="reason" required />
          <Field label={t('validFrom')} name="from" type="datetime-local" required />
          <Field label={t('validUntil')} name="until" type="datetime-local" required />
          <FormError error={save.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)}>{c('cancel')}</Button>
            <Button type="submit" disabled={save.isPending}>{c('save')}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

function Passes({ f }: { f: Forms }) {
  const t = useTranslations('ops');
  const can = useCan();
  const passes = useQuery({ queryKey: ['gate-passes'], queryFn: list<GatePassView>('/gate-passes') });
  const options = useQuery({ queryKey: ['gate-pass-options'], queryFn: () => api<GatePassOptions>('/gate-pass-options') });
  const error = passes.error ?? options.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (!passes.data || !options.data) return <Loading />;
  return (
    <TablePanel
      title={t('gatePasses')}
      action={options.data.students.length > 0 && <NewPass options={options.data} />}
      head={[t('number'), t('name'), t('leavingWith'), t('reason'), t('status'), t('actions')]}
      empty={t('noGatePasses')}
      rows={passes.data.items.map((g) => ({ key: g.id, cells: [g.passNo, g.person, g.escort ?? '', g.reason, t(`pass${g.status}`),
        can('gate_passes.approve') && g.status === 'REQUESTED' && (
          <span key="a" className="flex gap-2">
            <Button variant="secondary" onClick={() => f.act(`/gate-passes/${g.id}/decision`, { approve: true })}>{t('approve')}</Button>
            <Button variant="secondary" onClick={() => f.act(`/gate-passes/${g.id}/decision`, { approve: false })}>{t('refuse')}</Button>
          </span>
        ),
      ] }))}
    />
  );
}

function Gate({ f }: { f: Forms }) {
  const t = useTranslations('ops');
  const passes = useQuery({ queryKey: ['gate'], refetchInterval: 30_000, queryFn: list<GatePassView>('/gate/passes') });
  if (passes.error) return <LoadError error={passes.error} retry={() => void passes.refetch()} />;
  if (!passes.data) return <Loading />;
  return (
    <TablePanel
      title={t('atTheGate')}
      head={[t('number'), t('name'), t('leavingWith'), t('validUntil'), t('actions')]}
      empty={t('nobodyAtGate')}
      rows={passes.data.items.map((g) => ({ key: g.id, cells: [g.passNo, g.person, g.escort ?? '', dateTime.format(new Date(g.validUntil)),
        g.status === 'APPROVED'
          ? <Button key="o" variant="secondary" onClick={() => f.act(`/gate/passes/${g.id}/out`)}>{t('letOut', { name: g.person })}</Button>
          : <Button key="i" variant="secondary" onClick={() => f.act(`/gate/passes/${g.id}/in`)}>{t('markBack')}</Button>,
      ] }))}
    />
  );
}

function Incidents({ f }: { f: Forms }) {
  const t = useTranslations('ops');
  const incidents = useQuery({ queryKey: ['incidents'], queryFn: list<IncidentView>('/security-incidents') });
  if (incidents.error) return <LoadError error={incidents.error} retry={() => void incidents.refetch()} />;
  if (!incidents.data) return <Loading />;
  const next = { OPEN: 'RESOLVED', INVESTIGATING: 'RESOLVED', RESOLVED: 'CLOSED', CLOSED: null } as const;
  return (
    <TablePanel
      title={t('incidents')}
      action={<Button variant="secondary" onClick={() => f.show({
        title: t('reportIncident'), path: '/security-incidents',
        fields: [{ name: 'when', label: t('when'), type: 'datetime-local' }, { name: 'where', label: t('place') }, { name: 'severity', label: t('howSerious'), options: (['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const).map((k) => ({ value: k, label: t(k) })) }, { name: 'what', label: t('whatHappened'), type: 'textarea' }],
        body: (v) => ({ occurredAt: inIndia(v.when!), location: v.where, severity: v.severity, description: v.what }),
      })}>{t('reportIncident')}</Button>}
      head={[t('number'), t('place'), t('howSerious'), t('whatHappened'), t('status'), t('actions')]}
      empty={t('noIncidents')}
      rows={incidents.data.items.map((i) => ({ key: i.id, cells: [i.incidentNo, i.location, t(i.severity), i.description, t(i.status),
        next[i.status] && <Button key="n" variant="secondary" onClick={() => f.act(`/security-incidents/${i.id}/status`, { to: next[i.status] })}>{t(`mark${next[i.status]!}`)}</Button>,
      ] }))}
    />
  );
}

export default function FrontDeskPage() {
  const t = useTranslations('ops');
  const can = useCan();
  const f = useForms();
  return (
    <>
      <PageTitle>{t('frontDesk')}</PageTitle>
      <div className="flex flex-col gap-6">
        {can('gate_passes.verify') && <Scan />}
        {can('gate_passes.verify') && <Gate f={f} />}
        {can('gate_passes.request') && <Passes f={f} />}
        {can('gate_passes.request') && <MaterialPasses f={f} />}
        {can('visitors.manage') && <Visits f={f} />}
        {can('incidents.manage') && <Incidents f={f} />}
      </div>
      {f.ui}
    </>
  );
}
