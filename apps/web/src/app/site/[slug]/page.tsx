'use client';
import type { PublicPage } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useParams } from 'next/navigation';
import { SiteMenu } from '@/components/site-menu';
import { LoadError, Loading } from '@/components/ui';
import { api, ApiError } from '@/lib/api';

/** A published page of the school's public website. The body is plain text and is rendered as text. */
export default function SitePage() {
  const t = useTranslations('engage');
  const { slug } = useParams<{ slug: string }>();
  const q = useQuery({ queryKey: ['site', slug], retry: false, queryFn: () => api<PublicPage>(`/public/site/${encodeURIComponent(slug)}`) });
  return (
    <>
    <SiteMenu />
    <main className="mx-auto max-w-2xl px-4 py-12">
      {q.error instanceof ApiError && q.error.status === 404 ? (
        <h1 className="text-[22px] font-semibold">{t('pageNotFound')}</h1>
      ) : q.error ? (
        <LoadError error={q.error} retry={() => void q.refetch()} />
      ) : !q.data ? (
        <Loading />
      ) : (
        <article>
          <h1 className="text-[28px] font-semibold leading-tight">{q.data.title}</h1>
          {q.data.hasImage && <img className="mt-4 h-auto max-w-full rounded-control" src={`/api/v1/public/site-image/${encodeURIComponent(slug)}`} alt="" />}
          <div className="mt-6 whitespace-pre-line leading-relaxed">{q.data.body}</div>
        </article>
      )}
    </main>
    </>
  );
}
