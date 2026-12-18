'use client';
import type { LeaveRequestView, Page } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useForms } from '@/components/ops';
import { Button, Panel } from '@/components/ui';
import { api } from '@/lib/api';

/** A parent tells the school their child will be away, and can withdraw a request the office has not yet decided. */
export function LeaveRequests({ studentId }: { studentId: string }) {
  const t = useTranslations('portalLeave');
  const f = useForms();
  const q = useQuery({ queryKey: ['child-leave', studentId], queryFn: () => api<Page<LeaveRequestView>>(`/me/children/${studentId}/leave-requests`) });
  return (
    <Panel>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{t('title')}</h2>
        <Button
          variant="secondary"
          onClick={() => f.show({
            title: t('ask'), path: `/me/children/${studentId}/leave-requests`,
            fields: [{ name: 'from', label: t('from'), type: 'date' }, { name: 'to', label: t('to'), type: 'date' }, { name: 'reason', label: t('reason'), type: 'textarea' }],
            body: (v) => ({ from: v.from, to: v.to, reason: v.reason }),
          })}
        >
          {t('ask')}
        </Button>
      </div>
      {f.ui}
      {!q.data || q.data.items.length === 0 ? (
        <p className="mt-3 text-sm text-ink-soft">{t('none')}</p>
      ) : (
        <ul className="mt-3 divide-y divide-line">
          {q.data.items.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <span>
                {r.from === r.to ? r.from : `${r.from} to ${r.to}`}
                <span className="block text-ink-soft">{r.reason}</span>
              </span>
              <span className="flex items-center gap-3">
                <span className="font-semibold">{t(r.status)}</span>
                {r.status === 'PENDING' && <Button variant="secondary" onClick={() => f.act(`/me/leave-requests/${r.id}/cancel`)}>{t('withdraw')}</Button>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
