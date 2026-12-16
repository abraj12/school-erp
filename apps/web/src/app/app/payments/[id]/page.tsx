'use client';
import type { ReceiptView } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Button, LoadError, Loading, Panel } from '@/components/ui';
import { api } from '@/lib/api';
import { rupees } from '@/lib/money';

export default function ReceiptPage() {
  const { id } = useParams<{ id: string }>();
  const t = useTranslations('payments');
  const q = useQuery({ queryKey: ['receipt', id], queryFn: () => api<ReceiptView>(`/payments/${id}/receipt`) });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  const r = q.data;
  return (
    <div className="max-w-xl">
      <div className="mb-4 flex items-center justify-between gap-3 print:hidden">
        <Link href="/app/payments" className="text-sm text-board underline">{t('back')}</Link>
        <span className="flex items-center gap-4">
          <a href={`/api/v1/payments/${id}/receipt.pdf`} download className="text-sm text-board underline">{t('download')}</a>
          <Button variant="secondary" onClick={() => window.print()}>{t('print')}</Button>
        </span>
      </div>
      <Panel className="print:border-0 print:p-0">
        {r.school && (
          <div className="mb-4 border-b border-line pb-4">
            <div className="text-lg font-semibold">{r.school.name}</div>
            <div className="text-sm text-ink-soft">{r.school.legalName}</div>
          </div>
        )}
        <h1 className="text-[22px] font-semibold">{t('receiptTitle')}</h1>
        <dl className="mt-4 grid grid-cols-2 gap-y-2 text-sm">
          <dt>{t('receipt')}</dt><dd className="text-right font-semibold">{r.receiptNo}</dd>
          <dt>{t('date')}</dt><dd className="text-right">{r.receivedOn}</dd>
          <dt>{t('receivedFor')}</dt><dd className="text-right">{r.student}</dd>
          <dt>{t('admissionNo')}</dt><dd className="text-right">{r.admissionNo}</dd>
          <dt>{t('methodShort')}</dt><dd className="text-right">{t(r.method)}{r.instrumentRef ? `, ${r.instrumentRef}` : ''}</dd>
          <dt>{t('status')}</dt><dd className="text-right">{t(r.status)}</dd>
        </dl>
        <dl className="mt-4 grid grid-cols-2 gap-y-2 border-t border-line pt-4 text-sm">
          {r.allocations.map((a) => (
            <div key={a.invoiceNo} className="contents"><dt>{t('towards', { number: a.invoiceNo })}</dt><dd className="text-right">{rupees(a.amount)}</dd></div>
          ))}
          {r.advance > 0 && <><dt>{t('advance')}</dt><dd className="text-right">{rupees(r.advance)}</dd></>}
          <dt className="text-base font-semibold">{t('amount')}</dt><dd className="text-right text-base font-semibold">{rupees(r.amount)}</dd>
        </dl>
        {r.status === 'PENDING' && <p className="mt-4 text-sm">{t('subjectTo')}</p>}
      </Panel>
    </div>
  );
}
