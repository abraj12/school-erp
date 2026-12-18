'use client';
import type { ClassView, EventView, Page } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { PtmDays } from '@/components/ptm';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime, inIndia, list, useSend, useYear } from '@/lib/learning';

/** The value for a datetime-local box, in the school's own time. */
const local = (iso: string) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso)).replace(' ', 'T');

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
  const [editing, setEditing] = useState<EventView | null>(null);
  const [who, setWho] = useState('parents');
  const [picked, setPicked] = useState<string[]>([]);
  const [pickError, setPickError] = useState(false);
  const act = useSend(() => setOpen(false));
  const classes = useQuery({ queryKey: ['classes'], queryFn: () => api<Page<ClassView>>('/classes') });
  const events = useQuery({ queryKey: ['events', yearId], enabled: yearId !== '', queryFn: list<EventView>(`/events?academicYearId=${yearId}`) });
  const error = years.error ?? events.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (!years.data || (yearId && !events.data)) return <Loading />;
  const whoIs = (a: EventView['audience']) => (a.staff && a.guardians ? t('everyone') : a.staff ? t('staff') : a.guardians && 'all' in a.guardians ? t('parents') : t('someClasses'));
  const start = (e: EventView | null) => {
    act.reset();
    setEditing(e);
    setPickError(false);
    const a = e?.audience;
    setWho(!a ? 'parents' : a.staff && a.guardians ? 'everyone' : a.staff ? 'staff' : a.guardians && 'classIds' in a.guardians ? 'classes' : 'parents');
    setPicked(a?.guardians && 'classIds' in a.guardians ? a.guardians.classIds : []);
    setOpen(true);
  };
  return (
    <>
      <PageTitle help={t('help')}>{t('title')}</PageTitle>
      <div className="flex flex-col gap-6">
        {!open && <FormError error={act.error} />}
        <PtmDays yearId={yearId} />
        <TablePanel
          title={t('list')}
          action={yearId && <Button onClick={() => start(null)}>{t('add')}</Button>}
          head={[t('name'), t('starts'), t('audience'), t('status'), t('actions')]}
          empty={t('none')}
          rows={(events.data?.items ?? []).map((e) => ({ key: e.id, cells: [e.title, dateTime.format(new Date(e.startsAt)), whoIs(e.audience), t(e.status),
            <span key="x" className="flex flex-wrap gap-2">
            {e.status !== 'CANCELLED' && <Button variant="secondary" aria-label={t('editNamed', { name: e.title })} onClick={() => start(e)}>{t('edit')}</Button>}
            {
            e.status === 'DRAFT' ? <Button key="p" variant="secondary" onClick={() => act.mutate({ path: `/events/${e.id}/publish` })}>{t('publish')}</Button>
            : e.status === 'PUBLISHED' && <Button key="c" variant="secondary" onClick={() => act.mutate({ path: `/events/${e.id}/cancel` })}>{t('cancelEvent')}</Button>}
            </span>,
          ] }))}
        />
      </div>
      <Dialog title={editing ? t('edit') : t('add')} open={open} onClose={() => setOpen(false)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          if (who === 'classes' && picked.length === 0) return setPickError(true);
          const audience = who === 'classes' ? { guardians: { classIds: picked } } : audiences[who as keyof typeof audiences];
          const fields = { title: f.get('title'), startsAt: inIndia(String(f.get('startsAt'))), endsAt: inIndia(String(f.get('endsAt'))), audience };
          if (editing) return act.mutate({ path: `/events/${editing.id}`, method: 'PATCH', body: fields });
          act.mutate({ path: '/events', body: { academicYearId: yearId, ...fields } });
        }}>
          <Field key={editing?.id ?? 'new'} label={t('name')} name="title" defaultValue={editing?.title ?? ''} required />
          <Field key={`s${editing?.id ?? 'new'}`} label={t('starts')} name="startsAt" type="datetime-local" defaultValue={editing ? local(editing.startsAt) : ''} required />
          <Field key={`e${editing?.id ?? 'new'}`} label={t('ends')} name="endsAt" type="datetime-local" defaultValue={editing ? local(editing.endsAt) : ''} required />
          <Select label={t('audience')} name="audience" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="parents">{t('parents')}</option>
            <option value="classes">{t('someClassesPick')}</option>
            <option value="staff">{t('staff')}</option>
            <option value="everyone">{t('everyone')}</option>
          </Select>
          {who === 'classes' && (
            <fieldset className="flex flex-col gap-1">
              <legend className="mb-1 text-sm font-semibold">{t('chooseClasses')}</legend>
              {(classes.data?.items ?? []).map((k) => (
                <label key={k.id} className="flex min-h-10 items-center gap-2 text-sm">
                  <input type="checkbox" className="size-5 accent-board" checked={picked.includes(k.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, k.id] : picked.filter((x) => x !== k.id))} />
                  {k.name}
                </label>
              ))}
              {pickError && <p role="alert" className="text-sm text-alarm">{t('pickClass')}</p>}
            </fieldset>
          )}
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
