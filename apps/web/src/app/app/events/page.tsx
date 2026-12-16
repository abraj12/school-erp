'use client';
import type { EventView } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Select } from '@/components/ui';
import { dateTime, inIndia, list, useSend, useYear } from '@/lib/learning';

const audiences = {
  parents: { guardians: { all: true } },
  staff: { staff: true },
  everyone: { staff: true, guardians: { all: true } },
} as const;

export default function EventsPage() {
  const t = useTranslations('events');
  const c = useTranslations('common');
  const { years, yearId } = useYear();
  const [open, setOpen] = useState(false);
  const act = useSend(() => setOpen(false));
  const events = useQuery({ queryKey: ['events', yearId], enabled: yearId !== '', queryFn: list<EventView>(`/events?academicYearId=${yearId}`) });
  const error = years.error ?? events.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (!years.data || (yearId && !events.data)) return <Loading />;
  const who = (a: EventView['audience']) => (a.staff && a.guardians ? t('everyone') : a.staff ? t('staff') : a.guardians && 'all' in a.guardians ? t('parents') : t('someClasses'));
  return (
    <>
      <PageTitle help={t('help')}>{t('title')}</PageTitle>
      <div className="flex flex-col gap-6">
        {!open && <FormError error={act.error} />}
        <TablePanel
          title={t('list')}
          action={yearId && <Button onClick={() => { act.reset(); setOpen(true); }}>{t('add')}</Button>}
          head={[t('name'), t('starts'), t('audience'), t('status'), t('actions')]}
          empty={t('none')}
          rows={(events.data?.items ?? []).map((e) => ({ key: e.id, cells: [e.title, dateTime.format(new Date(e.startsAt)), who(e.audience), t(e.status),
            e.status === 'DRAFT' ? <Button key="p" variant="secondary" onClick={() => act.mutate({ path: `/events/${e.id}/publish` })}>{t('publish')}</Button>
            : e.status === 'PUBLISHED' && <Button key="c" variant="secondary" onClick={() => act.mutate({ path: `/events/${e.id}/cancel` })}>{t('cancelEvent')}</Button>,
          ] }))}
        />
      </div>
      <Dialog title={t('add')} open={open} onClose={() => setOpen(false)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          act.mutate({ path: '/events', body: { academicYearId: yearId, title: f.get('title'), startsAt: inIndia(String(f.get('startsAt'))), endsAt: inIndia(String(f.get('endsAt'))), audience: audiences[String(f.get('audience')) as keyof typeof audiences] } });
        }}>
          <Field label={t('name')} name="title" required />
          <Field label={t('starts')} name="startsAt" type="datetime-local" required />
          <Field label={t('ends')} name="endsAt" type="datetime-local" required />
          <Select label={t('audience')} name="audience">
            <option value="parents">{t('parents')}</option>
            <option value="staff">{t('staff')}</option>
            <option value="everyone">{t('everyone')}</option>
          </Select>
          <FormError error={act.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)}>{c('cancel')}</Button>
            <Button type="submit" disabled={act.isPending}>{c('save')}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
