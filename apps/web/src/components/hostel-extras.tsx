'use client';
import type { ComplaintListItem, HostelDepositView, HostelInspectionView, HostelLeaveView } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { paiseOf, useForms } from '@/components/ops';
import { TablePanel } from '@/components/table';
import { Button, LoadError, Loading } from '@/components/ui';
import { dateTime, inIndia, list } from '@/lib/learning';
import { rupees } from '@/lib/money';

type Forms = ReturnType<typeof useForms>;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

/** Outings and home leave: the warden asks, the parent agrees in the portal, the warden records the child going and coming back. */
export function Leaves({ hostelId, f, residents }: { hostelId: string; f: Forms; residents: { id: string; student: string; status: string }[] }) {
  const t = useTranslations('hostelcare');
  const q = useQuery({ queryKey: ['hostel-leaves', hostelId], queryFn: list<HostelLeaveView>(`/hostels/${hostelId}/leaves`) });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  const living = residents.filter((r) => r.status === 'ACTIVE');
  return (
    <TablePanel
      title={t('leaves')}
      action={living.length > 0 && <Button variant="secondary" onClick={() => f.show({
        title: t('askLeave'), path: '', pathOf: (v) => `/hostel-admissions/${v.who}/leaves`,
        fields: [
          { name: 'who', label: t('child'), options: living.map((r) => ({ value: r.id, label: r.student })) },
          { name: 'kind', label: t('kind'), options: [{ value: 'OUTING', label: t('OUTING') }, { value: 'HOME_LEAVE', label: t('HOME_LEAVE') }] },
          { name: 'from', label: t('from'), type: 'datetime-local' }, { name: 'until', label: t('until'), type: 'datetime-local' },
          { name: 'where', label: t('destination') }, { name: 'why', label: t('reason') },
        ],
        body: (v) => ({ kind: v.kind, fromAt: inIndia(v.from!), untilAt: inIndia(v.until!), destination: v.where, reason: v.why }),
      })}>{t('askLeave')}</Button>}
      head={[t('child'), t('kind'), t('from'), t('until'), t('destination'), t('status'), t('actions')]}
      empty={t('noLeaves')}
      rows={q.data.items.map((l) => ({ key: l.id, cells: [l.student, t(l.kind), dateTime.format(new Date(l.fromAt)), dateTime.format(new Date(l.untilAt)), l.destination,
        l.overdue ? t('overdue') : t(`leave_${l.status}`),
        <span key="a" className="flex flex-wrap gap-2">
          {l.status === 'APPROVED' && <Button variant="secondary" aria-label={t('outNamed', { name: l.student })} onClick={() => f.act(`/hostel-leaves/${l.id}/out`)}>{t('markOut')}</Button>}
          {l.status === 'OUT' && <Button variant="secondary" aria-label={t('backNamed', { name: l.student })} onClick={() => f.act(`/hostel-leaves/${l.id}/back`)}>{t('markBack')}</Button>}
        </span>,
      ] }))}
    />
  );
}

/** What is held for each child, and the refund once they have left. Amounts are in rupees on screen and paise on the wire. */
export function Deposits({ hostelId, f, residents }: { hostelId: string; f: Forms; residents: { id: string; student: string; status: string }[] }) {
  const t = useTranslations('hostelcare');
  const q = useQuery({ queryKey: ['hostel-deposits', hostelId], queryFn: list<HostelDepositView>(`/hostels/${hostelId}/deposits`) });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  const eligible = residents.filter((r) => r.status === 'APPROVED' || r.status === 'ACTIVE');
  const methods = ['CASH', 'CHEQUE', 'DD', 'BANK_TRANSFER', 'UPI_COUNTER', 'POS'] as const;
  return (
    <TablePanel
      title={t('deposits')}
      action={eligible.length > 0 && <Button variant="secondary" onClick={() => f.show({
        title: t('takeDeposit'), path: '', pathOf: (v) => `/hostel-admissions/${v.who}/deposit`,
        fields: [
          { name: 'who', label: t('child'), options: eligible.map((r) => ({ value: r.id, label: r.student })) },
          { name: 'amount', label: t('amountRupees'), type: 'number' },
          { name: 'method', label: t('method'), options: methods.map((m) => ({ value: m, label: t(`method_${m}`) })) },
          { name: 'on', label: t('receivedOn'), type: 'date', value: today() },
        ],
        body: (v) => ({ amount: paiseOf(v.amount!), method: v.method, receivedOn: v.on }),
      })}>{t('takeDeposit')}</Button>}
      head={[t('child'), t('amount'), t('status'), t('actions')]}
      empty={t('noDeposits')}
      rows={q.data.items.map((d) => ({ key: d.id, cells: [d.student, rupees(d.amount), d.status === 'REFUNDED' ? t('refundedOf', { back: rupees(d.refunded ?? 0), kept: rupees(d.deduction) }) : t(`deposit_${d.status}`),
        d.status === 'HELD' && (
          <Button key="r" variant="secondary" aria-label={t('refundNamed', { name: d.student })} onClick={() => f.show({
            title: t('refundFor', { name: d.student }), path: `/hostel-deposits/${d.id}/refund`,
            fields: [{ name: 'deduction', label: t('deductionRupees'), type: 'number', value: '0' }, { name: 'reason', label: t('deductionReason'), optional: true }],
            body: (v) => ({ deduction: paiseOf(v.deduction ?? '0'), ...(v.reason ? { reason: v.reason } : {}) }),
          })}>{t('refund')}</Button>
        ),
      ] }))}
    />
  );
}

export function Inspections({ hostelId, f }: { hostelId: string; f: Forms }) {
  const t = useTranslations('hostelcare');
  const q = useQuery({ queryKey: ['hostel-inspections', hostelId], queryFn: list<HostelInspectionView>(`/hostels/${hostelId}/inspections`) });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  const score = (name: string) => ({ name, label: t(name), type: 'number' as const, value: '4' });
  return (
    <TablePanel
      title={t('inspections')}
      action={<Button variant="secondary" onClick={() => f.show({
        title: t('addInspection'), path: `/hostels/${hostelId}/inspections`,
        fields: [{ name: 'date', label: t('date'), type: 'date', value: today() }, { name: 'area', label: t('area') }, score('cleanliness'), score('safety'), score('maintenance'), { name: 'notes', label: t('notes'), optional: true }],
        body: (v) => ({ date: v.date, area: v.area, cleanliness: Number(v.cleanliness), safety: Number(v.safety), maintenance: Number(v.maintenance), ...(v.notes ? { notes: v.notes } : {}) }),
      })}>{t('addInspection')}</Button>}
      head={[t('date'), t('area'), t('cleanliness'), t('safety'), t('maintenance'), t('by'), t('status')]}
      empty={t('noInspections')}
      rows={q.data.items.map((i) => ({ key: i.id, cells: [i.date, i.area, i.cleanliness, i.safety, i.maintenance, i.inspector, i.needsAttention ? t('needsAttention') : t('fine')] }))}
    />
  );
}

/** Hostel complaints come to the warden, who answers and moves them along. */
export function HostelComplaints({ f }: { f: Forms }) {
  const t = useTranslations('hostelcare');
  const q = useQuery({ queryKey: ['hostel-complaints'], queryFn: list<ComplaintListItem>('/hostel-complaints') });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <TablePanel
      title={t('complaints')}
      head={[t('number'), t('subject'), t('status'), t('actions')]}
      empty={t('noComplaints')}
      rows={q.data.items.map((c) => ({ key: c.id, cells: [c.ticketNo, c.subject, c.overdue ? t('overdue') : t(`complaint_${c.status}`),
        c.status !== 'RESOLVED' && c.status !== 'CLOSED' && (
          <span key="a" className="flex flex-wrap gap-2">
            <Button variant="secondary" aria-label={t('replyNamed', { name: c.ticketNo })} onClick={() => f.show({
              title: t('replyTo', { name: c.ticketNo }), path: `/hostel-complaints/${c.id}/messages`, fields: [{ name: 'body', label: t('reply'), type: 'textarea' }], body: (v) => ({ body: v.body, internal: false }),
            })}>{t('reply')}</Button>
            {c.status === 'OPEN' && <Button variant="secondary" aria-label={t('startNamed', { name: c.ticketNo })} onClick={() => f.act(`/hostel-complaints/${c.id}/status`, { to: 'IN_PROGRESS' })}>{t('start')}</Button>}
            <Button variant="secondary" aria-label={t('resolveNamed', { name: c.ticketNo })} onClick={() => f.act(`/hostel-complaints/${c.id}/status`, { to: 'RESOLVED' })}>{t('resolve')}</Button>
          </span>
        ),
      ] }))}
    />
  );
}
