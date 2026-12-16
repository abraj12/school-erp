'use client';
import type { OnlineOrder, PortalFees } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '@/lib/api';
import { rupees } from '@/lib/money';
import { Button, FormError, LoadError, Loading, Panel } from './ui';

interface CheckoutResult {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}
type Checkout = new (options: object) => { open(): void };

/** Loads Razorpay's hosted checkout only when a parent actually chooses to pay. */
function loadCheckout(): Promise<Checkout> {
  const w = window as { Razorpay?: Checkout };
  if (w.Razorpay) return Promise.resolve(w.Razorpay);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = () => (w.Razorpay ? resolve(w.Razorpay) : reject(new Error('The payment window could not be opened.')));
    script.onerror = () => reject(new Error('The payment window could not be opened. Check your connection and try again.'));
    document.body.appendChild(script);
  });
}

export function Fees({ studentId }: { studentId: string }) {
  const t = useTranslations('portal');
  const qc = useQueryClient();
  const [outcome, setOutcome] = useState<'CAPTURED' | 'PENDING' | null>(null);
  const q = useQuery({ queryKey: ['portal-fees', studentId], queryFn: () => api<PortalFees>(`/me/fees?student=${studentId}`) });
  const pay = useMutation({
    mutationFn: async () => {
      const order = await api<OnlineOrder>('/me/payments/online-orders', { method: 'POST', body: { studentId } });
      const Checkout = await loadCheckout();
      const result = await new Promise<CheckoutResult | null>((resolve) => {
        new Checkout({
          key: order.keyId, order_id: order.orderId, amount: order.amount, currency: 'INR',
          handler: (r: CheckoutResult) => resolve(r),
          modal: { ondismiss: () => resolve(null) },
        }).open();
      });
      if (!result) return null;
      try {
        return await api<{ status: 'CAPTURED' | 'PENDING' }>('/me/payments/online-confirmations', {
          method: 'POST',
          body: { orderId: result.razorpay_order_id, paymentId: result.razorpay_payment_id, signature: result.razorpay_signature },
        });
      } catch {
        // Money may have moved even though we could not confirm it here; the gateway's webhook will finish the job.
        return { status: 'PENDING' as const };
      }
    },
    onSuccess: async (r) => {
      setOutcome(r?.status ?? null);
      await qc.invalidateQueries({ queryKey: ['portal-fees', studentId] });
    },
  });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  const f = q.data;
  const open = f.invoices.filter((i) => i.status === 'ISSUED' || i.status === 'PARTIALLY_PAID');
  return (
    <Panel>
      <h2 className="text-lg font-semibold">{t('fees')}</h2>
      {f.outstanding === 0 ? (
        <p className="mt-2 text-sm text-ink-soft">{t('nothingDue')}</p>
      ) : (
        <>
          <p className="mt-2 text-sm">{t('toPay')}: <span className="text-[22px] font-semibold">{rupees(f.outstanding)}</span></p>
          <ul className="mt-3 divide-y divide-line">
            {open.map((i) => (
              <li key={i.id} className="py-3 text-sm">
                <div className="flex justify-between gap-3">
                  <span className="font-semibold">{t('dueBy', { date: i.dueDate })}</span>
                  <span className="font-semibold">{rupees(i.total - i.paid)}</span>
                </div>
                <ul className="mt-1 text-ink-soft">
                  {i.lines.map((l) => (
                    <li key={l.id} className="flex justify-between gap-3">
                      <span>{l.kind === 'CONCESSION' ? t('concession', { description: l.description }) : l.description}</span>
                      <span>{l.kind === 'CONCESSION' ? `−${rupees(l.amount)}` : rupees(l.amount)}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
          {outcome === 'PENDING' ? null : f.onlinePayments ? (
            <Button className="mt-3" disabled={pay.isPending} onClick={() => pay.mutate()}>{t('payNow', { amount: rupees(f.outstanding) })}</Button>
          ) : (
            <p className="mt-3 text-sm">{t('payAtOffice')}</p>
          )}
        </>
      )}
      {f.advance > 0 && <p className="mt-3 text-sm">{t('advance')}: <span className="font-semibold">{rupees(f.advance)}</span></p>}
      <div className="mt-3"><FormError error={pay.error} /></div>
      <p role="status" className="mt-2 text-sm text-board">{outcome === 'CAPTURED' ? t('paySuccess') : outcome === 'PENDING' ? t('payPending') : ''}</p>
      {f.receipts.length > 0 && (
        <>
          <h3 className="mt-4 text-sm font-semibold">{t('receipts')}</h3>
          <ul className="mt-1 flex flex-col gap-1 text-sm">
            {f.receipts.map((r) => (
              <li key={r.id} className="flex flex-wrap justify-between gap-2">
                <span>{t('receiptLine', { number: r.receiptNo, amount: rupees(r.amount), date: r.receivedOn })}</span>
                <a href={`/api/v1/me/receipts/${r.id}/pdf`} download className="text-board underline">{t('downloadReceipt')}</a>
              </li>
            ))}
          </ul>
        </>
      )}
    </Panel>
  );
}
