'use client';
import type { TripView } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Button, FormError, LoadError, Loading, PageTitle, Panel } from '@/components/ui';
import { api } from '@/lib/api';
import { list, useSend } from '@/lib/learning';

function Trip({ trip }: { trip: TripView }) {
  const t = useTranslations('residential');
  const act = useSend();
  const [checked, setChecked] = useState(false);
  const [locationError, setLocationError] = useState(false);
  const live = trip.status === 'LIVE';
  // While the trip runs and this page is open, the phone's position is sent every 20 seconds.
  useEffect(() => {
    if (!live) return;
    const send = () => navigator.geolocation?.getCurrentPosition(
      (p) => {
        setLocationError(false);
        void api(`/me/trips/${trip.id}/location`, { method: 'POST', body: { lat: p.coords.latitude, lng: p.coords.longitude } }).catch(() => undefined);
      },
      () => setLocationError(true),
    );
    send();
    const timer = setInterval(send, 20_000);
    return () => clearInterval(timer);
  }, [live, trip.id]);
  const mark = (studentId: string, kind: string) => act.mutate({ path: `/me/trips/${trip.id}/boarding`, body: { studentId, kind } });
  const done = trip.direction === 'PICKUP' ? 'BOARDED' : 'ALIGHTED';
  return (
    <Panel>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{trip.route}, {t(trip.direction)}, {trip.startsAt} ({trip.vehicle})</h2>
        {trip.status === 'SCHEDULED' && <Button onClick={() => act.mutate({ path: `/me/trips/${trip.id}/start` })}>{t('startTrip')}</Button>}
        {trip.status === 'COMPLETED' && <span className="text-sm text-ink-soft">{t('COMPLETED')}</span>}
      </div>
      {live && locationError && <p className="mt-2 text-sm text-alarm">{t('locationOff')}</p>}
      <ul className="mt-3 divide-y divide-line">
        {trip.students.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <span><span className="font-semibold">{s.name}</span><span className="block text-ink-soft">{s.stop}{s.mark ? `, ${t(s.mark)}` : ''}</span></span>
            {live && (
              <span className="flex gap-2">
                <Button variant="secondary" aria-label={t(`${done}For`, { name: s.name })} onClick={() => mark(s.id, done)}>{t(done)}</Button>
                <Button variant="secondary" aria-label={t('NO_SHOWFor', { name: s.name })} onClick={() => mark(s.id, 'NO_SHOW')}>{t('NO_SHOW')}</Button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {live && (
        <div className="mt-4 flex flex-col gap-3">
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <input type="checkbox" className="size-5 accent-board" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            {t('busCheckedBox')}
          </label>
          <div><Button disabled={act.isPending} onClick={() => act.mutate({ path: `/me/trips/${trip.id}/end`, body: { busChecked: checked } })}>{t('endTrip')}</Button></div>
        </div>
      )}
      <div className="mt-3"><FormError error={act.error} /></div>
    </Panel>
  );
}

export default function MyTripsPage() {
  const t = useTranslations('residential');
  const q = useQuery({ queryKey: ['my-trips'], queryFn: list<TripView>('/me/trips') });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <>
      <PageTitle>{t('myTrips')}</PageTitle>
      {q.data.items.length === 0 ? <p className="text-sm text-ink-soft">{t('noTripsForYou')}</p> : (
        <div className="flex flex-col gap-6">{q.data.items.map((x) => <Trip key={x.id} trip={x} />)}</div>
      )}
    </>
  );
}
