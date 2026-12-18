'use client';
import type { SetupStep } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { LoadError, Loading, Panel } from '@/components/ui';
import { list } from '@/lib/learning';

const WHERE: Record<SetupStep['key'], string> = {
  PROFILE: '/app/admin/school', YEAR: '/app/calendar', CLASSES: '/app/academics', SUBJECTS: '/app/academics',
  GRADING: '/app/academics', STAFF: '/app/staff', STUDENTS: '/app/students', FEES: '/app/fees',
};

/** What a new school still has to do, in the order that works. Each step says whether it is done and leads to where it is done. */
export function SetupChecklist() {
  const t = useTranslations('setup');
  const q = useQuery({ queryKey: ['setup-status'], queryFn: list<SetupStep>('/setup/status') });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  const done = q.data.items.filter((s) => s.done).length;
  return (
    <Panel>
      <h2 className="text-lg font-semibold">{t('title')}</h2>
      <p role="status" className="mt-1 text-sm text-ink-soft">{done === q.data.items.length ? t('allDone') : t('progress', { done, total: q.data.items.length })}</p>
      <ol className="mt-3 divide-y divide-line text-sm">
        {q.data.items.map((s) => (
          <li key={s.key} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span>
              <span className="font-semibold">{t(s.key)}</span>
              <span className="block text-ink-soft">{t(`${s.key}_help`)}</span>
            </span>
            <span className="flex items-center gap-3">
              <span className={s.done ? 'text-board' : 'text-ink-soft'}>{s.done ? t('done') : t('todo')}</span>
              <a className="inline-flex min-h-10 items-center underline" href={WHERE[s.key]} aria-label={t('go', { step: t(s.key) })}>{t('open')}</a>
            </span>
          </li>
        ))}
      </ol>
    </Panel>
  );
}
