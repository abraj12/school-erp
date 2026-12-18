'use client';
import type { Page } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { RoleEditor, type EditableRole } from '@/components/role-editor';
import { Button, LoadError, Loading, PageTitle, Panel } from '@/components/ui';
import { useState } from 'react';
import { useCan } from '@/lib/learning';
import { api } from '@/lib/api';

interface RoleRow {
  id: string;
  key?: string;
  description?: string;
  name: string;
  isSystem: boolean;
  mfaRequired: boolean;
  permissions: { scope: string; permission: { key: string } }[];
}

export default function RolesPage() {
  const t = useTranslations('roles');
  const can = useCan();
  const [editing, setEditing] = useState<EditableRole | null>(null);
  const [open, setOpen] = useState(false);
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api<Page<RoleRow>>('/roles') });
  if (roles.error) return <LoadError error={roles.error} retry={() => void roles.refetch()} />;
  if (!roles.data) return <Loading />;
  return (
    <>
      <PageTitle help={t('help')} action={can('roles.manage') && <Button onClick={() => { setEditing(null); setOpen(true); }}>{t('create')}</Button>}>{t('title')}</PageTitle>
      <RoleEditor role={editing} open={open} onClose={() => setOpen(false)} />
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
                {!r.isSystem && can('roles.manage') && <Button variant="secondary" className="mt-2" aria-label={t('editNamed', { name: r.name })} onClick={() => { setEditing(r); setOpen(true); }}>{t('edit')}</Button>}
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
