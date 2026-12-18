'use client';
import type { Page } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { NotificationSettings } from '@/components/portal-notices';
import { Button, Field, FormError, LoadError, Loading, PageTitle, Panel } from '@/components/ui';
import { api } from '@/lib/api';

interface SessionRow {
  id: string;
  userAgent: string;
  current: boolean;
}

export default function AccountPage() {
  const t = useTranslations('account');
  const qc = useQueryClient();
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: () => api<Page<SessionRow>>('/auth/sessions') });
  const refresh = () => qc.invalidateQueries({ queryKey: ['sessions'] });
  const change = useMutation({
    mutationFn: (f: FormData) =>
      api('/auth/password/change', {
        method: 'POST',
        body: { currentPassword: f.get('current'), newPassword: f.get('next') },
      }),
    onSuccess: refresh,
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/auth/sessions/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });
  if (sessions.error) return <LoadError error={sessions.error} retry={() => void sessions.refetch()} />;
  if (!sessions.data) return <Loading />;
  return (
    <>
      <PageTitle>{t('title')}</PageTitle>
      <div className="flex max-w-2xl flex-col gap-6">
        <Panel>
          <h2 className="mb-4 text-lg font-semibold">{t('passwordTitle')}</h2>
          <form
            className="flex max-w-sm flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              change.mutate(new FormData(form), { onSuccess: () => form.reset() });
            }}
          >
            <Field label={t('currentPassword')} name="current" type="password" autoComplete="current-password" required />
            <Field label={t('newPassword')} name="next" type="password" autoComplete="new-password" required />
            <FormError error={change.error} />
            <p role="status" className="text-sm text-board">{change.isSuccess ? t('changed') : ''}</p>
            <div>
              <Button type="submit" disabled={change.isPending}>{t('change')}</Button>
            </div>
          </form>
        </Panel>
        <Panel>
          <h2 className="mb-4 text-lg font-semibold">{t('sessionsTitle')}</h2>
          <FormError error={revoke.error} />
          <ul className="divide-y divide-line">
            {sessions.data.items.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                <span className="min-w-0 break-words">{s.userAgent || t('unknownDevice')}</span>
                {s.current ? (
                  <span className="shrink-0 text-ink-soft">{t('thisDevice')}</span>
                ) : (
                  <Button variant="secondary" onClick={() => revoke.mutate(s.id)}>{t('signOutDevice')}</Button>
                )}
              </li>
            ))}
          </ul>
        </Panel>
        <NotificationSettings />
      </div>
    </>
  );
}
