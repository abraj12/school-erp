'use client';
import type { ApplicationProgress } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useSyncExternalStore } from 'react';
import { Loading } from '@/components/ui';
import { api } from '@/lib/api';

const subscribe = (notify: () => void) => {
  window.addEventListener('hashchange', notify);
  return () => window.removeEventListener('hashchange', notify);
};

export default function TrackApplicationPage() {
  const t = useTranslations('apply');
  // The token is in the part of the address after #, which browsers do not send to any server.
  const token = useSyncExternalStore(subscribe, () => window.location.hash.slice(1), () => null);
  const q = useQuery({
    queryKey: ['application-progress', token],
    enabled: !!token,
    retry: false,
    queryFn: () => api<ApplicationProgress>('/public/applications/track', { method: 'POST', body: { token } }),
  });
  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-md overflow-hidden rounded-panel border border-line bg-paper">
        <h1 className="bg-board px-8 py-5 text-lg font-semibold text-white">{t('trackTitle')}</h1>
        <div className="p-8 text-sm">
          {token === null || (token && q.isPending) ? (
            <Loading />
          ) : !q.data ? (
            <p role="alert">{t('badLink')}</p>
          ) : (
            <div role="status" className="flex flex-col gap-3">
              <p>{t('trackFor', { child: q.data.child, className: q.data.className, number: q.data.applicationNo })}</p>
              <p className="text-base font-semibold">{t(`p_${q.data.progress}`)}</p>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
