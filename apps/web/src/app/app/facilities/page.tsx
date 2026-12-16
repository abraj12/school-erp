'use client';
import type { BookingView, BuildingView, Page, RoomView } from '@erp/contracts';
import { buildingKinds, roomKinds } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/me';

type Open = 'building' | 'room' | 'booking';
const when = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
// <input type="datetime-local"> has no zone; the school's clock is Indian Standard Time.
const inIndia = (local: string) => `${local}:00+05:30`;

export default function FacilitiesPage() {
  const t = useTranslations('facilities');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const me = useMe();
  const can = (p: string) => me.data?.permissions.includes(p) ?? false;
  const [open, setOpen] = useState<Open | null>(null);
  const buildings = useQuery({ queryKey: ['buildings'], queryFn: () => api<Page<BuildingView>>('/buildings') });
  const rooms = useQuery({ queryKey: ['rooms'], queryFn: () => api<Page<RoomView>>('/rooms') });
  const bookings = useQuery({ queryKey: ['bookings'], queryFn: () => api<Page<BookingView>>('/facility-bookings') });
  const act = useMutation({
    mutationFn: (v: { path: string; body: unknown }) => api(v.path, { method: 'POST', body: v.body }),
    onSuccess: async () => {
      setOpen(null);
      await qc.invalidateQueries();
    },
  });
  const show = (next: Open) => {
    act.reset();
    setOpen(next);
  };
  const submit = (f: FormData) => {
    const text = (k: string) => String(f.get(k) ?? '');
    switch (open) {
      case 'building':
        return act.mutate({ path: '/buildings', body: { code: text('code'), name: text('name'), kind: text('kind') } });
      case 'room':
        return act.mutate({ path: '/rooms', body: { buildingId: text('buildingId'), code: text('code'), name: text('name'), kind: text('kind'), floor: Number(text('floor')), capacity: Number(text('capacity')) } });
      case 'booking':
        return act.mutate({ path: '/facility-bookings', body: { roomId: text('roomId'), purpose: text('purpose'), startsAt: inIndia(text('startsAt')), endsAt: inIndia(text('endsAt')) } });
    }
  };
  const error = buildings.error ?? rooms.error ?? bookings.error;
  if (error) return <LoadError error={error} retry={() => void qc.invalidateQueries()} />;
  if (!buildings.data || !rooms.data || !bookings.data) return <Loading />;
  const titles: Record<Open, string> = { building: t('addBuilding'), room: t('addRoom'), booking: t('addBooking') };
  return (
    <>
      <PageTitle>{t('title')}</PageTitle>
      <div className="flex flex-col gap-6">
        <TablePanel
          title={t('bookings')}
          action={can('facility_bookings.request') && rooms.data.items.length > 0 && <Button onClick={() => show('booking')}>{t('addBooking')}</Button>}
          head={[t('room'), t('purpose'), t('starts'), t('ends'), t('status'), t('actions')]}
          empty={t('noBookings')}
          rows={bookings.data.items.map((b) => ({ key: b.id, cells: [b.room, b.purpose, when.format(new Date(b.startsAt)), when.format(new Date(b.endsAt)), t(b.status),
            can('facility_bookings.decide') && b.status === 'PENDING' && (
              <span className="flex gap-2">
                <Button variant="secondary" onClick={() => act.mutate({ path: `/facility-bookings/${b.id}/decision`, body: { decision: 'APPROVED' } })}>{t('approve')}</Button>
                <Button variant="secondary" onClick={() => act.mutate({ path: `/facility-bookings/${b.id}/decision`, body: { decision: 'REJECTED' } })}>{t('reject')}</Button>
              </span>
            ),
          ] }))}
        />
        {!open && <FormError error={act.error} />}
        <TablePanel
          title={t('rooms')}
          action={can('rooms.manage') && buildings.data.items.length > 0 && <Button onClick={() => show('room')}>{t('addRoom')}</Button>}
          head={[t('code'), t('name'), t('building'), t('kind'), t('capacity')]}
          empty={t('noRooms')}
          rows={rooms.data.items.map((r) => ({ key: r.id, cells: [r.code, r.name, r.building, t(r.kind), r.capacity] }))}
        />
        <TablePanel
          title={t('buildings')}
          action={can('rooms.manage') && <Button onClick={() => show('building')}>{t('addBuilding')}</Button>}
          head={[t('code'), t('name'), t('kind')]}
          empty={t('noBuildings')}
          rows={buildings.data.items.map((b) => ({ key: b.id, cells: [b.code, b.name, t(b.kind)] }))}
        />
      </div>
      <Dialog title={open ? titles[open] : ''} open={open !== null} onClose={() => setOpen(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); submit(new FormData(e.currentTarget)); }}>
          {(open === 'building' || open === 'room') && (
            <>
              {open === 'room' && (
                <Select label={t('building')} name="buildingId">
                  {buildings.data.items.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </Select>
              )}
              <Field label={t('code')} name="code" required />
              <Field label={t('name')} name="name" required />
              <Select label={t('kind')} name="kind">
                {(open === 'room' ? roomKinds : buildingKinds).map((k) => <option key={k} value={k}>{t(k)}</option>)}
              </Select>
              {open === 'room' && (
                <>
                  <Field label={t('floor')} name="floor" type="number" defaultValue={0} required />
                  <Field label={t('capacity')} name="capacity" type="number" min={1} required />
                </>
              )}
            </>
          )}
          {open === 'booking' && (
            <>
              <Select label={t('room')} name="roomId">
                {rooms.data.items.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </Select>
              <Field label={t('purpose')} name="purpose" required />
              <Field label={t('starts')} name="startsAt" type="datetime-local" required />
              <Field label={t('ends')} name="endsAt" type="datetime-local" required />
            </>
          )}
          <FormError error={act.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(null)}>{c('cancel')}</Button>
            <Button type="submit" disabled={act.isPending}>{c('save')}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
