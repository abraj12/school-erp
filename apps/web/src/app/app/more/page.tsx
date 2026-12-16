'use client';
import type { EmployeeView, LabBookingView, LabView, ReportScheduleView, StaffReviewView } from '@erp/contracts';
import { reportKinds } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { opts, useForms } from '@/components/ops';
import { TablePanel } from '@/components/table';
import { Button, LoadError, Loading, PageTitle } from '@/components/ui';
import { dateTime, inIndia, list, useCan, useSend } from '@/lib/learning';

export default function LabsReviewsReportsPage() {
  const t = useTranslations('engage');
  const can = useCan();
  const f = useForms();
  const remove = useSend();
  const labs = useQuery({ queryKey: ['labs'], queryFn: list<LabView>('/labs') });
  const bookings = useQuery({ queryKey: ['lab-bookings'], queryFn: list<LabBookingView>('/lab-bookings') });
  const mine = useQuery({ queryKey: ['my-staff-reviews'], queryFn: list<StaffReviewView>('/me/staff-reviews') });
  const all = useQuery({ queryKey: ['staff-reviews'], enabled: can('staff_reviews.manage'), queryFn: list<StaffReviewView>('/staff-reviews') });
  const staff = useQuery({ queryKey: ['employees'], enabled: can('staff_reviews.manage'), queryFn: list<EmployeeView>('/employees') });
  const schedules = useQuery({ queryKey: ['report-schedules'], enabled: can('reports.schedule'), queryFn: list<ReportScheduleView>('/report-schedules') });
  const error = labs.error ?? bookings.error ?? mine.error ?? all.error ?? schedules.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (!labs.data || !bookings.data || !mine.data) return <Loading />;
  const people = (staff.data?.items ?? []).filter((e) => e.status !== 'EXITED').map((e) => ({ id: e.id, name: [e.firstName, e.lastName].filter(Boolean).join(' ') }));
  return (
    <>
      <PageTitle>{t('more')}</PageTitle>
      <div className="flex flex-col gap-6">
        <TablePanel
          title={t('labBookings')}
          action={
            <span className="flex flex-wrap gap-2">
              {labs.data.items.length > 0 && <Button onClick={() => f.show({
                title: t('bookLab'), path: '/lab-bookings',
                fields: [{ name: 'lab', label: t('lab'), options: opts(labs.data!.items) }, { name: 'from', label: t('startsAt'), type: 'datetime-local' }, { name: 'to', label: t('endsAt'), type: 'datetime-local' }, { name: 'purpose', label: t('purpose') }],
                body: (v) => ({ labId: v.lab, startsAt: inIndia(v.from!), endsAt: inIndia(v.to!), purpose: v.purpose }),
              })}>{t('bookLab')}</Button>}
              {can('labs.manage') && <Button variant="secondary" onClick={() => f.show({ title: t('addLab'), path: '/labs', fields: [{ name: 'name', label: t('name') }], body: (v) => ({ name: v.name }) })}>{t('addLab')}</Button>}
            </span>
          }
          head={[t('lab'), t('startsAt'), t('purpose')]}
          empty={t('noLabBookings')}
          rows={bookings.data.items.map((b) => ({ key: b.id, cells: [b.lab, dateTime.format(new Date(b.startsAt)), b.purpose] }))}
        />
        {mine.data.items.length > 0 && (
          <TablePanel
            title={t('myReviews')}
            head={[t('period'), t('name'), t('status'), t('selfPart'), t('reviewPart'), t('actions')]}
            empty=""
            rows={mine.data.items.map((r) => ({ key: r.id, cells: [r.period, r.employee, t(r.status), r.selfText ?? '', r.reviewText ?? '',
              r.role === 'SUBJECT' && r.status === 'SELF_DUE' ? <Button key="s" variant="secondary" onClick={() => f.show({ title: t('writeSelf'), path: `/me/staff-reviews/${r.id}/self`, fields: [{ name: 'text', label: t('selfPrompt'), type: 'textarea' }], body: (v) => ({ text: v.text }) })}>{t('writeSelf')}</Button>
              : r.role === 'REVIEWER' && r.status === 'REVIEW_DUE' && <Button key="r" variant="secondary" onClick={() => f.show({ title: t('writeReview'), path: `/me/staff-reviews/${r.id}/review`, fields: [{ name: 'text', label: t('reviewPrompt'), type: 'textarea' }], body: (v) => ({ text: v.text }) })}>{t('writeReview')}</Button>,
            ] }))}
          />
        )}
        {all.data && (
          <TablePanel
            title={t('allReviews')}
            action={people.length > 1 && <Button variant="secondary" onClick={() => f.show({
              title: t('startReview'), path: '/staff-reviews',
              fields: [{ name: 'who', label: t('whoIsReviewed'), options: opts(people) }, { name: 'by', label: t('whoReviews'), options: opts([...people].reverse()) }, { name: 'period', label: t('period') }],
              body: (v) => ({ employeeId: v.who, reviewerEmployeeId: v.by, period: v.period }),
            })}>{t('startReview')}</Button>}
            head={[t('period'), t('name'), t('reviewer'), t('status'), t('actions')]}
            empty={t('noReviews')}
            rows={all.data.items.map((r) => ({ key: r.id, cells: [r.period, r.employee, r.reviewer, t(r.status),
              r.status === 'DONE' && <Button key="s" variant="secondary" onClick={() => f.act(`/staff-reviews/${r.id}/share`)}>{t('shareReview')}</Button>,
            ] }))}
          />
        )}
        {schedules.data && (
          <TablePanel
            title={t('scheduledReports')}
            action={<Button variant="secondary" onClick={() => f.show({
              title: t('addSchedule'), path: '/report-schedules',
              fields: [{ name: 'report', label: t('report'), options: reportKinds.map((k) => ({ value: k, label: t(k) })) }, { name: 'day', label: t('everyWeekOn'), value: '1', options: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ value: String(d), label: t(`day${d}`) })) }],
              body: (v) => ({ report: v.report, weekday: Number(v.day) }),
            })}>{t('addSchedule')}</Button>}
            head={[t('report'), t('everyWeekOn'), t('actions')]}
            empty={t('noSchedules')}
            rows={schedules.data.items.map((s) => ({ key: s.id, cells: [t(s.report), t(`day${s.weekday}`),
              <Button key="x" variant="secondary" onClick={() => remove.mutate({ path: `/report-schedules/${s.id}`, method: 'DELETE' })}>{t('stopReport')}</Button>,
            ] }))}
          />
        )}
      </div>
      {f.ui}
    </>
  );
}
