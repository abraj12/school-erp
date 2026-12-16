'use client';
import type { EmployeeView, WorkOrderView } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { TablePanel } from '@/components/table';
import { Button, LoadError, Loading, PageTitle } from '@/components/ui';
import { list } from '@/lib/learning';
import { useForms } from '@/components/ops';

export default function RepairsPage() {
  const t = useTranslations('ops');
  const f = useForms();
  const orders = useQuery({ queryKey: ['work-orders'], queryFn: list<WorkOrderView>('/work-orders') });
  const staff = useQuery({ queryKey: ['employees'], queryFn: list<EmployeeView>('/employees') });
  const error = orders.error ?? staff.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (!orders.data || !staff.data) return <Loading />;
  const people = staff.data.items.filter((e) => e.status !== 'EXITED').map((e) => ({ value: e.id, label: [e.firstName, e.lastName].filter(Boolean).join(' ') }));
  return (
    <>
      <PageTitle>{t('repairs')}</PageTitle>
      <TablePanel
        title={t('allRepairs')}
        head={[t('number'), t('whatIsWrong'), t('howUrgent'), t('with'), t('status'), t('actions')]}
        empty={t('noRepairs')}
        rows={orders.data.items.map((w) => ({ key: w.id, cells: [w.woNo, w.description, t(w.priority), w.assignee ?? '', t(w.status),
          <span key="a" className="flex flex-wrap gap-2">
            {['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'WAITING'].includes(w.status) && <Button variant="secondary" onClick={() => f.show({ title: t('giveRepair', { number: w.woNo }), path: `/work-orders/${w.id}/assign`, fields: [{ name: 'who', label: t('name'), options: people }], body: (v) => ({ employeeId: v.who }) })}>{t('assign')}</Button>}
            {w.status === 'DONE' && <Button variant="secondary" onClick={() => f.act(`/work-orders/${w.id}/verify`)}>{t('signOff')}</Button>}
          </span>,
        ] }))}
      />
      {f.ui}
    </>
  );
}
