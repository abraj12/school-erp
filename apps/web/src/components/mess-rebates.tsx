'use client';
import type { MealRebateView } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { opts, useForms } from '@/components/ops';
import { TablePanel } from '@/components/table';
import { Button, LoadError, Loading } from '@/components/ui';
import { list } from '@/lib/learning';

type Forms = ReturnType<typeof useForms>;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

/** Days a child is away and should not be charged for meals. The Principal agrees before a rebate counts. */
export function Rebates({ f, students }: { f: Forms; students: { id: string; name: string }[] }) {
  const t = useTranslations('rebates');
  const q = useQuery({ queryKey: ['meal-rebates'], queryFn: list<MealRebateView>('/mess/rebates') });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <TablePanel
      title={t('title')}
      action={<Button variant="secondary" onClick={() => f.show({
        title: t('add'), path: '/mess/rebates',
        fields: [{ name: 'student', label: t('student'), options: opts(students) }, { name: 'from', label: t('from'), type: 'date', value: today() }, { name: 'until', label: t('until'), type: 'date', value: today() }, { name: 'reason', label: t('reason') }],
        body: (v) => ({ studentId: v.student, from: v.from, until: v.until, reason: v.reason }),
      })}>{t('add')}</Button>}
      head={[t('student'), t('from'), t('until'), t('reason'), t('status')]}
      empty={t('none')}
      rows={q.data.items.map((r) => ({ key: r.id, cells: [r.student, r.from, r.until, r.reason, t(r.status)] }))}
    />
  );
}
