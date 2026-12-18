'use client';
import type { MenuItem } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';

/** The school website's menu: the pages the school put in it, in its order, and the news. */
export function SiteMenu() {
  const t = useTranslations('engage');
  const q = useQuery({ queryKey: ['site-menu'], retry: false, queryFn: () => api<MenuItem[]>('/public/site-menu') });
  return (
    <nav aria-label={t('siteMenu')} className="border-b border-line bg-paper">
      <ul className="mx-auto flex max-w-2xl flex-wrap gap-x-5 gap-y-1 px-4 py-3 text-sm">
        {q.data?.map((m) => <li key={m.slug}><a className="inline-flex min-h-10 items-center underline" href={`/site/${m.slug}`}>{m.title}</a></li>)}
        <li><a className="inline-flex min-h-10 items-center underline" href="/news">{t('news')}</a></li>
      </ul>
    </nav>
  );
}
