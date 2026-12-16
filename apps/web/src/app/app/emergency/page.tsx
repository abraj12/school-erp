'use client';
import type { EmergencyBroadcastView } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { TablePanel } from '@/components/table';
import { Button, LoadError, Loading, PageTitle } from '@/components/ui';
import { list, dateTime } from '@/lib/learning';
import { useForms } from '@/components/ops';

export default function EmergencyPage() {
  const t = useTranslations('ops');
  const f = useForms();
  const q = useQuery({ queryKey: ['emergency-broadcasts'], queryFn: list<EmergencyBroadcastView>('/emergency-broadcasts') });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <>
      <PageTitle help={t('emergencyHelp')}>{t('emergency')}</PageTitle>
      <TablePanel
        title={t('alertsSent')}
        action={<Button variant="danger" onClick={() => f.show({
          title: t('newAlert'), path: '/emergency-broadcasts', submit: t('sendAlertNow'),
          fields: [{ name: 'title', label: t('subject') }, { name: 'body', label: t('message'), type: 'textarea' }, { name: 'parents', label: t('toAllParents'), type: 'checkbox' }, { name: 'staff', label: t('toAllStaff'), type: 'checkbox' }],
          body: (v) => ({ title: v.title, body: v.body, toGuardians: v.parents === 'on', toStaff: v.staff === 'on' }),
        })}>{t('newAlert')}</Button>}
        head={[t('subject'), t('message'), t('sent')]}
        empty={t('noAlerts')}
        rows={q.data.items.map((b) => ({ key: b.id, cells: [b.title, b.body, dateTime.format(new Date(b.sentAt))] }))}
      />
      {f.ui}
    </>
  );
}
