'use client';
import type { BankLineView, Page } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/me';
import { rupees, toPaise, todayInIndia } from '@/lib/money';

type Open = { kind: 'load' } | { kind: 'settlement' } | { kind: 'explain'; line: BankLineView };

const textarea = 'rounded-control border border-[#8495a6] bg-paper px-3 py-2 text-base font-normal';

export default function BankPage() {
  const t = useTranslations('bank');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const me = useMe();
  const manage = me.data?.permissions.includes('ledger.manage') ?? false;
  const [open, setOpen] = useState<Open | null>(null);
  const [notice, setNotice] = useState('');
  const lines = useQuery({ queryKey: ['bank-lines'], staleTime: 0, queryFn: () => api<Page<BankLineView>>('/bank-statement-lines') });
  const act = useMutation({
    mutationFn: async (f: FormData | null): Promise<string> => {
      if (!open || !f) {
        await api('/bank-statement-lines/rematch', { method: 'POST' });
        return '';
      }
      const text = (k: string) => String(f.get(k) ?? '').trim();
      switch (open.kind) {
        case 'load': {
          const parsed = text('paste').split(/\r?\n/).filter((l) => l.trim()).map((raw, i) => {
            const [date = '', reference = '', amount = '', ...rest] = raw.split(',').map((x) => x.trim());
            const paise = toPaise(amount);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !reference || !(paise > 0)) throw new Error(t('badLine', { line: i + 1 }));
            return { date, reference, amount: paise, description: rest.join(', ') };
          });
          const r = await api<{ added: number; alreadyLoaded: number }>('/bank-statement-lines', { method: 'POST', body: { lines: parsed } });
          return t('loaded', { added: r.added, already: r.alreadyLoaded });
        }
        case 'explain':
          await api(`/bank-statement-lines/${open.line.id}/resolve`, { method: 'POST', body: { note: text('note') } });
          return '';
        case 'settlement':
          await api('/settlements', { method: 'POST', body: {
            providerSettlementId: text('settlementId'), settledOn: text('settledOn'), amount: toPaise(f.get('net')), fees: toPaise(f.get('charges')), tax: toPaise(f.get('tax')),
            utr: text('utr') || undefined, providerPaymentIds: text('paymentIds').split(/\s+/).filter(Boolean),
          } });
          return '';
      }
    },
    onSuccess: async (message) => {
      setNotice(message);
      setOpen(null);
      await qc.invalidateQueries();
    },
  });
  const show = (next: Open) => {
    act.reset();
    setNotice('');
    setOpen(next);
  };
  if (lines.error) return <LoadError error={lines.error} retry={() => void lines.refetch()} />;
  if (!lines.data) return <Loading />;
  const title = open === null ? '' : open.kind === 'load' ? t('load') : open.kind === 'settlement' ? t('settlement') : t('explainTitle', { reference: open.line.reference });
  return (
    <>
      <PageTitle action={<Link href="/app/accounts" className="text-sm text-board underline">{t('back')}</Link>}>{t('title')}</PageTitle>
      {manage && (
        <div className="mb-4 flex flex-wrap gap-2">
          <Button onClick={() => show({ kind: 'load' })}>{t('load')}</Button>
          <Button variant="secondary" onClick={() => show({ kind: 'settlement' })}>{t('settlement')}</Button>
          {lines.data.items.length > 0 && <Button variant="secondary" disabled={act.isPending} onClick={() => act.mutate(null)}>{t('rematch')}</Button>}
        </div>
      )}
      <p role="status" className="mb-3 text-sm text-board">{notice}</p>
      {!open && <div className="mb-3"><FormError error={act.error} /></div>}
      <TablePanel
        title={t('lines')}
        head={[t('date'), t('reference'), t('amount'), t('status'), t('match'), t('actions')]}
        empty={t('none')}
        rows={lines.data.items.map((l) => ({ key: l.id, cells: [l.date, l.reference, rupees(l.amount), t(l.status), l.matchedTo ?? l.note,
          manage && (l.status === 'UNMATCHED' || l.status === 'MISMATCH') && <Button variant="secondary" onClick={() => show({ kind: 'explain', line: l })}>{t('explain')}</Button>,
        ] }))}
      />
      <Dialog title={title} open={open !== null} onClose={() => setOpen(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); act.mutate(new FormData(e.currentTarget)); }}>
          {open?.kind === 'load' && (
            <>
              <p className="text-sm">{t('help')}</p>
              <label className="flex flex-col gap-1 text-sm font-semibold">
                {t('paste')}
                <textarea name="paste" required rows={6} className={textarea} placeholder={`${todayInIndia()}, UTR123456, 7840.00, NEFT CR`} />
              </label>
            </>
          )}
          {open?.kind === 'explain' && <Field label={t('note')} name="note" required minLength={3} />}
          {open?.kind === 'settlement' && (
            <>
              <Field label={t('settlementId')} name="settlementId" required />
              <Field label={t('settledOn')} name="settledOn" type="date" defaultValue={todayInIndia()} required />
              <Field label={t('net')} name="net" inputMode="decimal" required />
              <Field label={t('charges')} name="charges" inputMode="decimal" defaultValue="0" required />
              <Field label={t('tax')} name="tax" inputMode="decimal" defaultValue="0" required />
              <Field label={t('utr')} name="utr" />
              <label className="flex flex-col gap-1 text-sm font-semibold">
                {t('paymentIds')}
                <textarea name="paymentIds" required rows={3} className={textarea} />
              </label>
            </>
          )}
          <FormError error={act.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(null)}>{c('cancel')}</Button>
            <Button type="submit" disabled={act.isPending}>{c('save')}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
