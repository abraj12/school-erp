'use client';
import type { PublicNews } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { SiteMenu } from '@/components/site-menu';
import { LoadError, Loading } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/learning';

/** The school's published news, newest first. */
export default function NewsPage() {
  const t = useTranslations('engage');
  const q = useQuery({ queryKey: ['public-news'], retry: false, queryFn: () => api<PublicNews[]>('/public/news') });
  return (
    <>
      <SiteMenu />
      <main className="mx-auto max-w-2xl px-4 py-12">
        <h1 className="text-[28px] font-semibold leading-tight">{t('news')}</h1>
        {q.error ? <LoadError error={q.error} retry={() => void q.refetch()} /> : !q.data ? <Loading /> : q.data.length === 0 ? <p className="mt-6 text-ink-soft">{t('noNewsYet')}</p> : (
          <ul className="mt-6 flex flex-col gap-8">
            {q.data.map((n) => (
              <li key={n.id}>
                <article>
                  <h2 className="text-xl font-semibold">{n.title}</h2>
                  <p className="text-sm text-ink-soft">{dateTime.format(new Date(n.publishedAt))}</p>
                  <div className="mt-2 whitespace-pre-line leading-relaxed">{n.body}</div>
                </article>
              </li>
            ))}
          </ul>
        )}
      </main>
    </>
  );
}
