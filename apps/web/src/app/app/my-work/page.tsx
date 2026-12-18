'use client';
import type { StaffDocumentView, DutyView, InventoryItemView, MyLeave, Page, PayslipView, VisitView, WorkOrderView, ComplaintListItem, LoanView } from '@erp/contracts';
import { complaintCategories, staffAttendanceStatuses } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useDownload } from '@/components/documents';
import { TablePanel } from '@/components/table';
import { Button, LoadError, Loading, PageTitle } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { list, dateTime } from '@/lib/learning';
import { rupees } from '@/lib/money';
import { useForms } from '@/components/ops';

/** For people without a staff record the staff-only endpoints answer 404; those panels are simply not shown. */
function own<T>(path: string) {
  return async (): Promise<T | null> => {
    try {
      return await api<T>(path);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  };
}

function MyDocumentFile({ id, name }: { id: string; name: string }) {
  const download = useDownload();
  return <Button variant="secondary" aria-label={`Download ${name}`} onClick={() => download.mutate(id)}>{name}</Button>;
}

export default function MyWorkPage() {
  const t = useTranslations('ops');
  const f = useForms();
  const leave = useQuery({ queryKey: ['my-leave'], queryFn: own<MyLeave>('/me/leave') });
  const slips = useQuery({ queryKey: ['my-payslips'], queryFn: own<Page<PayslipView>>('/me/payslips') });
  const docs = useQuery({ queryKey: ['my-documents'], queryFn: list<StaffDocumentView>('/me/documents'), retry: false });
  const duties = useQuery({ queryKey: ['my-duties'], queryFn: list<DutyView>('/me/duties') });
  const visits = useQuery({ queryKey: ['my-visits'], queryFn: list<VisitView>('/me/visits') });
  const repairs = useQuery({ queryKey: ['my-work-orders'], queryFn: list<WorkOrderView>('/me/work-orders') });
  const loans = useQuery({ queryKey: ['my-loans'], queryFn: list<LoanView>('/me/loans') });
  const complaints = useQuery({ queryKey: ['my-complaints'], queryFn: list<ComplaintListItem>('/me/complaints') });
  const stock = useQuery({ queryKey: ['inventory-items'], queryFn: list<InventoryItemView>('/inventory-items') });
  const error = leave.error ?? slips.error ?? duties.error ?? visits.error ?? repairs.error ?? loans.error ?? complaints.error ?? stock.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (leave.data === undefined || slips.data === undefined || !duties.data || !visits.data || !repairs.data || !loans.data || !complaints.data || !stock.data) return <Loading />;
  const consumables = stock.data.items.filter((i) => i.kind === 'CONSUMABLE');
  return (
    <>
      <PageTitle>{t('myWork')}</PageTitle>
      <div className="flex flex-col gap-6">
        {visits.data.items.length > 0 && (
          <TablePanel
            title={t('visitorsForYou')}
            head={[t('visitor'), t('purpose'), t('actions')]}
            empty=""
            rows={visits.data.items.map((v) => ({ key: v.id, cells: [v.visitor, v.purpose,
              <span key="a" className="flex gap-2">
                <Button variant="secondary" onClick={() => f.act(`/me/visits/${v.id}/decision`, { approve: true })}>{t('letIn')}</Button>
                <Button variant="secondary" onClick={() => f.act(`/me/visits/${v.id}/decision`, { approve: false })}>{t('turnAway')}</Button>
              </span>,
            ] }))}
          />
        )}
        {leave.data && (
          <TablePanel
            title={t('myLeave')}
            action={
              <span className="flex flex-wrap gap-2">
                {leave.data.balances.length > 0 && <Button onClick={() => f.show({
                  title: t('askLeave'), path: '/me/leave-requests',
                  fields: [{ name: 'type', label: t('leaveType'), options: leave.data!.balances.map((b) => ({ value: b.id, label: `${b.name} (${t('daysLeft', { days: b.remaining })})` })) }, { name: 'from', label: t('firstDay'), type: 'date' }, { name: 'to', label: t('lastDay'), type: 'date' }, { name: 'half', label: t('halfDay'), type: 'checkbox' }, { name: 'reason', label: t('reason') }],
                  body: (v) => ({ leaveTypeId: v.type, fromDate: v.from, toDate: v.to, halfDay: v.half === 'on', reason: v.reason }),
                })}>{t('askLeave')}</Button>}
                <Button variant="secondary" onClick={() => f.show({
                  title: t('askCorrection'), path: '/me/regularisations',
                  fields: [{ name: 'date', label: t('date'), type: 'date' }, { name: 'status', label: t('shouldBe'), options: staffAttendanceStatuses.map((s) => ({ value: s, label: t(s) })) }, { name: 'reason', label: t('reason') }],
                  body: (v) => ({ date: v.date, requested: v.status, reason: v.reason }),
                })}>{t('askCorrection')}</Button>
              </span>
            }
            head={[t('leaveType'), t('firstDay'), t('lastDay'), t('days'), t('status'), t('actions')]}
            empty={t('noLeave')}
            rows={leave.data.requests.map((r) => ({ key: r.id, cells: [r.type, r.fromDate, r.toDate, r.days, t(r.status),
              (r.status === 'PENDING' || r.status === 'APPROVED') && <Button key="c" variant="secondary" onClick={() => f.act(`/staff-leave-requests/${r.id}/cancel`)}>{t('cancelLeaveFor', { date: r.fromDate })}</Button>,
            ] }))}
          />
        )}
        {docs.data && docs.data.items.length > 0 && (
          <TablePanel
            title={t('myDocuments')}
            head={[t('docKind'), t('docRef'), t('docExpires'), t('docStatus'), t('docFile')]}
            empty={t('noMyDocuments')}
            rows={docs.data.items.map((d) => ({ key: d.id, cells: [d.kind, d.reference ?? '', d.expiresOn ?? t('docNoExpiry'), t(`doc${d.status}`),
              d.file && d.file.scan === 'CLEAN' ? <MyDocumentFile key="f" id={d.file.id} name={d.file.name} /> : d.file ? d.file.scan : '',
            ] }))}
          />
        )}
        {slips.data && (
          <TablePanel
            title={t('myPayslips')}
            head={[t('month'), t('gross'), t('deductions'), t('net'), t('payslipPdf')]}
            empty={t('noPayslips')}
            rows={slips.data.items.map((p) => ({ key: p.id, cells: [p.month, rupees(p.gross), rupees(p.deductions), rupees(p.net), <a key="pdf" className="text-board underline" href={`/api/v1/me/payslips/${p.id}/pdf`} download aria-label={t('myPayslipFor', { month: p.month })}>{t('payslipPdf')}</a>] }))}
          />
        )}
        <TablePanel
          title={t('myDuties')}
          head={[t('duty'), t('starts'), t('place')]}
          empty={t('noDuties')}
          rows={duties.data.items.map((d) => ({ key: d.id, cells: [t(d.duty), dateTime.format(new Date(d.startsAt)), d.location ?? ''] }))}
        />
        <TablePanel
          title={t('myRepairs')}
          action={
            <span className="flex flex-wrap gap-2">
              <Button onClick={() => f.show({
                title: t('reportRepair'), path: '/work-orders',
                fields: [{ name: 'description', label: t('whatIsWrong') }, { name: 'priority', label: t('howUrgent'), value: 'NORMAL', options: (['LOW', 'NORMAL', 'HIGH', 'EMERGENCY'] as const).map((p) => ({ value: p, label: t(p) })) }],
                body: (v) => ({ description: v.description, priority: v.priority }),
              })}>{t('reportRepair')}</Button>
              {consumables.length > 0 && <Button variant="secondary" onClick={() => f.show({
                title: t('askStock'), path: '/item-requests',
                fields: [{ name: 'item', label: t('item'), options: consumables.map((i) => ({ value: i.id, label: `${i.name} (${i.unit})` })) }, { name: 'quantity', label: t('quantity'), type: 'number' }, { name: 'purpose', label: t('purpose') }],
                body: (v) => ({ itemId: v.item, quantity: Number(v.quantity), purpose: v.purpose }),
              })}>{t('askStock')}</Button>}
              <Button variant="secondary" onClick={() => f.show({
                title: t('askPurchase'), path: '/purchase-requisitions',
                fields: [{ name: 'what', label: t('whatToBuy') }, { name: 'quantity', label: t('quantity'), type: 'number' }, { name: 'why', label: t('whyNeeded') }],
                body: (v) => ({ items: [{ description: v.what, quantity: Number(v.quantity) }], justification: v.why }),
              })}>{t('askPurchase')}</Button>
            </span>
          }
          head={[t('number'), t('whatIsWrong'), t('status'), t('actions')]}
          empty={t('noRepairsForYou')}
          rows={repairs.data.items.map((w) => ({ key: w.id, cells: [w.woNo, w.description, t(w.status),
            w.status !== 'DONE' && <Button key="d" variant="secondary" onClick={() => f.show({
              title: t('updateRepair'), path: `/me/work-orders/${w.id}/status`,
              fields: [{ name: 'to', label: t('status'), options: (['IN_PROGRESS', 'WAITING', 'DONE'] as const).map((s) => ({ value: s, label: t(s) })) }, { name: 'note', label: t('note') }],
              body: (v) => ({ to: v.to, note: v.note }),
            })}>{t('updateRepair')}</Button>,
          ] }))}
        />
        {loans.data.items.length > 0 && (
          <TablePanel
            title={t('myBooks')}
            head={[t('bookTitle'), t('due')]}
            empty=""
            rows={loans.data.items.map((l) => ({ key: l.id, cells: [l.title, l.dueOn] }))}
          />
        )}
        <TablePanel
          title={t('myComplaints')}
          action={<Button variant="secondary" onClick={() => f.show({
            title: t('raiseComplaint'), path: '/me/complaints',
            fields: [{ name: 'category', label: t('about'), options: complaintCategories.map((k) => ({ value: k, label: t(k) })) }, { name: 'subject', label: t('subject') }, { name: 'description', label: t('whatHappened'), type: 'textarea' }, { name: 'confidential', label: t('confidentialBox'), type: 'checkbox' }],
            body: (v) => ({ category: v.category, subject: v.subject, description: v.description, confidential: v.confidential === 'on' }),
          })}>{t('raiseComplaint')}</Button>}
          head={[t('number'), t('subject'), t('status')]}
          empty={t('noComplaintsYours')}
          rows={complaints.data.items.map((c) => ({ key: c.id, cells: [c.ticketNo, c.subject, t(c.status)] }))}
        />
      </div>
      {f.ui}
    </>
  );
}
