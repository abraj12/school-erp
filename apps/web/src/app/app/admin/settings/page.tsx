'use client';
import type { Page } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMessages, useTranslations } from 'next-intl';
import { Button, Field, FormError, LoadError, Loading, PageTitle, Panel } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/me';

interface Row {
  key: string;
  value: number;
}

function SettingRow({ row, editable }: { row: Row; editable: boolean }) {
  const t = useTranslations('settings');
  // Setting keys contain dots, which next-intl reads as nesting, so look them up directly.
  const labels = (useMessages() as { settings: Record<string, string> }).settings;
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (value: number) => api(`/settings/${row.key}`, { method: 'PUT', body: { value } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['settings'] }),
  });
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(Number(new FormData(e.currentTarget).get('value')));
      }}
    >
      <div className="w-full max-w-sm">
        <Field label={labels[row.key] ?? row.key} name="value" type="number" defaultValue={row.value} disabled={!editable} required />
      </div>
      {editable && (
        <Button type="submit" variant="secondary" disabled={save.isPending}>{t('save')}</Button>
      )}
      <p role="status" className="pb-2 text-sm text-board">{save.isSuccess ? t('saved') : ''}</p>
      {save.error && (
        <div className="w-full">
          <FormError error={save.error} />
        </div>
      )}
    </form>
  );
}

export default function SettingsPage() {
  const t = useTranslations('settings');
  const me = useMe();
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api<Page<Row>>('/settings') });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <>
      <PageTitle>{t('title')}</PageTitle>
      <Panel className="flex flex-col gap-6">
        {q.data.items.map((r) => (
          <SettingRow key={r.key} row={r} editable={me.data?.permissions.includes('settings.manage') ?? false} />
        ))}
      </Panel>
    </>
  );
}
