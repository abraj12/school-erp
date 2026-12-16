'use client';
import type { AdminDashboard, TeachingToday } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { LoadError, Loading, PageTitle, Panel } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/me';
import { rupees } from '@/lib/money';

function Today() {
  const t = useTranslations('home');
  const q = useQuery({ queryKey: ['teaching-today'], queryFn: () => api<TeachingToday>('/me/teaching/today') });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <Panel>
      <h2 className="mb-3 text-lg font-semibold">{t('today')}</h2>
      {q.data.sections.length === 0 ? (
        <p className="text-sm text-ink-soft">{t('noClasses')}</p>
      ) : (
        <ul className="divide-y divide-line">
          {q.data.sections.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
              <span>
                <span className="font-semibold">{s.class} {s.section}</span>
                <span className="ml-3 text-ink-soft">{t(s.register)}</span>
              </span>
              {s.register !== 'NOT_A_SCHOOL_DAY' && (
                <Link href="/app/attendance" className="flex min-h-10 items-center rounded-control bg-board px-4 font-semibold text-white hover:bg-board-strong">
                  {t('openAttendance')}
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Dashboard() {
  const t = useTranslations('home');
  const q = useQuery({ queryKey: ['dashboard'], queryFn: () => api<AdminDashboard>('/dashboards/admin') });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  const d = q.data;
  const rows: { label: string; value: string; href: string }[] = [
    ...(d.approvals > 0 ? [{ label: t('approvalsCard'), value: String(d.approvals), href: '/app/approvals' }] : []),
    ...(d.attendance ? [{ label: t('attendanceCard'), value: t('attendanceValue', d.attendance), href: '/app/attendance' }] : []),
    ...(d.money ? [
      { label: t('collectedToday'), value: rupees(d.money.collectedToday), href: '/app/payments' },
      { label: t('collectedMonth'), value: rupees(d.money.collectedThisMonth), href: '/app/payments' },
      { label: t('outstanding'), value: rupees(d.money.outstanding), href: '/app/invoices' },
    ] : []),
    ...(d.admissions ? [
      { label: t('enquiriesCard'), value: String(d.admissions.newEnquiries), href: '/app/admissions' },
      { label: t('applicationsCard'), value: String(d.admissions.openApplications), href: '/app/admissions' },
    ] : []),
  ];
  return (
    <Panel className="!p-0">
      {rows.length === 0 ? (
        <p className="p-6 text-sm text-ink-soft">{t('empty')}</p>
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((r) => (
            <li key={r.label}>
              <Link href={r.href} className="flex flex-wrap items-baseline justify-between gap-2 px-6 py-4 hover:bg-ground">
                <span className="text-sm">{r.label}</span>
                <span className="text-lg font-semibold">{r.value}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export default function HomePage() {
  const t = useTranslations('home');
  const me = useMe();
  return (
    <>
      <PageTitle>{t('greeting', { name: me.data?.name ?? '' })}</PageTitle>
      <div className="flex max-w-2xl flex-col gap-6">
        {me.data?.roles.includes('TEACHER') && <Today />}
        <Dashboard />
      </div>
    </>
  );
}
