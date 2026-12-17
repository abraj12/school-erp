'use client';
import type { AcademicYearView, AdmissionCycleView, ApplicationListItem, ClassView, EnquiryListItem, Page } from '@erp/contracts';
import { enquirySources } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { FollowUp, Funnel } from '@/components/admissions-extra';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/me';

type Open =
  | { kind: 'enquiry' }
  | { kind: 'cycle' }
  | { kind: 'document' }
  | { kind: 'seats'; cycle: AdmissionCycleView }
  | { kind: 'close'; enquiry: EnquiryListItem }
  | { kind: 'convert'; enquiry: EnquiryListItem };

export default function AdmissionsPage() {
  const t = useTranslations('admissions');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const me = useMe();
  const can = (p: string) => me.data?.permissions.includes(p) ?? false;
  const [open, setOpen] = useState<Open | null>(null);
  const [following, setFollowing] = useState<EnquiryListItem | null>(null);
  const enquiries = useQuery({ queryKey: ['enquiries'], staleTime: 0, queryFn: () => api<Page<EnquiryListItem>>('/enquiries') });
  const applications = useQuery({ queryKey: ['applications'], enabled: can('applications.read'), queryFn: () => api<Page<ApplicationListItem>>('/applications') });
  const cycles = useQuery({ queryKey: ['admission-cycles'], enabled: can('applications.read'), queryFn: () => api<Page<AdmissionCycleView>>('/admission-cycles') });
  const classes = useQuery({ queryKey: ['classes'], queryFn: () => api<Page<ClassView>>('/classes') });
  const years = useQuery({ queryKey: ['academic-years'], queryFn: () => api<Page<AcademicYearView>>('/academic-years') });
  const act = useMutation({
    mutationFn: (v: { path: string; method?: string; body: unknown }) => api(v.path, { method: v.method ?? 'POST', body: v.body }),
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
    if (!open) return;
    const text = (k: string) => String(f.get(k) ?? '').trim();
    switch (open.kind) {
      case 'enquiry':
        return act.mutate({ path: '/enquiries', body: { source: text('source'), childName: text('childName'), classId: text('classId'), academicYearId: text('academicYearId'), contactName: text('contactName'), contactPhone: text('contactPhone'), contactEmail: text('contactEmail') || undefined } });
      case 'cycle':
        return act.mutate({ path: '/admission-cycles', body: { academicYearId: text('academicYearId'), name: text('name'), opensOn: text('opensOn'), closesOn: text('closesOn') } });
      case 'document':
        return act.mutate({ path: '/document-types', body: { key: text('name').toUpperCase().replace(/[^A-Z0-9]+/g, '_'), name: text('name'), appliesTo: 'STUDENT', required: true } });
      case 'seats':
        return act.mutate({ path: `/admission-cycles/${open.cycle.id}/seats`, method: 'PUT', body: { seats: (classes.data?.items ?? []).filter((k) => text(k.id) !== '').map((k) => ({ classId: k.id, seats: Number(text(k.id)) })) } });
      case 'close':
        return act.mutate({ path: `/enquiries/${open.enquiry.id}/transitions`, body: { to: 'CLOSED_LOST', lostReason: text('lostReason') } });
      case 'convert':
        return act.mutate({ path: `/enquiries/${open.enquiry.id}/convert`, body: { admissionCycleId: text('admissionCycleId') } });
    }
  };

  const error = enquiries.error ?? applications.error ?? cycles.error;
  if (error) return <LoadError error={error} retry={() => void qc.invalidateQueries()} />;
  if (!enquiries.data || !classes.data || !years.data) return <Loading />;
  const openYears = years.data.items.filter((y) => y.status !== 'CLOSED');
  const title =
    open === null ? ''
    : open.kind === 'enquiry' ? t('addEnquiry')
    : open.kind === 'cycle' ? t('addCycle')
    : open.kind === 'document' ? t('addDocumentType')
    : open.kind === 'seats' ? t('seatsFor', { name: open.cycle.name })
    : open.kind === 'close' ? t('closeTitle')
    : t('convertTitle', { name: open.enquiry.childName });
  const manage = can('enquiries.manage');
  return (
    <>
      <PageTitle>{t('title')}</PageTitle>
      <div className="flex flex-col gap-6">
        <TablePanel
          title={t('enquiries')}
          action={can('enquiries.create') && <Button onClick={() => show({ kind: 'enquiry' })}>{t('addEnquiry')}</Button>}
          head={[t('child'), t('class_'), t('contact'), t('phone'), t('source'), t('status'), t('actions')]}
          empty={t('noEnquiries')}
          rows={enquiries.data.items.map((e) => ({ key: e.id, cells: [e.childName, e.className, e.contactName, e.contactPhone, t(e.source), t(e.status),
            manage && (e.status === 'NEW' || e.status === 'CONTACTED' || e.status === 'VISIT_SCHEDULED') && (
              <span className="flex flex-wrap gap-2">
                {e.status === 'NEW' && <Button variant="secondary" onClick={() => act.mutate({ path: `/enquiries/${e.id}/transitions`, body: { to: 'CONTACTED' } })}>{t('markContacted')}</Button>}
                {e.status === 'CONTACTED' && <Button variant="secondary" onClick={() => act.mutate({ path: `/enquiries/${e.id}/transitions`, body: { to: 'VISIT_SCHEDULED' } })}>{t('scheduleVisit')}</Button>}
                <Button variant="secondary" onClick={() => setFollowing(e)}>{t('followUp')}</Button>
                <Button variant="secondary" onClick={() => show({ kind: 'convert', enquiry: e })}>{t('convert')}</Button>
                <Button variant="secondary" onClick={() => show({ kind: 'close', enquiry: e })}>{t('close')}</Button>
              </span>
            ),
          ] }))}
        />
        {!open && <FormError error={act.error} />}
        {applications.data && (
          <TablePanel
            title={t('applications')}
            head={[t('number'), t('applicant'), t('class_'), t('status')]}
            empty={t('noApplications')}
            rows={applications.data.items.map((a) => ({ key: a.id, cells: [
              <Link key="l" href={`/app/admissions/${a.id}`} className="text-board underline">{a.applicationNo}</Link>,
              a.applicantName, a.className, t(a.status),
            ] }))}
          />
        )}
        {cycles.data && (
          <TablePanel
            title={t('cycles')}
            action={can('admission_cycles.manage') && openYears.length > 0 && (
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => show({ kind: 'cycle' })}>{t('addCycle')}</Button>
                <Button variant="secondary" onClick={() => show({ kind: 'document' })}>{t('addDocumentType')}</Button>
              </div>
            )}
            head={[t('cycleName'), t('opens'), t('closes'), t('seats'), t('funnel'), t('actions')]}
            empty={t('noCycles')}
            rows={cycles.data.items.map((x) => ({ key: x.id, cells: [x.name, x.opensOn, x.closesOn,
              x.seats.length === 0 ? t('noSeats') : <ul key="s">{x.seats.map((s) => <li key={s.classId}>{t('seatLine', { className: s.className, taken: s.taken, seats: s.seats })}</li>)}</ul>,
              <Funnel key="f" cycleId={x.id} />,
              can('admission_cycles.manage') && <Button variant="secondary" onClick={() => show({ kind: 'seats', cycle: x })}>{t('setSeats')}</Button>,
            ] }))}
          />
        )}
      </div>
      <FollowUp enquiry={following} onClose={() => setFollowing(null)} />
      <Dialog title={title} open={open !== null} onClose={() => setOpen(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); submit(new FormData(e.currentTarget)); }}>
          {open?.kind === 'enquiry' && (
            <>
              <Field label={t('childName')} name="childName" required />
              <Select label={t('class_')} name="classId">{classes.data.items.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</Select>
              <Select label={t('year')} name="academicYearId">{openYears.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}</Select>
              <Field label={t('contactName')} name="contactName" required />
              <Field label={t('phone')} name="contactPhone" type="tel" placeholder="+919876543210" required />
              <Field label={t('email')} name="contactEmail" type="email" />
              <Select label={t('source')} name="source" defaultValue="WALK_IN">{enquirySources.map((s) => <option key={s} value={s}>{t(s)}</option>)}</Select>
            </>
          )}
          {open?.kind === 'cycle' && (
            <>
              <Field label={t('cycleName')} name="name" required />
              <Select label={t('year')} name="academicYearId">{openYears.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}</Select>
              <Field label={t('opens')} name="opensOn" type="date" required />
              <Field label={t('closes')} name="closesOn" type="date" required />
            </>
          )}
          {open?.kind === 'document' && <Field label={t('documentName')} name="name" required minLength={3} />}
          {open?.kind === 'seats' && classes.data.items.map((k) => (
            <Field key={k.id} label={k.name} name={k.id} type="number" min={0} defaultValue={open.cycle.seats.find((s) => s.classId === k.id)?.seats ?? ''} />
          ))}
          {open?.kind === 'close' && <Field label={t('lostReason')} name="lostReason" required />}
          {open?.kind === 'convert' && (
            cycles.data && cycles.data.items.length > 0
              ? <Select label={t('cycle')} name="admissionCycleId">{cycles.data.items.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>
              : <p className="text-sm">{t('noCycles')}</p>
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
