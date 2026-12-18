'use client';
import type { RiderView, RouteView, TransportOptions, TripTemplateView, TripView, VehicleView } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FleetMap } from '@/components/fleet-map';
import { opts, useForms } from '@/components/ops';
import { TablePanel } from '@/components/table';
import { Button, LoadError, Loading, PageTitle } from '@/components/ui';
import { api } from '@/lib/api';
import { list } from '@/lib/learning';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

function Riders({ run, f }: { run: TripTemplateView; f: ReturnType<typeof useForms> }) {
  const t = useTranslations('residential');
  const q = useQuery({ queryKey: ['riders', run.id], queryFn: list<RiderView>(`/transport/trip-templates/${run.id}/riders`) });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <TablePanel
      title={t('ridersOn', { route: run.route, time: run.startsAt })}
      head={[t('student'), t('stop'), t('seatFrom'), t('seatUntil'), t('actions')]}
      empty={t('noRiders')}
      rows={q.data.items.map((r) => ({ key: r.id, cells: [r.student, r.stop, r.validFrom, r.validUntil ?? t('noLastDay'),
        <Button key="a" variant="secondary" onClick={() => f.show({
          title: t('takeOffTitle', { name: r.student }), path: `/transport/allocations/${r.id}/end`,
          fields: [{ name: 'last', label: t('lastDayOnBus'), type: 'date', value: r.validUntil ?? (r.validFrom > today() ? r.validFrom : today()) }],
          body: (v) => ({ lastDay: v.last }),
        })}>{t('takeOff')}</Button>,
      ] }))}
    />
  );
}

export default function TransportPage() {
  const t = useTranslations('residential');
  const f = useForms();
  const [ridersOf, setRidersOf] = useState('');
  const vehicles = useQuery({ queryKey: ['vehicles'], queryFn: list<VehicleView>('/transport/vehicles') });
  const routes = useQuery({ queryKey: ['routes'], queryFn: list<RouteView>('/transport/routes') });
  const runs = useQuery({ queryKey: ['trip-templates'], queryFn: list<TripTemplateView>('/transport/trip-templates') });
  const trips = useQuery({ queryKey: ['trips'], queryFn: list<TripView>('/transport/trips') });
  const options = useQuery({ queryKey: ['transport-options'], queryFn: () => api<TransportOptions>('/transport/options') });
  const error = vehicles.error ?? routes.error ?? runs.error ?? trips.error ?? options.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (!vehicles.data || !routes.data || !runs.data || !trips.data || !options.data) return <Loading />;
  const fit = vehicles.data.items.filter((v) => v.fit);
  return (
    <>
      <PageTitle>{t('transport')}</PageTitle>
      <div className="flex flex-col gap-6">
        <FleetMap />
        <TablePanel
          title={t('runs')}
          action={routes.data.items.length > 0 && fit.length > 0 && options.data.staff.length > 0 && <Button onClick={() => f.show({
            title: t('addRun'), path: '/transport/trip-templates',
            fields: [{ name: 'route', label: t('route'), options: opts(routes.data!.items) }, { name: 'direction', label: t('direction'), options: (['PICKUP', 'DROP'] as const).map((k) => ({ value: k, label: t(k) })) }, { name: 'bus', label: t('bus'), options: fit.map((v) => ({ value: v.id, label: v.registrationNo })) }, { name: 'driver', label: t('driver'), options: opts(options.data!.staff) }, { name: 'at', label: t('startTime') }],
            body: (v) => ({ routeId: v.route, direction: v.direction, vehicleId: v.bus, driverId: v.driver, startsAt: v.at }),
          })}>{t('addRun')}</Button>}
          head={[t('route'), t('direction'), t('startTime'), t('bus'), t('driver'), t('seats'), t('actions')]}
          empty={t('noRuns')}
          rows={runs.data.items.map((r) => ({ key: r.id, cells: [r.route, t(r.direction), r.startsAt, r.vehicle, r.driver, t('seatsTaken', { taken: r.students, capacity: r.capacity }),
            <span key="a" className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => f.show({
                title: t('giveSeat'), path: '/transport/allocations',
                fields: [{ name: 'student', label: t('student'), options: opts(options.data!.students) }, { name: 'stop', label: t('stop'), options: opts(routes.data!.items.find((x) => x.id === r.routeId)?.stops ?? []) }, { name: 'from', label: t('fromDate'), type: 'date', value: today() }],
                body: (v) => ({ studentId: v.student, stopId: v.stop, tripTemplateId: r.id, validFrom: v.from }),
              })}>{t('giveSeat')}</Button>
              <Button variant="secondary" onClick={() => setRidersOf(r.id)}>{t('ridersButton')}</Button>
              <Button variant="secondary" onClick={() => f.act('/transport/trips', { tripTemplateId: r.id, date: today() })}>{t('scheduleToday')}</Button>
            </span>,
          ] }))}
        />
        {runs.data.items.filter((r) => r.id === ridersOf).map((r) => <Riders key={r.id} run={r} f={f} />)}
        <TablePanel
          title={t('tripsToday')}
          head={[t('route'), t('direction'), t('bus'), t('status'), t('children')]}
          empty={t('noTripsToday')}
          rows={trips.data.items.map((x) => ({ key: x.id, cells: [x.route, t(x.direction), x.vehicle, t(x.status), t('markedOf', { marked: x.students.filter((s) => s.mark).length, total: x.students.length })] }))}
        />
        <TablePanel
          title={t('buses')}
          action={<Button variant="secondary" onClick={() => f.show({
            title: t('addBus'), path: '/transport/vehicles',
            fields: [{ name: 'reg', label: t('registration') }, { name: 'capacity', label: t('seats'), type: 'number' }, { name: 'insurance', label: t('insuranceUntil'), type: 'date' }, { name: 'fitness', label: t('fitnessUntil'), type: 'date' }],
            body: (v) => ({ registrationNo: v.reg, capacity: Number(v.capacity), insuranceUntil: v.insurance, fitnessUntil: v.fitness }),
          })}>{t('addBus')}</Button>}
          head={[t('registration'), t('seats'), t('insuranceUntil'), t('fitnessUntil'), t('status')]}
          empty={t('noBuses')}
          rows={vehicles.data.items.map((v) => ({ key: v.id, cells: [v.registrationNo, v.capacity, v.insuranceUntil, v.fitnessUntil, v.fit ? t('fitToRun') : t('notFitToRun')] }))}
        />
        <TablePanel
          title={t('routes')}
          action={<Button variant="secondary" onClick={() => f.show({
            title: t('addRoute'), path: '/transport/routes',
            fields: [{ name: 'code', label: t('code') }, { name: 'name', label: t('name') }, { name: 'stops', label: t('stopsField'), type: 'textarea' }],
            body: (v) => ({ code: v.code, name: v.name, stops: v.stops!.split('\n').map((x) => x.trim()).filter(Boolean) }),
          })}>{t('addRoute')}</Button>}
          head={[t('code'), t('name'), t('stops')]}
          empty={t('noRoutes')}
          rows={routes.data.items.map((r) => ({ key: r.id, cells: [r.code, r.name, r.stops.map((x) => x.name).join(', ')] }))}
        />
      </div>
      {f.ui}
    </>
  );
}
