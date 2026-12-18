'use client';
import { scopeSchema } from '@erp/contracts';
import type { Page } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Button, Dialog, Field, FormError, Loading } from '@/components/ui';
import { api } from '@/lib/api';

interface PermissionRow { key: string; description: string; isSensitive: boolean }
export interface EditableRole { id: string; key?: string; name: string; description?: string; permissions: { scope: string; permission: { key: string } }[] }

/**
 * Makes or changes a custom role: a name, what it is for, and which permissions it carries, each with the reach it applies to.
 * The server only lets somebody give out permissions they hold themselves, and says so if they try otherwise.
 */
export function RoleEditor({ role, open, onClose }: { role: EditableRole | null; open: boolean; onClose: () => void }) {
  const t = useTranslations('roleeditor');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState('');
  const perms = useQuery({ queryKey: ['permissions'], enabled: open, queryFn: () => api<Page<PermissionRow>>('/permissions') });
  useEffect(() => {
    if (open) setChosen(Object.fromEntries((role?.permissions ?? []).map((p) => [p.permission.key, p.scope])));
  }, [open, role]);
  const save = useMutation({
    mutationFn: (f: FormData) => {
      const grants = Object.entries(chosen).map(([permission, scope]) => ({ permission, scope }));
      const body = { name: String(f.get('name')).trim(), description: String(f.get('description')).trim(), grants };
      return role ? api(`/roles/${role.id}`, { method: 'PUT', body }) : api('/roles', { method: 'POST', body: { key: String(f.get('key')).trim(), ...body } });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['roles'] });
      onClose();
    },
  });
  const shown = (perms.data?.items ?? []).filter((p) => `${p.key} ${p.description}`.toLowerCase().includes(filter.toLowerCase()));
  return (
    <Dialog title={role ? t('edit', { name: role.name }) : t('create')} open={open} onClose={onClose}>
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate(new FormData(e.currentTarget)); }}>
        {!role && <Field label={t('key')} name="key" required pattern="[A-Z][A-Z0-9_]{2,63}" title={t('keyHelp')} />}
        <Field label={t('name')} name="name" required maxLength={100} defaultValue={role?.name ?? ''} />
        <Field label={t('description')} name="description" required maxLength={500} defaultValue={role?.description ?? ''} />
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-semibold">{t('permissions', { count: Object.keys(chosen).length })}</legend>
          <Field label={t('filter')} type="search" value={filter} onChange={(e) => setFilter(e.target.value)} />
          {!perms.data ? <Loading /> : (
            <ul className="max-h-72 divide-y divide-line overflow-y-auto rounded-control border border-line text-sm">
              {shown.map((p) => (
                <li key={p.key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <label className="flex min-w-0 flex-1 items-start gap-2">
                    <input type="checkbox" className="mt-1 size-5 accent-board" checked={p.key in chosen} onChange={(e) => setChosen((cur) => { const next = { ...cur }; if (e.target.checked) next[p.key] = 'ALL'; else delete next[p.key]; return next; })} />
                    <span><span className="block">{p.description}</span><span className="block text-ink-soft">{p.key}{p.isSensitive ? ` · ${t('sensitive')}` : ''}</span></span>
                  </label>
                  {p.key in chosen && (
                    <select aria-label={t('reachOf', { key: p.key })} className="min-h-10 rounded-control border border-[#8495a6] bg-paper px-2" value={chosen[p.key]} onChange={(e) => setChosen((cur) => ({ ...cur, [p.key]: e.target.value }))}>
                      {scopeSchema.options.map((s) => <option key={s} value={s}>{t(`scope_${s}`)}</option>)}
                    </select>
                  )}
                </li>
              ))}
            </ul>
          )}
        </fieldset>
        <FormError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{c('cancel')}</Button>
          <Button type="submit" disabled={save.isPending}>{c('save')}</Button>
        </div>
      </form>
    </Dialog>
  );
}
