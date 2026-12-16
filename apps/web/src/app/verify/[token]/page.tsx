'use client';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useParams } from 'next/navigation';
import { LoadError, Loading, Panel } from '@/components/ui';
import { api } from '@/lib/api';

type Result = { valid: true; kind: string; holder: string; issuedOn: string } | { valid: false; revoked?: boolean };

/** Where the QR code on a report card or certificate leads. Open to anyone, so it says as little as possible. */
export default function VerifyPage() {
  const t = useTranslations('verify');
  const { token } = useParams<{ token: string }>();
  const q = useQuery({ queryKey: ['verify', token], retry: false, queryFn: () => api<Result>(`/public/verify/${encodeURIComponent(token)}`) });
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center p-4">
      {q.error ? (
        <LoadError error={q.error} retry={() => void q.refetch()} />
      ) : !q.data ? (
        <Loading />
      ) : (
        <Panel>
          <h1 className="text-[22px] font-semibold leading-tight">{q.data.valid ? t('validTitle') : q.data.revoked ? t('revokedTitle') : t('unknownTitle')}</h1>
          {q.data.valid ? (
            <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-ink-soft">{t('document')}</dt><dd>{q.data.kind}</dd>
              <dt className="text-ink-soft">{t('holder')}</dt><dd>{q.data.holder}</dd>
              <dt className="text-ink-soft">{t('issued')}</dt><dd>{q.data.issuedOn}</dd>
            </dl>
          ) : (
            <p className="mt-3 text-sm">{q.data.revoked ? t('revokedBody') : t('unknownBody')}</p>
          )}
          {q.data.valid && <p className="mt-4 text-sm text-ink-soft">{t('privacy')}</p>}
        </Panel>
      )}
    </main>
  );
}
