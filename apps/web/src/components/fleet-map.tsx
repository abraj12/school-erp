'use client';
import type { FleetBus } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { LoadError, Loading, Panel } from '@/components/ui';
import { list } from '@/lib/learning';

const W = 480;
const H = 260;
const PAD = 30;

const minutesAgo = (iso: string) => Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));

/**
 * Where every running bus was last heard. The plot places the buses relative to each other (no street map is
 * loaded, so nothing about the children's routes is sent to a map provider); each bus links to a street map on request.
 */
export function FleetMap() {
  const t = useTranslations('fleet');
  const q = useQuery({ queryKey: ['fleet'], refetchInterval: 15_000, queryFn: list<FleetBus>('/transport/fleet') });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  const buses = q.data.items;
  const located = buses.filter((b) => b.lat !== null && b.lng !== null);
  const [minLat, maxLat] = [Math.min(...located.map((b) => b.lat!)), Math.max(...located.map((b) => b.lat!))];
  const [minLng, maxLng] = [Math.min(...located.map((b) => b.lng!)), Math.max(...located.map((b) => b.lng!))];
  const at = (v: number, lo: number, hi: number, size: number) => (hi === lo ? size / 2 : PAD + ((v - lo) / (hi - lo)) * (size - 2 * PAD));
  return (
    <Panel>
      <h2 className="text-lg font-semibold">{t('title')}</h2>
      {buses.length === 0 ? <p className="mt-2 text-sm text-ink-soft">{t('none')}</p> : (
        <div className="mt-3 flex flex-col gap-4">
          {located.length > 0 && (
            <svg role="img" aria-label={t('plot', { count: located.length })} viewBox={`0 0 ${W} ${H}`} className="max-w-xl rounded-control border border-line bg-paper">
              {located.map((b) => {
                const x = at(b.lng!, minLng, maxLng, W);
                const y = H - at(b.lat!, minLat, maxLat, H);
                return (
                  <g key={b.tripId}>
                    <circle cx={x} cy={y} r={7} fill={b.quiet ? '#b3261e' : '#1f6f43'} />
                    <text x={x + 10} y={y + 4} fontSize={12} fill="currentColor">{b.vehicle}</text>
                  </g>
                );
              })}
            </svg>
          )}
          <ul className="divide-y divide-line text-sm">
            {buses.map((b) => (
              <li key={b.tripId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  <span className="font-semibold">{b.vehicle}</span>
                  <span className="ml-2">{t('run', { route: b.route, direction: t(b.direction) })}</span>
                  <span className="ml-2 text-ink-soft">{b.driver} · {t('riders', { count: b.riders })}</span>
                </span>
                <span className="flex flex-wrap items-center gap-3">
                  <span role="status" className={b.quiet ? 'font-semibold text-alarm' : 'text-ink-soft'}>
                    {b.lastHeardAt ? (b.quiet ? t('quietFor', { minutes: minutesAgo(b.lastHeardAt) }) : t('heard', { minutes: minutesAgo(b.lastHeardAt) })) : t('noPosition')}
                  </span>
                  {b.lat !== null && b.lng !== null && (
                    <a className="underline" href={`https://www.openstreetmap.org/?mlat=${b.lat}&mlon=${b.lng}#map=16/${b.lat}/${b.lng}`} target="_blank" rel="noopener noreferrer" aria-label={t('openNamed', { name: b.vehicle })}>{t('open')}</a>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}
