'use client';
import type { Page } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { LoadError, Loading, PageTitle, Panel } from '@/components/ui';
import { api } from '@/lib/api';

interface RoleRow {
  id: string;
  name: string;
  isSystem: boolean;
  mfaRequired: boolean;
  permissions: { scope: string; permission: { key: string } }[];
}

export default function RolesPage() {
  const t = useTranslations('roles');
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api<Page<RoleRow>>('/roles') });
  if (roles.error) return <LoadError error={roles.error} retry={() => void roles.refetch()} />;
  if (!roles.data) return <Loading />;
  return (
    <>
      <PageTitle help={t('help')}>{t('title')}</PageTitle>
      <Panel className="!p-0">
        <ul className="divide-y divide-line">
          {roles.data.items.map((r) => (
            <li key={r.id}>
              <details className="px-4 py-3">
                <summary className="cursor-pointer text-sm">
                  <span className="font-semibold">{r.name}</span>
                  <span className="ml-3 text-ink-soft">{t(r.isSystem ? 'builtIn' : 'custom')}</span>
                  {r.mfaRequired && <span className="ml-3 text-ink-soft">{t('mfa')}</span>}
                </summary>
                {r.permissions.length === 0 ? (
                  <p className="mt-2 text-sm text-ink-soft">{t('none')}</p>
                ) : (
                  <ul className="mt-2 columns-1 gap-6 text-sm sm:columns-2">
                    {r.permissions.map((p) => (
                      <li key={`${p.permission.key}:${p.scope}`}>
                        {p.permission.key} ({p.scope})
                      </li>
                    ))}
                  </ul>
                )}
              </details>
            </li>
          ))}
        </ul>
      </Panel>
    </>
  );
}
