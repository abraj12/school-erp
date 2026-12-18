'use client';
import type { BedView, HostelOptions, HostelView, HostelVisitorView, Page, ResidentView, RollCallView } from '@erp/contracts';
import { rollCallMarks } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Deposits, HostelComplaints, Inspections, Leaves } from '@/components/hostel-extras';
import { opts, useForms } from '@/components/ops';
import { TablePanel } from '@/components/table';
import { Button, FormError, LoadError, Loading, PageTitle, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { list, useCan, useSend } from '@/lib/learning';

type Forms = ReturnType<typeof useForms>;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

function RollCall({ hostelId }: { hostelId: string }) {
  const t = useTranslations('residential');
  const [call, setCall] = useState<RollCallView | null>(null);
  const [marks, setMarks] = useState<Record<string, string>>({});
  const [slot, setSlot] = useState('NIGHT');
  const [error, setError] = useState<unknown>(null);
  const save = useSend(() => setCall(null));
  const open = async () => {
    setError(null);
    save.reset();
    try {
      setMarks({});
      setCall(await api<RollCallView>(`/hostels/${hostelId}/roll-calls`, { method: 'POST', body: { date: today(), slot } }));
    } catch (e) {
      setError(e);
    }
  };
  return (
    <Panel>
      <h2 className="text-lg font-semibold">{t('rollCall')}</h2>
      {!call ? (
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <div className="w-48"><Select label={t('which')} value={slot} onChange={(e) => setSlot(e.target.value)}>
            {(['MORNING', 'EVENING', 'NIGHT'] as const).map((s) => <option key={s} value={s}>{t(s)}</option>)}
          </Select></div>
          <Button onClick={() => void open()}>{t('takeRollCall')}</Button>
          <FormError error={error} />
        </div>
      ) : call.status === 'SUBMITTED' ? (
        <p className="mt-3 text-sm">{t('rollCallDone')}</p>
      ) : (
        <div className="mt-3">
          <ul className="divide-y divide-line">
            {call.residents.map((r) => (
              <li key={r.admissionId} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span className="font-semibold">{r.student}{r.expected && <span className="ml-2 font-normal text-ink-soft">{t('expected', { where: t(`expected_${r.expected}`) })}</span>}</span>
                <select aria-label={t('whereIs', { name: r.student })} className="min-h-10 rounded-control border border-[#8495a6] bg-paper px-2" value={marks[r.admissionId] ?? ''} onChange={(e) => setMarks({ ...marks, [r.admissionId]: e.target.value })}>
                  <option value="">{t('notMarked')}</option>
                  {rollCallMarks.map((m) => <option key={m} value={m}>{t(m)}</option>)}
                </select>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-col gap-3">
            <FormError error={save.error} />
            <div><Button disabled={save.isPending} onClick={() => save.mutate({ path: `/roll-calls/${call.id}/submit`, body: { records: Object.entries(marks).filter(([, v]) => v).map(([admissionId, status]) => ({ admissionId, status })) } })}>{t('submitRollCall')}</Button></div>
          </div>
        </div>
      )}
      {save.isSuccess && !call && <p role="status" className="mt-3 text-sm">{t('rollCallSaved')}</p>}
    </Panel>
  );
}

function House({ hostel, f, options }: { hostel: HostelView; f: Forms; options: HostelOptions }) {
  const t = useTranslations('residential');
  const can = useCan();
  const [visitorsOf, setVisitorsOf] = useState<ResidentView | null>(null);
  const residents = useQuery({ queryKey: ['residents', hostel.id], queryFn: list<ResidentView>(`/hostels/${hostel.id}/residents`) });
  const beds = useQuery({ queryKey: ['beds', hostel.id], queryFn: list<BedView>(`/hostels/${hostel.id}/beds`) });
  const visitors = useQuery({ queryKey: ['hostel-visitors', visitorsOf?.id], enabled: visitorsOf !== null, queryFn: () => api<Page<HostelVisitorView>>(`/hostel-admissions/${visitorsOf!.id}/visitors`) });
  const error = residents.error ?? beds.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (!residents.data || !beds.data) return <Loading />;
  const free = beds.data.items.filter((b) => b.free);
  return (
    <>
      <TablePanel
        title={t('residentsOf', { name: hostel.name })}
        action={
          <span className="flex flex-wrap gap-2">
            <Button onClick={() => f.show({
              title: t('newApplication'), path: '/hostel-admissions',
              fields: [{ name: 'student', label: t('student'), options: opts(options.students) }, { name: 'year', label: t('academicYear'), options: opts(options.academicYears) }],
              body: (v) => ({ hostelId: hostel.id, studentId: v.student, academicYearId: v.year }),
            })}>{t('newApplication')}</Button>
            <Button variant="secondary" onClick={() => f.show({ title: t('addBed'), path: `/hostels/${hostel.id}/beds`, fields: [{ name: 'room', label: t('room') }, { name: 'code', label: t('bedNumber') }], body: (v) => ({ room: v.room, code: v.code }) })}>{t('addBed')}</Button>
            {can('hostels.manage') && <Button variant="secondary" onClick={() => f.show({ title: t('addWarden'), path: `/hostels/${hostel.id}/wardens`, fields: [{ name: 'who', label: t('name'), options: opts(options.staff) }], body: (v) => ({ employeeId: v.who }) })}>{t('addWarden')}</Button>}
          </span>
        }
        head={[t('student'), t('status'), t('bed'), t('parentConsent'), t('actions')]}
        empty={t('noResidents')}
        rows={residents.data.items.map((r) => ({ key: r.id, cells: [r.student, t(`place${r.status}`), r.bed ?? '', r.consent ? t('consentGiven') : t('consentNotYet'),
          <span key="a" className="flex flex-wrap gap-2">
            {(r.status === 'APPROVED' || r.status === 'ACTIVE') && !r.bed && free.length > 0 && <Button variant="secondary" onClick={() => f.show({
              title: t('giveBedTo', { name: r.student }), path: `/hostel-admissions/${r.id}/bed`,
              fields: [{ name: 'bed', label: t('bed'), options: free.map((b) => ({ value: b.id, label: b.label })) }, { name: 'from', label: t('fromDate'), type: 'date', value: today() }],
              body: (v) => ({ bedId: v.bed, from: v.from }),
            })}>{t('giveBed')}</Button>}
            {r.status === 'APPROVED' && <Button variant="secondary" onClick={() => f.act(`/hostel-admissions/${r.id}/check-in`)}>{t('checkIn')}</Button>}
            {r.status === 'ACTIVE' && free.length > 0 && <Button variant="secondary" aria-label={t('moveNamed', { name: r.student })} onClick={() => f.show({
              title: t('moveTitle', { name: r.student }), path: `/hostel-admissions/${r.id}/transfer`,
              fields: [{ name: 'bed', label: t('newBed'), options: free.map((b) => ({ value: b.id, label: b.label })) }, { name: 'from', label: t('fromDate'), type: 'date', value: today() }],
              body: (v) => ({ bedId: v.bed, from: v.from }),
            })}>{t('moveBed')}</Button>}
            {r.status === 'ACTIVE' && <Button variant="secondary" onClick={() => f.act(`/hostel-admissions/${r.id}/check-out`)}>{t('checkOut')}</Button>}
            {r.status === 'ACTIVE' && <Button variant="secondary" onClick={() => setVisitorsOf(r)}>{t('whoMayVisit')}</Button>}
          </span>,
        ] }))}
      />
      {visitorsOf && visitors.data && (
        <TablePanel
          title={t('visitorsFor', { name: visitorsOf.student })}
          head={[t('name'), t('relation'), t('phone')]}
          empty={t('noVisitorsListed')}
          rows={visitors.data.items.map((v) => ({ key: v.id, cells: [v.name, v.relation, v.phone] }))}
        />
      )}
      {hostel.residents > 0 && <RollCall key={hostel.id} hostelId={hostel.id} />}
      <Leaves hostelId={hostel.id} f={f} residents={residents.data.items} />
      <Deposits hostelId={hostel.id} f={f} residents={residents.data.items} />
      <Inspections hostelId={hostel.id} f={f} />
    </>
  );
}

function Waiting({ f }: { f: Forms }) {
  const t = useTranslations('residential');
  const q = useQuery({ queryKey: ['hostel-waiting'], queryFn: list<{ id: string; student: string; hostel: string }>('/hostel-admissions/waiting') });
  if (!q.data) return <Loading />;
  return (
    <TablePanel
      title={t('applicationsToDecide')}
      head={[t('student'), t('hostel'), t('actions')]}
      empty={t('noApplications')}
      rows={q.data.items.map((a) => ({ key: a.id, cells: [a.student, a.hostel,
        <span key="a" className="flex gap-2">
          <Button variant="secondary" onClick={() => f.act(`/hostel-admissions/${a.id}/decision`, { approve: true })}>{t('approve')}</Button>
          <Button variant="secondary" onClick={() => f.act(`/hostel-admissions/${a.id}/decision`, { approve: false })}>{t('refuse')}</Button>
        </span>,
      ] }))}
    />
  );
}

export default function HostelPage() {
  const t = useTranslations('residential');
  const can = useCan();
  const f = useForms();
  const [chosen, setChosen] = useState('');
  const operate = can('hostels.operate');
  const hostels = useQuery({ queryKey: ['hostels'], enabled: operate, queryFn: list<HostelView>('/hostels') });
  const options = useQuery({ queryKey: ['hostel-options'], enabled: operate, queryFn: () => api<HostelOptions>('/hostel-options') });
  const error = hostels.error ?? options.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (operate && (!hostels.data || !options.data)) return <Loading />;
  const hostel = hostels.data?.items.find((h) => h.id === chosen) ?? hostels.data?.items[0];
  return (
    <>
      <PageTitle action={can('hostels.manage') && <Button variant="secondary" onClick={() => f.show({ title: t('addHostel'), path: '/hostels', fields: [{ name: 'name', label: t('name') }], body: (v) => ({ name: v.name }) })}>{t('addHostel')}</Button>}>{t('hostel')}</PageTitle>
      <div className="flex flex-col gap-6">
        {can('hostel_admissions.approve') && <Waiting f={f} />}
        {operate && !hostel && <p className="text-sm text-ink-soft">{t('noHostels')}</p>}
        {operate && hostels.data && hostels.data.items.length > 1 && (
          <div className="max-w-64"><Select label={t('hostel')} value={hostel!.id} onChange={(e) => setChosen(e.target.value)}>
            {hostels.data.items.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
          </Select></div>
        )}
        {operate && hostel && options.data && <House key={hostel.id} hostel={hostel} f={f} options={options.data} />}
        {operate && hostel && <HostelComplaints f={f} />}
      </div>
      {f.ui}
    </>
  );
}
