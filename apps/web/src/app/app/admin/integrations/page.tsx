'use client';
import type { IntegrationView } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { LoadError, Loading, PageTitle, Panel } from '@/components/ui';
import { list } from '@/lib/learning';

/** Which outside services are connected. Keys and passwords are set on the server and are never shown here. */
export default function IntegrationsPage() {
  const t = useTranslations('integrations');
  const q = useQuery({ queryKey: ['integration-status'], queryFn: list<IntegrationView>('/integrations/status') });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <>
      <PageTitle help={t('help')}>{t('title')}</PageTitle>
      <Panel className="!p-0">
        <ul className="divide-y divide-line">
          {q.data.items.map((i) => (
            <li key={i.key} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 text-sm">
              <span className="min-w-0 max-w-[60ch]">
                <span className="block font-semibold">{i.name}</span>
                <span className="block text-ink-soft">{i.what}</span>
                {i.howTo && <span className="mt-1 block">{i.howTo}</span>}
              </span>
              <span role="status" className={i.state === 'CONNECTED' ? 'font-semibold text-board' : 'font-semibold text-alarm'}>{t(i.state)}</span>
            </li>
          ))}
        </ul>
      </Panel>
    </>
  );
}
