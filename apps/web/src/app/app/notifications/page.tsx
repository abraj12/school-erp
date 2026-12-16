'use client';
import type { NotificationList } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Button, FormError, LoadError, Loading, PageTitle, Panel } from '@/components/ui';
import { api } from '@/lib/api';

export default function NotificationsPage() {
  const t = useTranslations('notifications');
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['notifications'], staleTime: 0, refetchInterval: 15_000, queryFn: () => api<NotificationList>('/me/notifications') });
  const read = useMutation({
    mutationFn: (id: string) => api(`/me/notifications/${id}/read`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <>
      <PageTitle help={q.data.unread > 0 ? t('unread', { count: q.data.unread }) : undefined}>{t('title')}</PageTitle>
      <FormError error={read.error} />
      <Panel>
        {q.data.items.length === 0 ? (
          <p className="text-sm text-ink-soft">{t('none')}</p>
        ) : (
          <ul className="divide-y divide-line">
            {q.data.items.map((n) => (
              <li key={n.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm">
                <div className="min-w-0 max-w-[70ch]">
                  <div className={n.read ? '' : 'font-semibold'}>{n.title}</div>
                  <p className="mt-1 whitespace-pre-line text-ink-soft">{n.body}</p>
                </div>
                {!n.read && <Button variant="secondary" onClick={() => read.mutate(n.id)}>{t('markRead')}</Button>}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
