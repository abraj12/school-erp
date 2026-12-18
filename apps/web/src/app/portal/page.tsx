'use client';
import type { ChildView, NotificationList, Page, PortalHome } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Fees } from '@/components/portal-fees';
import { LibraryBooks, ParentComplaints } from '@/components/portal-campus';
import { NotificationSettings, Notices } from '@/components/portal-notices';
import { ContactDetails } from '@/components/portal-contact';
import { PtmBooking } from '@/components/ptm';
import { LeaveRequests } from '@/components/portal-leave';
import { Learning, UpcomingCalendar } from '@/components/portal-learning';
import { ChildEngagement, SharedAlbums } from '@/components/portal-engagement';
import { Residential } from '@/components/portal-residential';
import { Button, LoadError, Loading, Panel, Select } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useMe } from '@/lib/me';

function Child({ child }: { child: ChildView }) {
  const t = useTranslations('portal');
  const q = useQuery({ queryKey: ['portal-home', child.id], queryFn: () => api<PortalHome>(`/me/home?student=${child.id}`) });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  const a = q.data.attendance;
  return (
    <Panel>
      <h2 className="text-lg font-semibold">{[child.firstName, child.lastName].filter(Boolean).join(' ')}</h2>
      {child.class && <p className="mt-1 text-sm text-ink-soft">{t('classLine', { cls: child.class, section: child.section ?? '' })}</p>}
      <h3 className="mt-5 text-sm font-semibold">{t('attendance')}</h3>
      {!a || a.percent === null ? (
        <p className="mt-1 text-sm text-ink-soft">{t('noDays')}</p>
      ) : (
        <p className="mt-1 text-sm">{t('percent', { percent: a.percent, days: a.workingDays })}</p>
      )}
      {a && <p className="mt-1 text-sm">{t('today')}: <span className="font-semibold">{a.today ? t(a.today) : t('notMarked')}</span></p>}
    </Panel>
  );
}

export default function PortalPage() {
  const t = useTranslations();
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const signedOut = me.error instanceof ApiError && me.error.status === 401;
  useEffect(() => {
    if (signedOut) router.replace('/login');
  }, [signedOut, router]);
  const children = useQuery({ queryKey: ['children'], enabled: me.isSuccess, queryFn: () => api<Page<ChildView>>('/me/children') });
  const notices = useQuery({ queryKey: ['notifications'], enabled: me.isSuccess, queryFn: () => api<NotificationList>('/me/notifications') });
  const [chosen, setChosen] = useState('');
  // A student's own sign-in shows their school work; money, health, transport and leave stay with parents.
  const studentOnly = (me.data?.roles ?? []).length > 0 && (me.data?.roles ?? []).every((r) => r === 'STUDENT');
  const signOut = useMutation({
    mutationFn: () => api('/auth/logout', { method: 'POST' }),
    onSuccess: () => {
      qc.clear();
      router.replace('/login');
    },
  });

  const error = (me.error && !signedOut ? me.error : null) ?? children.error;
  const child = children.data?.items.find((x) => x.id === chosen) ?? children.data?.items[0];
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-30 flex items-center justify-between bg-board px-5 py-3 text-white">
        <h1 className="text-lg font-semibold">{t('portal.title')}</h1>
        <Button variant="secondary" onClick={() => signOut.mutate()}>{t('auth.signOut')}</Button>
      </header>
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-6 p-4">
        {error ? (
          <LoadError error={error} retry={() => void qc.invalidateQueries()} />
        ) : !children.data ? (
          <Loading />
        ) : !child ? (
          <Panel><p className="text-sm text-ink-soft">{t('portal.none')}</p></Panel>
        ) : (
          <>
            {children.data.items.length > 1 && (
              <Select label={t('portal.child')} value={child.id} onChange={(e) => setChosen(e.target.value)}>
                {children.data.items.map((x) => <option key={x.id} value={x.id}>{x.firstName}</option>)}
              </Select>
            )}
            <Child key={child.id} child={child} />
            {!studentOnly && <LeaveRequests key={`leave-${child.id}`} studentId={child.id} />}
            {!studentOnly && <PtmBooking key={`ptm-${child.id}`} studentId={child.id} />}
            {!studentOnly && <Fees key={`fees-${child.id}`} studentId={child.id} />}
            <Learning key={`learning-${child.id}`} studentId={child.id} student={studentOnly} />
            {!studentOnly && (
              <>
                <LibraryBooks key={`library-${child.id}`} studentId={child.id} />
                <Residential key={`residential-${child.id}`} studentId={child.id} />
                <ChildEngagement key={`engagement-${child.id}`} studentId={child.id} />
                <SharedAlbums />
                <UpcomingCalendar />
                <ParentComplaints />
              </>
            )}
          </>
        )}
        <Notices />
        {notices.data && (
          <Panel>
            <h2 className="mb-3 text-lg font-semibold">{t('notifications.title')}</h2>
            {notices.data.items.length === 0 ? (
              <p className="text-sm text-ink-soft">{t('notifications.none')}</p>
            ) : (
              <ul className="divide-y divide-line">
                {notices.data.items.map((n) => (
                  <li key={n.id} className="py-3 text-sm">
                    <div className="font-semibold">{n.title}</div>
                    <p className="mt-1 whitespace-pre-line text-ink-soft">{n.body}</p>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        )}
        {!studentOnly && <ContactDetails />}
        <NotificationSettings />
      </main>
      <footer className="sticky bottom-0 z-30 flex h-10 items-center justify-center border-t border-line bg-paper px-4 text-xs text-ink-soft print:hidden">
        {t('app.footer')}
      </footer>
    </div>
  );
}
