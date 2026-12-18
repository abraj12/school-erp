'use client';
import type { MyAnnouncement, NotificationPreferences, Page } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Button, Field, FormError, Loading, Panel } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/learning';

/** What the school has sent, with a button for the notices that ask the reader to confirm. */
export function Notices() {
  const t = useTranslations('notices');
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['my-announcements'], queryFn: () => api<Page<MyAnnouncement>>('/me/announcements') });
  const ack = useMutation({
    mutationFn: (id: string) => api(`/me/announcements/${id}/acknowledge`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['my-announcements'] }),
  });
  if (!q.data || q.data.items.length === 0) return null;
  return (
    <Panel>
      <h2 className="mb-3 text-lg font-semibold">{t('title')}</h2>
      <ul className="divide-y divide-line">
        {q.data.items.map((a) => (
          <li key={a.id} className="py-3 text-sm">
            <div className="font-semibold">{a.title}</div>
            {a.publishedAt && <div className="text-xs text-ink-soft">{dateTime.format(new Date(a.publishedAt))}</div>}
            <p className="mt-1 whitespace-pre-line">{a.body}</p>
            {a.requiresAck && (a.acknowledged
              ? <p className="mt-2 text-board">{t('confirmed')}</p>
              : <Button className="mt-2" variant="secondary" disabled={ack.isPending} onClick={() => ack.mutate(a.id)}>{t('confirm', { title: a.title })}</Button>)}
          </li>
        ))}
      </ul>
      <FormError error={ack.error} />
    </Panel>
  );
}

/** Which channels to use, and the hours when texts and phone alerts should wait. */
export function NotificationSettings() {
  const t = useTranslations('notices');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['notification-preferences'], queryFn: () => api<NotificationPreferences>('/me/notifications/preferences') });
  const save = useMutation({
    mutationFn: (f: FormData) => {
      const from = String(f.get('from') ?? '');
      const until = String(f.get('until') ?? '');
      const quiet = from !== '' && until !== '';
      return api('/me/notifications/preferences', {
        method: 'PUT',
        body: { emailOn: f.has('emailOn'), smsOn: f.has('smsOn'), pushOn: f.has('pushOn'), quietFrom: quiet ? from : null, quietUntil: quiet ? until : null },
      });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notification-preferences'] }),
  });
  if (!q.data) return <Loading />;
  const p = q.data;
  return (
    <Panel>
      <h2 className="mb-1 text-lg font-semibold">{t('settings')}</h2>
      <p className="mb-4 text-sm text-ink-soft">{t('settingsHelp')}</p>
      <form key={JSON.stringify(p)} className="flex max-w-sm flex-col gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate(new FormData(e.currentTarget)); }}>
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-sm font-semibold">{t('channels')}</legend>
          {([['emailOn', 'email'], ['smsOn', 'sms'], ['pushOn', 'push']] as const).map(([name, label]) => (
            <label key={name} className="flex min-h-10 items-center gap-2 text-sm">
              <input type="checkbox" name={name} className="size-5 accent-board" defaultChecked={p[name]} />
              {t(label)}
            </label>
          ))}
        </fieldset>
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-sm font-semibold">{t('quiet')}</legend>
          <Field label={t('quietFrom')} name="from" type="time" defaultValue={p.quietFrom ?? ''} />
          <Field label={t('quietUntil')} name="until" type="time" defaultValue={p.quietUntil ?? ''} />
          <p className="text-xs text-ink-soft">{t('quietHelp')}</p>
        </fieldset>
        <FormError error={save.error} />
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={save.isPending}>{c('save')}</Button>
          <p role="status" className="text-sm text-board">{save.isSuccess ? t('saved') : ''}</p>
        </div>
      </form>
    </Panel>
  );
}
