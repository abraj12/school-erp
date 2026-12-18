'use client';
import type { MealVenueView, VenueToday } from '@erp/contracts';
import { mealKinds } from '@erp/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Rebates } from '@/components/mess-rebates';
import { opts, paiseOf, useForms } from '@/components/ops';
import { TablePanel } from '@/components/table';
import { Button, FormError, LoadError, Loading, PageTitle, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { list } from '@/lib/learning';
import { rupees } from '@/lib/money';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

function Till({ venueId, items }: { venueId: string; items: VenueToday['items'] }) {
  const t = useTranslations('residential');
  const qc = useQueryClient();
  const [basket, setBasket] = useState<Record<string, number>>({});
  // One key per basket: a second press after a dropped connection is the same sale.
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [error, setError] = useState<unknown>(null);
  const [sold, setSold] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const lines = items.filter((i) => basket[i.id]).map((i) => ({ itemId: i.id, quantity: basket[i.id]! }));
  const total = items.reduce((s, i) => s + i.price * (basket[i.id] ?? 0), 0);
  const sell = async (method: 'CASH' | 'UPI') => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ total: number }>('/canteen/sales', { method: 'POST', idempotencyKey: key, body: { venueId, method, lines } });
      setSold(res.total);
      setBasket({});
      setKey(crypto.randomUUID());
      await qc.invalidateQueries();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel>
      <h2 className="text-lg font-semibold">{t('till')}</h2>
      {items.length === 0 ? <p className="mt-3 text-sm text-ink-soft">{t('noTillItems')}</p> : (
        <>
          <div className="mt-3 flex flex-wrap gap-2">
            {items.map((i) => <Button key={i.id} variant="secondary" onClick={() => { setSold(null); setBasket({ ...basket, [i.id]: (basket[i.id] ?? 0) + 1 }); }}>{i.name}, {rupees(i.price)}{basket[i.id] ? ` × ${basket[i.id]}` : ''}</Button>)}
          </div>
          <p className="mt-4 text-sm">{t('total')}: <span className="font-semibold">{rupees(total)}</span></p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button disabled={busy || lines.length === 0} onClick={() => void sell('CASH')}>{t('paidCash')}</Button>
            <Button disabled={busy || lines.length === 0} onClick={() => void sell('UPI')}>{t('paidUpi')}</Button>
            {lines.length > 0 && <Button variant="secondary" onClick={() => setBasket({})}>{t('clear')}</Button>}
          </div>
          {sold !== null && <p role="status" className="mt-3 text-sm">{t('sold', { amount: rupees(sold) })}</p>}
          <div className="mt-3"><FormError error={error} /></div>
        </>
      )}
    </Panel>
  );
}

export default function MessPage() {
  const t = useTranslations('residential');
  const f = useForms();
  const [chosen, setChosen] = useState('');
  const venues = useQuery({ queryKey: ['meal-venues'], queryFn: list<MealVenueView>('/meal-venues') });
  const students = useQuery({ queryKey: ['meal-students'], queryFn: list<{ id: string; name: string }>('/meal-students') });
  const venue = venues.data?.items.find((v) => v.id === chosen) ?? venues.data?.items[0];
  const now = useQuery({ queryKey: ['venue-today', venue?.id], enabled: venue !== undefined, queryFn: () => api<VenueToday>(`/meal-venues/${venue!.id}/today`) });
  const error = venues.error ?? students.error ?? now.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (!venues.data || !students.data || (venue && !now.data)) return <Loading />;
  return (
    <>
      <PageTitle action={<Button variant="secondary" onClick={() => f.show({ title: t('addVenue'), path: '/meal-venues', fields: [{ name: 'name', label: t('name') }], body: (v) => ({ name: v.name }) })}>{t('addVenue')}</Button>}>{t('mess')}</PageTitle>
      {!venue || !now.data ? <p className="text-sm text-ink-soft">{t('noVenues')}</p> : (
        <div className="flex flex-col gap-6">
          {venues.data.items.length > 1 && (
            <div className="max-w-64"><Select label={t('place')} value={venue.id} onChange={(e) => setChosen(e.target.value)}>
              {venues.data.items.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </Select></div>
          )}
          <TablePanel
            title={t('mealsToday', { count: now.data.headcount })}
            action={
              <span className="flex flex-wrap gap-2">
                <Button onClick={() => f.show({
                  title: t('setMenu'), path: '/menus', method: 'PUT',
                  fields: [{ name: 'date', label: t('date'), type: 'date', value: today() }, { name: 'meal', label: t('meal'), options: mealKinds.map((m) => ({ value: m, label: t(m) })) }, { name: 'items', label: t('whatIsServed') }],
                  body: (v) => ({ venueId: venue.id, date: v.date, meal: v.meal, items: v.items }),
                })}>{t('setMenu')}</Button>
                <Button variant="secondary" onClick={() => f.show({
                  title: t('signUp'), path: '/meal-subscriptions',
                  fields: [{ name: 'student', label: t('student'), options: opts(students.data!.items) }, { name: 'from', label: t('fromDate'), type: 'date', value: today() }],
                  body: (v) => ({ venueId: venue.id, studentId: v.student, validFrom: v.from }),
                })}>{t('signUp')}</Button>
                {now.data.subscribers.length > 0 && <Button variant="secondary" onClick={() => f.show({
                  title: t('markServed'), path: '/meal-attendance',
                  fields: [{ name: 'student', label: t('student'), options: opts(now.data!.subscribers) }, { name: 'meal', label: t('meal'), options: mealKinds.map((m) => ({ value: m, label: t(m) })) }],
                  body: (v) => ({ venueId: venue.id, studentId: v.student, meal: v.meal }),
                })}>{t('markServed')}</Button>}
              </span>
            }
            head={[t('meal'), t('servedSoFar')]}
            empty=""
            rows={mealKinds.map((m) => ({ key: m, cells: [t(m), now.data!.served[m]] }))}
          />
          <Till key={venue.id} venueId={venue.id} items={now.data.items} />
          <div><Button variant="secondary" onClick={() => f.show({
            title: t('addTillItem'), path: '/canteen/items',
            fields: [{ name: 'name', label: t('name') }, { name: 'price', label: t('priceRupees'), type: 'number' }],
            body: (v) => ({ venueId: venue.id, name: v.name, price: paiseOf(v.price!) }),
          })}>{t('addTillItem')}</Button></div>
        </div>
      )}
      <div className="mt-6"><Rebates f={f} students={students.data.items} /></div>
      {f.ui}
    </>
  );
}
