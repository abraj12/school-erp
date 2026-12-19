'use client';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { LoadError, Loading, PageTitle, Panel } from '@/components/ui';
import { api } from '@/lib/api';

interface Health {
  queue: { waiting: number; oldestWaitingMinutes: number; failing: number };
  messages: { queued: number; failedLastDay: number };
  integrations: { provider: string; enabled: boolean }[];
  lastBackup: { kind: string; status: string; startedAt: string } | null;
  healthy: boolean;
}

export default function SystemHealthPage() {
  const t = useTranslations('systemHealth');
  const q = useQuery({ queryKey: ['system-health'], refetchInterval: 30_000, queryFn: () => api<Health>('/system/health') });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  const h = q.data;
  const row = (label: string, value: string | number) => (
    <div className="flex justify-between gap-4 border-b border-line py-2 text-sm last:border-0"><dt>{label}</dt><dd className="font-medium">{value}</dd></div>
  );
  return (
    <>
      <PageTitle>{t('title')}</PageTitle>
      <p role="status" className="mb-4 text-sm font-semibold">{h.healthy ? t('healthy') : t('attention')}</p>
      <div className="grid gap-4 md:grid-cols-2">
        <Panel>
          <h2 className="mb-2 text-lg font-semibold">{t('queue')}</h2>
          <dl>
            {row(t('waiting'), h.queue.waiting)}
            {row(t('oldest'), t('minutes', { n: h.queue.oldestWaitingMinutes }))}
            {row(t('failing'), h.queue.failing)}
          </dl>
        </Panel>
        <Panel>
          <h2 className="mb-2 text-lg font-semibold">{t('messages')}</h2>
          <dl>
            {row(t('queued'), h.messages.queued)}
            {row(t('failedDay'), h.messages.failedLastDay)}
          </dl>
        </Panel>
        <Panel>
          <h2 className="mb-2 text-lg font-semibold">{t('integrations')}</h2>
          <dl>{h.integrations.length === 0 ? <p className="text-sm text-ink-soft">{t('noIntegrations')}</p> : h.integrations.map((i) => row(i.provider, i.enabled ? t('on') : t('off')))}</dl>
        </Panel>
        <Panel>
          <h2 className="mb-2 text-lg font-semibold">{t('backup')}</h2>
          {h.lastBackup ? <dl>{row(h.lastBackup.kind, `${h.lastBackup.status}, ${h.lastBackup.startedAt.slice(0, 16).replace('T', ' ')}`)}</dl> : <p className="text-sm text-ink-soft">{t('noBackup')}</p>}
        </Panel>
      </div>
    </>
  );
}
