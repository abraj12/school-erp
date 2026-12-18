'use client';
import type { GateScanView, MaterialPassView } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { useForms } from '@/components/ops';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, Panel } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime, inIndia, list, useCan, useSend } from '@/lib/learning';

type Forms = ReturnType<typeof useForms>;

/** A pass number as a QR code, drawn here so no request is needed. */
export function PassCode({ number, label }: { number: string; label: string }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    void QRCode.toDataURL(number, { margin: 2, width: 240 }).then(setSrc);
  }, [number]);
  return src ? <img src={src} alt={label} width={240} height={240} /> : null;
}

/**
 * The guard scans a printed pass. A scanner types the number and presses Enter, so a text field that is
 * already focused is all it needs; the number can also be typed by hand.
 */
export function Scan() {
  const t = useTranslations('scan');
  const [found, setFound] = useState<GateScanView | null>(null);
  const [lookupError, setLookupError] = useState<Error | null>(null);
  const act = useSend(() => setFound(null));
  const look = async (code: string) => {
    setLookupError(null);
    setFound(null);
    try {
      setFound(await api<GateScanView>(`/gate/scan?code=${encodeURIComponent(code)}`));
    } catch (e) {
      setLookupError(e instanceof Error ? e : new Error(String(e)));
    }
  };
  const p = found?.pass;
  const base = found?.type === 'MATERIAL' ? '/gate/material-passes' : '/gate/passes';
  // What may happen next depends on the state the pass is in.
  const next = !found || !p ? null
    : found.type === 'PERSON'
      ? (p.status === 'APPROVED' ? 'out' : p.status === 'USED_OUT' && p.kind === 'STAFF_EXIT' ? 'in' : null)
      : (found.pass.status === 'APPROVED' ? (found.pass.direction === 'OUT' ? 'out' : 'in') : found.pass.status === 'OUT' ? 'in' : null);
  return (
    <Panel>
      <h2 className="text-lg font-semibold">{t('title')}</h2>
      <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); const form = e.currentTarget; const code = String(new FormData(form).get('code')).trim(); if (code) void look(code).then(() => form.reset()); }}>
        <Field label={t('code')} name="code" autoComplete="off" autoFocus required />
        <Button type="submit">{t('find')}</Button>
      </form>
      <FormError error={lookupError ?? act.error} />
      {found && p && (
        <div role="status" className="mt-4 flex flex-col gap-2 rounded-control border border-line p-3 text-sm">
          <p className="font-semibold">{p.passNo}</p>
          <p>
            {found.type === 'PERSON'
              ? `${found.pass.person}${found.pass.escort ? ` — ${t('leavingWith', { name: found.pass.escort })}` : ''}`
              : `${found.pass.description} (${t(found.pass.direction === 'OUT' ? 'goingOut' : 'comingIn')})`}
          </p>
          <p className="text-ink-soft">{t('validUntil', { when: dateTime.format(new Date(p.validUntil)) })} · {t(`state_${p.status}`)}</p>
          {next ? (
            <div><Button disabled={act.isPending} onClick={() => act.mutate({ path: `${base}/${p.id}/${next}` })}>{t(next === 'out' ? 'letOut' : 'markBack')}</Button></div>
          ) : <p className="font-semibold text-alarm">{t('notUsable')}</p>}
        </div>
      )}
    </Panel>
  );
}

/** Goods leaving or arriving: asked for at the desk, approved by somebody else, recorded at the gate. */
export function MaterialPasses({ f }: { f: Forms }) {
  const t = useTranslations('scan');
  const can = useCan();
  const [code, setCode] = useState<MaterialPassView | null>(null);
  const passes = useQuery({ queryKey: ['material-passes'], queryFn: list<MaterialPassView>('/material-passes') });
  if (passes.error) return <LoadError error={passes.error} retry={() => void passes.refetch()} />;
  if (!passes.data) return <Loading />;
  return (
    <>
      <TablePanel
        title={t('goods')}
        action={<Button variant="secondary" onClick={() => f.show({
          title: t('newGoodsPass'), path: '/material-passes',
          fields: [
            { name: 'direction', label: t('direction'), options: [{ value: 'OUT', label: t('goingOut') }, { value: 'IN', label: t('comingIn') }] },
            { name: 'what', label: t('what') }, { name: 'who', label: t('carriedBy') }, { name: 'why', label: t('why') },
            { name: 'back', label: t('comesBack'), type: 'checkbox', optional: true },
            { name: 'from', label: t('from'), type: 'datetime-local' }, { name: 'until', label: t('until'), type: 'datetime-local' },
          ],
          body: (v) => ({ direction: v.direction, description: v.what, carriedBy: v.who, reason: v.why, returnable: v.direction === 'OUT' && v.back === 'on', validFrom: inIndia(v.from!), validUntil: inIndia(v.until!) }),
        })}>{t('newGoodsPass')}</Button>}
        head={[t('number'), t('what'), t('direction'), t('status'), t('actions')]}
        empty={t('noGoods')}
        rows={passes.data.items.map((m) => ({ key: m.id, cells: [m.passNo, m.description, t(m.direction === 'OUT' ? 'goingOut' : 'comingIn'), t(`state_${m.status}`),
          <span key="a" className="flex flex-wrap gap-2">
            {can('gate_passes.approve') && m.status === 'REQUESTED' && (
              <>
                <Button variant="secondary" aria-label={t('approveNamed', { name: m.passNo })} onClick={() => f.act(`/material-passes/${m.id}/decision`, { approve: true })}>{t('approve')}</Button>
                <Button variant="secondary" aria-label={t('refuseNamed', { name: m.passNo })} onClick={() => f.act(`/material-passes/${m.id}/decision`, { approve: false })}>{t('refuse')}</Button>
              </>
            )}
            {m.status === 'APPROVED' && <Button variant="secondary" aria-label={t('showCodeNamed', { name: m.passNo })} onClick={() => setCode(m)}>{t('showCode')}</Button>}
          </span>,
        ] }))}
      />
      <Dialog title={code ? t('codeFor', { name: code.passNo }) : ''} open={code !== null} onClose={() => setCode(null)}>
        {code && (
          <div className="flex flex-col items-center gap-3 text-sm">
            <PassCode number={code.passNo} label={t('codeAlt', { name: code.passNo })} />
            <p>{code.passNo} â€” {code.description}</p>
            <Button variant="secondary" onClick={() => setCode(null)}>{t('close')}</Button>
          </div>
        )}
      </Dialog>
    </>
  );
}
