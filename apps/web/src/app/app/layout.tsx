'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { Button, LoadError, Loading } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useMe } from '@/lib/me';

// Hiding a link is a convenience. The API decides what each request may do.
const items = [
  { href: '/app', key: 'home', permission: null },
  { href: '/app/notifications', key: 'notifications', permission: null },
  { href: '/app/approvals', key: 'approvals', permission: null },
  { href: '/app/admissions', key: 'admissions', permission: 'enquiries.read' },
  { href: '/app/students', key: 'students', permission: 'students.read' },
  { href: '/app/academics', key: 'academics', permission: 'sections.read' },
  { href: '/app/attendance', key: 'attendance', permission: 'attendance.read' },
  { href: '/app/timetable', key: 'timetable', permission: 'timetables.read' },
  { href: '/app/homework', key: 'homework', permission: 'homework.read' },
  { href: '/app/exams', key: 'exams', permission: 'exams.read' },
  { href: '/app/report-cards', key: 'reportCards', permission: 'report_cards.read' },
  { href: '/app/promotion', key: 'promotion', permission: ['promotion.manage', 'academic_years.rollover'] },
  { href: '/app/certificates', key: 'certificates', permission: 'certificates.read' },
  { href: '/app/my-work', key: 'myWork', permission: 'requisitions.create' },
  { href: '/app/front-desk', key: 'frontDesk', permission: ['visitors.manage', 'gate_passes.request', 'gate_passes.verify', 'incidents.manage'] },
  { href: '/app/complaints', key: 'complaints', permission: 'complaints.handle' },
  { href: '/app/health', key: 'health', permission: 'health.manage' },
  { href: '/app/library', key: 'library', permission: ['library.manage', 'fees.manage'] },
  { href: '/app/my-trips', key: 'myTrips', permission: 'trips.operate' },
  { href: '/app/transport', key: 'transport', permission: 'transport.manage' },
  { href: '/app/hostel', key: 'hostel', permission: ['hostels.operate', 'hostel_admissions.approve'] },
  { href: '/app/mess', key: 'mess', permission: 'mess.manage' },
  { href: '/app/messages', key: 'messages', permission: 'requisitions.create' },
  { href: '/app/online-learning', key: 'onlineLearning', permission: ['lms.manage', 'questions.approve'] },
  { href: '/app/more', key: 'more', permission: 'requisitions.create' },
  { href: '/app/invoices', key: 'invoices', permission: 'invoices.read' },
  { href: '/app/payments', key: 'payments', permission: 'payments.read' },
  { href: '/app/fees', key: 'fees', permission: 'fees.read' },
  { href: '/app/expenses', key: 'expenses', permission: 'expenses.submit' },
  { href: '/app/accounts', key: 'accounts', permission: 'ledger.read' },
  { href: '/app/calendar', key: 'calendar', permission: 'academic_years.read' },
  { href: '/app/events', key: 'events', permission: 'events.manage' },
  { href: '/app/circulars', key: 'circulars', permission: 'school_documents.read' },
  { href: '/app/announcements', key: 'announcements', permission: 'announcements.manage' },
  { href: '/app/facilities', key: 'facilities', permission: 'rooms.read' },
  { href: '/app/staff', key: 'staff', permission: 'employees.read' },
  { href: '/app/hr', key: 'hr', permission: ['staff_attendance.manage', 'staff_leave.manage', 'duties.manage', 'recruitment.manage'] },
  { href: '/app/payroll', key: 'payroll', permission: 'payroll.read' },
  { href: '/app/purchasing', key: 'purchasing', permission: 'purchases.read' },
  { href: '/app/repairs', key: 'repairs', permission: 'maintenance.manage' },
  { href: '/app/id-cards', key: 'idCards', permission: 'id_cards.manage' },
  { href: '/app/emergency', key: 'emergency', permission: 'emergency.broadcast' },
  { href: '/app/website', key: 'website', permission: ['website.manage', 'gallery.manage', 'alumni.manage'] },
  { href: '/app/reports', key: 'reports', permission: ['students.read', 'employees.read', 'invoices.read'] },
  { href: '/app/insights', key: 'insights', permission: ['analytics.academic.read', 'invoices.read', 'attendance_devices.manage'] },
  { href: '/app/admin/import', key: 'dataImport', permission: 'data.import' },
  { href: '/app/admin/users', key: 'users', permission: 'users.read' },
  { href: '/app/admin/roles', key: 'roles', permission: 'roles.read' },
  { href: '/app/admin/audit', key: 'audit', permission: 'audit.read' },
  { href: '/app/admin/setup', key: 'setup', permission: 'school.manage' },
  { href: '/app/admin/integrations', key: 'integrations', permission: 'integrations.read' },
  { href: '/app/admin/school', key: 'school', permission: 'school.manage' },
  { href: '/app/admin/settings', key: 'settings', permission: 'settings.read' },
  { href: '/app/admin/system', key: 'systemHealth', permission: 'system.health.read' },
  { href: '/app/account', key: 'account', permission: null },
] as const;

export default function StaffLayout({ children }: { children: ReactNode }) {
  const t = useTranslations();
  const router = useRouter();
  const pathname = usePathname();
  const qc = useQueryClient();
  const me = useMe();
  const signedOut = me.error instanceof ApiError && me.error.status === 401;
  const needsMfa = me.data?.mfaSetupRequired === true;
  const parentOnly = me.data !== undefined && me.data.roles.length > 0 && me.data.roles.every((r) => r === 'PARENT');
  useEffect(() => {
    if (signedOut) router.replace('/login');
    else if (needsMfa) router.replace('/setup-mfa');
    else if (parentOnly) router.replace('/portal');
  }, [signedOut, needsMfa, parentOnly, router]);
  const signOut = useMutation({
    mutationFn: () => api('/auth/logout', { method: 'POST' }),
    onSuccess: () => {
      qc.clear();
      router.replace('/login');
    },
  });

  if (me.error && !signedOut) {
    return (
      <div className="p-6">
        <LoadError error={me.error} retry={() => void me.refetch()} />
      </div>
    );
  }
  if (!me.data || needsMfa || signedOut || parentOnly) {
    return (
      <div className="p-6">
        <Loading />
      </div>
    );
  }
  const can = (p: string | readonly string[] | null) => p === null || (typeof p === 'string' ? [p] : p).some((k) => me.data.permissions.includes(k));
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-board-strong bg-board px-4 text-white print:hidden md:px-5">
        <div className="text-lg font-semibold">{t('app.name')}</div>
        <div className="flex min-w-0 items-center gap-3">
          <span className="truncate text-sm">{me.data.name}</span>
          <Button variant="secondary" onClick={() => signOut.mutate()}>{t('auth.signOut')}</Button>
        </div>
      </header>
      <div className="flex-1 md:grid md:grid-cols-[15rem_1fr]">
        <div className="sticky top-14 z-20 bg-board text-white print:hidden md:static md:z-auto">
        <nav aria-label={t('nav.label')} className="md:sticky md:top-14 md:max-h-[calc(100dvh-6rem)] md:overflow-y-auto">
          <ul className="flex gap-1 overflow-x-auto p-2 md:flex-col md:overflow-x-visible">
            {items
              .filter((i) => can(i.permission))
              .map((i) => (
                <li key={i.href} className="shrink-0">
                  <Link
                    href={i.href}
                    aria-current={pathname === i.href ? 'page' : undefined}
                    className={`flex min-h-10 items-center rounded-control px-3 text-sm print:hidden ${
                      pathname === i.href ? 'bg-paper text-ink' : 'hover:bg-board-strong'
                    }`}
                  >
                    {t(`nav.${i.key}`)}
                  </Link>
                </li>
              ))}
          </ul>
        </nav>
        </div>
        <main className="min-w-0 p-4 md:p-8">{children}</main>
      </div>
      <footer className="sticky bottom-0 z-30 flex h-10 items-center justify-center border-t border-line bg-paper px-4 text-xs text-ink-soft print:hidden">
        {t('app.footer')}
      </footer>
    </div>
  );
}
