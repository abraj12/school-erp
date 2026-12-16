'use client';
import type { Page } from '@erp/contracts';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button, Field, LoadError, Loading, PageTitle, Panel } from '@/components/ui';
import { api } from '@/lib/api';

interface Row {
  id: string;
  seq: string;
  occurredAt: string;
  action: string;
  entityType: string;
  reason: string | null;
}
const when = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });

export default function AuditPage() {
  const t = useTranslations('audit');
  const [action, setAction] = useState('');
  const events = useInfiniteQuery({
    queryKey: ['audit', action],
    staleTime: 0,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const q = new URLSearchParams();
      if (pageParam) q.set('cursor', pageParam);
      if (action) q.set('action', action);
      return api<Page<Row>>(`/audit-events?${q}`);
    },
    getNextPageParam: (last) => last.nextCursor,
  });
  const integrity = useQuery({
    queryKey: ['audit-integrity'],
    staleTime: 0,
    queryFn: () => api<{ intact: boolean; firstBrokenSeq: string | null }>('/audit/integrity'),
  });
  if (events.error) return <LoadError error={events.error} retry={() => void events.refetch()} />;
  if (!events.data) return <Loading />;
  const rows = events.data.pages.flatMap((p) => p.items);
  const columns = ['when', 'action', 'what', 'reason'] as const;
  return (
    <>
      <PageTitle
        help={
          integrity.data &&
          (integrity.data.intact ? (
            t('intact')
          ) : (
            <span className="text-alarm">{t('broken', { seq: integrity.data.firstBrokenSeq ?? '' })}</span>
          ))
        }
      >
        {t('title')}
      </PageTitle>
      <form
        className="mb-4 flex max-w-md items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setAction(String(new FormData(e.currentTarget).get('action')).trim());
        }}
      >
        <div className="flex-1">
          <Field label={t('filter')} name="action" />
        </div>
        <Button type="submit" variant="secondary">{t('apply')}</Button>
      </form>
      <Panel className="overflow-x-auto !p-0">
        {rows.length === 0 ? (
          <p className="p-6 text-sm text-ink-soft">{t('empty')}</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line">
              <tr>
                {columns.map((k) => (
                  <th key={k} scope="col" className="px-4 py-3 font-semibold">{t(k)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-line last:border-0">
                  <td className="whitespace-nowrap px-4 py-3">{when.format(new Date(r.occurredAt))}</td>
                  <td className="px-4 py-3">{r.action}</td>
                  <td className="px-4 py-3">{r.entityType}</td>
                  <td className="px-4 py-3">{r.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
      {events.hasNextPage && (
        <Button variant="secondary" className="mt-4" onClick={() => void events.fetchNextPage()}>{t('loadMore')}</Button>
      )}
    </>
  );
}
