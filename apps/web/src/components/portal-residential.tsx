'use client';
import type { ChildBus, ChildHostel, ChildMenuItem, Page } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useForms } from '@/components/ops';
import { Button, Panel } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/learning';

/** Each panel appears only if it has something to say: most families use neither the hostel nor the bus. */
export function Residential({ studentId }: { studentId: string }) {
  const t = useTranslations('residential');
  const f = useForms();
  const bus = useQuery({ queryKey: ['child-bus', studentId], refetchInterval: 20_000, queryFn: () => api<ChildBus>(`/me/children/${studentId}/bus`) });
  const hostel = useQuery({ queryKey: ['child-hostel', studentId], queryFn: () => api<{ items: ChildHostel[] }>(`/me/children/${studentId}/hostel`) });
  const menu = useQuery({ queryKey: ['child-menu', studentId], queryFn: () => api<Page<ChildMenuItem>>(`/me/children/${studentId}/menu`) });
  const b = bus.data?.bus;
  return (
    <>
      {b && (
        <Panel>
          <h2 className="text-lg font-semibold">{t('schoolBus')}</h2>
          <p className="mt-2 text-sm">{t('busOnItsWay', { bus: b.registrationNo, when: dateTime.format(new Date(b.at)) })}</p>
          <a className="mt-2 inline-flex min-h-10 items-center text-sm underline" href={`https://www.openstreetmap.org/?mlat=${b.lat}&mlon=${b.lng}#map=15/${b.lat}/${b.lng}`} target="_blank" rel="noopener noreferrer">{t('seeOnMap')}</a>
        </Panel>
      )}
      {hostel.data?.items.map((h) => (
        <Panel key={h.id}>
          <h2 className="text-lg font-semibold">{t('hostelNamed', { name: h.hostel })}</h2>
          <p className="mt-2 text-sm">{t(`place${h.status}`)}</p>
          {h.status === 'APPROVED' && !h.consent && (
            <div className="mt-3">
              <p className="mb-2 text-sm">{t('consentAsk')}</p>
              <Button onClick={() => f.act(`/me/hostel-admissions/${h.id}/consent`)}>{t('giveConsent')}</Button>
            </div>
          )}
          {h.consent && <p className="mt-2 text-sm text-ink-soft">{t('youConsented')}</p>}
          {(h.status === 'APPROVED' || h.status === 'ACTIVE') && (
            <>
              <h3 className="mt-5 text-sm font-semibold">{t('whoMayVisit')}</h3>
              <ul className="mt-1 text-sm">
                {h.visitors.map((v) => <li key={v.id} className="py-1">{v.name}, {v.relation}</li>)}
              </ul>
              <Button variant="secondary" className="mt-2" onClick={() => f.show({
                title: t('addVisitor'), path: `/me/hostel-admissions/${h.id}/visitors`,
                fields: [{ name: 'name', label: t('name') }, { name: 'relation', label: t('relation') }, { name: 'phone', label: t('phone') }],
                body: (v) => ({ name: v.name, relation: v.relation, phone: v.phone }),
              })}>{t('addVisitor')}</Button>
            </>
          )}
        </Panel>
      ))}
      {menu.data && menu.data.items.length > 0 && (
        <Panel>
          <h2 className="mb-2 text-lg font-semibold">{t('menu')}</h2>
          <ul className="divide-y divide-line text-sm">
            {menu.data.items.map((m) => (
              <li key={`${m.date}:${m.meal}:${m.venue}`} className="py-2">
                <span className="text-ink-soft">{m.date}, {t(m.meal)}</span>
                <span className="block">{m.items}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {f.ui}
    </>
  );
}
