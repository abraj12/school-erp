'use client';
import type { AssetView, EmployeeView, InventoryItemView, ItemRequestView, PurchaseOrderListItem, PurchaseOrderView, RequisitionView, VendorBillView, VendorView } from '@erp/contracts';
import { useState } from 'react';
import { api } from '@/lib/api';
import { rupees } from '@/lib/money';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle } from '@/components/ui';
import { list, useCan } from '@/lib/learning';
import { useForms, opts, paiseOf } from '@/components/ops';

type Forms = ReturnType<typeof useForms>;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

function Order({ id, f }: { id: string; f: Forms }) {
  const t = useTranslations('ops');
  const can = useCan();
  const q = useQuery({ queryKey: ['purchase-order', id], queryFn: () => api<PurchaseOrderView>(`/purchase-orders/${id}`) });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  const o = q.data;
  const open = o.status === 'APPROVED' || o.status === 'PARTIALLY_RECEIVED';
  return (
    <TablePanel
      title={t('orderTitle', { number: o.poNo, vendor: o.vendor, status: t(o.status) })}
      action={
        <span className="flex flex-wrap gap-2">
          {can('purchases.manage') && !['PENDING_APPROVAL', 'CANCELLED'].includes(o.status) && <Button variant="secondary" onClick={() => f.show({
            title: t('recordBill'), path: `/purchase-orders/${id}/bills`,
            fields: [{ name: 'no', label: t('billNumber') }, { name: 'amount', label: t('amountRupees'), type: 'number' }, { name: 'on', label: t('billDate'), type: 'date', value: today() }, { name: 'kind', label: t('kind'), options: (['SUPPLIES', 'ASSETS'] as const).map((k) => ({ value: k, label: t(k) })) }],
            body: (v) => ({ billNo: v.no, amount: paiseOf(v.amount!), billedOn: v.on, kind: v.kind }),
          })}>{t('recordBill')}</Button>}
          {can('purchases.manage') && open && <Button variant="secondary" onClick={() => f.show({ title: t('closeShort'), path: `/purchase-orders/${id}/close`, fields: [{ name: 'reason', label: t('reason') }], body: (v) => ({ reason: v.reason }) })}>{t('closeShort')}</Button>}
        </span>
      }
      head={[t('item'), t('ordered'), t('received'), t('unitPrice'), t('actions')]}
      empty=""
      rows={o.lines.map((l) => ({ key: l.id, cells: [l.item, `${l.quantity} ${l.unit}`, l.received, rupees(l.unitPrice),
        can('inventory.manage') && open && l.received < l.quantity && <ReceiveButton key="r" orderId={id} lineId={l.id} item={l.item} />,
      ] }))}
    />
  );
}

function ReceiveButton({ orderId, lineId, item }: { orderId: string; lineId: string; item: string }) {
  const t = useTranslations('ops');
  const c = useTranslations('common');
  const [open, setOpen] = useState(false);
  // One key per opened form: pressing Save twice, or retrying after a dropped connection, counts once.
  const [key, setKey] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  return (
    <>
      <Button variant="secondary" onClick={() => { setKey(crypto.randomUUID()); setError(null); setOpen(true); }}>{t('recordDelivery')}</Button>
      <Dialog title={t('deliveryOf', { item })} open={open} onClose={() => setOpen(false)}>
        <form className="flex flex-col gap-4" onSubmit={async (e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          setBusy(true);
          setError(null);
          try {
            await api(`/purchase-orders/${orderId}/receipts`, { method: 'POST', idempotencyKey: key, body: { receivedOn: today(), lines: [{ orderLineId: lineId, accepted: Number(form.get('accepted')), rejected: Number(form.get('rejected') || 0) }] } });
            setOpen(false);
            await qc.invalidateQueries();
          } catch (err) {
            setError(err);
          } finally {
            setBusy(false);
          }
        }}>
          <Field label={t('accepted')} name="accepted" type="number" min={0} required />
          <Field label={t('rejected')} name="rejected" type="number" min={0} defaultValue={0} />
          <FormError error={error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)}>{c('cancel')}</Button>
            <Button type="submit" disabled={busy}>{c('save')}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

function Buying({ f }: { f: Forms }) {
  const t = useTranslations('ops');
  const can = useCan();
  const [open, setOpen] = useState('');
  const vendors = useQuery({ queryKey: ['vendors'], queryFn: list<VendorView>('/vendors') });
  const requests = useQuery({ queryKey: ['purchase-requisitions'], queryFn: list<RequisitionView>('/purchase-requisitions') });
  const orders = useQuery({ queryKey: ['purchase-orders'], queryFn: list<PurchaseOrderListItem>('/purchase-orders') });
  const bills = useQuery({ queryKey: ['vendor-bills'], queryFn: list<VendorBillView>('/vendor-bills') });
  const items = useQuery({ queryKey: ['inventory-items'], queryFn: list<InventoryItemView>('/inventory-items') });
  const error = vendors.error ?? requests.error ?? orders.error ?? bills.error ?? items.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (!vendors.data || !requests.data || !orders.data || !bills.data || !items.data) return <Loading />;
  const active = vendors.data.items.filter((v) => v.status === 'ACTIVE');
  const approved = requests.data.items.filter((r) => r.status === 'APPROVED');
  return (
    <>
      <TablePanel
        title={t('orders')}
        action={can('purchases.manage') && active.length > 0 && items.data.items.length > 0 && <Button onClick={() => f.show({
          title: t('newOrder'), path: '/purchase-orders', submit: t('sendForApproval'),
          fields: [{ name: 'vendor', label: t('vendor'), options: opts(active) }, { name: 'request', label: t('forRequest'), options: [{ value: '', label: t('noRequest') }, ...approved.map((r) => ({ value: r.id, label: r.reqNo }))] }, { name: 'item', label: t('item'), options: opts(items.data!.items) }, { name: 'quantity', label: t('quantity'), type: 'number' }, { name: 'price', label: t('unitPriceRupees'), type: 'number' },
            ...[2, 3].flatMap((n) => [
              { name: `item${n}`, label: t(n === 2 ? 'secondItem' : 'thirdItem'), options: [{ value: '', label: t('noOtherItem') }, ...opts(items.data!.items)] },
              { name: `quantity${n}`, label: t('quantityOf', { n: t(n === 2 ? 'second' : 'third') }), type: 'number' as const, optional: true },
              { name: `price${n}`, label: t('priceOf', { n: t(n === 2 ? 'second' : 'third') }), type: 'number' as const, optional: true },
            ])],
          body: (v) => ({
            vendorId: v.vendor, ...(v.request ? { requisitionId: v.request } : {}),
            lines: [
              { itemId: v.item, quantity: Number(v.quantity), unitPrice: paiseOf(v.price!) },
              ...[2, 3].filter((n) => v[`item${n}`]).map((n) => ({ itemId: v[`item${n}`]!, quantity: Number(v[`quantity${n}`]), unitPrice: paiseOf(v[`price${n}`] ?? '') })),
            ],
          }),
        })}>{t('newOrder')}</Button>}
        head={[t('number'), t('vendor'), t('total'), t('status'), t('actions')]}
        empty={t('noOrders')}
        rows={orders.data.items.map((o) => ({ key: o.id, cells: [o.poNo, o.vendor, rupees(o.total), t(o.status), <Button key="o" variant="secondary" onClick={() => setOpen(o.id)}>{t('open')}</Button>] }))}
      />
      {open && <Order id={open} f={f} />}
      <TablePanel
        title={t('bills')}
        head={[t('billNumber'), t('vendor'), t('order'), t('amount'), t('status'), t('actions')]}
        empty={t('noBills')}
        rows={bills.data.items.map((b) => ({ key: b.id, cells: [b.billNo, b.vendor, b.poNo, rupees(b.amount), t(`bill${b.status}`),
          can('purchases.manage') && b.status === 'MATCHED' && <Button key="p" variant="secondary" onClick={() => f.act(`/vendor-bills/${b.id}/pay`)}>{t('markPaid')}</Button>,
        ] }))}
      />
      <TablePanel
        title={t('purchaseRequests')}
        head={[t('number'), t('whatToBuy'), t('whyNeeded'), t('status')]}
        empty={t('noRequests')}
        rows={requests.data.items.map((r) => ({ key: r.id, cells: [r.reqNo, r.items.map((i) => `${i.quantity} x ${i.description}`).join(', '), r.justification, t(r.status)] }))}
      />
      <TablePanel
        title={t('vendors')}
        action={can('vendors.manage') && <Button variant="secondary" onClick={() => f.show({ title: t('addVendor'), path: '/vendors', fields: [{ name: 'code', label: t('code') }, { name: 'name', label: t('name') }], body: (v) => ({ code: v.code, name: v.name }) })}>{t('addVendor')}</Button>}
        head={[t('code'), t('name'), t('status'), t('bank'), t('actions')]}
        empty={t('noVendors')}
        rows={vendors.data.items.map((v) => ({ key: v.id, cells: [v.code, v.name, t(v.status), v.bankLast4 ? t(v.bankConfirmed ? 'bankConfirmed' : 'bankUnconfirmed', { last4: v.bankLast4 }) : '',
          <span key="a" className="flex flex-wrap gap-2">
            {can('vendors.manage') && <Button variant="secondary" onClick={() => f.show({
              title: t('bankOf', { name: v.name }), path: `/vendors/${v.id}/bank`, method: 'PUT',
              fields: [{ name: 'holder', label: t('accountHolder') }, { name: 'number', label: t('accountNumber') }, { name: 'ifsc', label: t('ifsc') }],
              body: (x) => ({ holder: x.holder, accountNumber: x.number, ifsc: x.ifsc }),
            })}>{t('bankDetails')}</Button>}
            {can('vendors.bank.confirm') && v.bankLast4 && !v.bankConfirmed && <Button variant="secondary" onClick={() => f.act(`/vendors/${v.id}/bank/confirm`)}>{t('confirmBank')}</Button>}
          </span>,
        ] }))}
      />
    </>
  );
}

function Store({ f }: { f: Forms }) {
  const t = useTranslations('ops');
  const items = useQuery({ queryKey: ['inventory-items'], queryFn: list<InventoryItemView>('/inventory-items') });
  const requests = useQuery({ queryKey: ['item-requests'], queryFn: list<ItemRequestView>('/item-requests') });
  const assets = useQuery({ queryKey: ['assets'], queryFn: list<AssetView>('/assets') });
  const staff = useQuery({ queryKey: ['employees'], queryFn: list<EmployeeView>('/employees') });
  const error = items.error ?? requests.error ?? assets.error ?? staff.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (!items.data || !requests.data || !assets.data || !staff.data) return <Loading />;
  const people = staff.data.items.filter((e) => e.status !== 'EXITED').map((e) => ({ value: e.id, label: [e.firstName, e.lastName].filter(Boolean).join(' ') }));
  return (
    <>
      <TablePanel
        title={t('stock')}
        action={<span className="flex flex-wrap gap-2"><Button variant="secondary" onClick={() => f.show({
          title: t('countTitle'), path: '/stock-counts', submit: t('countStock'),
          fields: [...items.data.items.filter((i) => i.kind === 'CONSUMABLE').map((i) => ({ name: i.id, label: t('countOf', { name: i.name, unit: i.unit }), type: 'number' as const, optional: true })), { name: 'note', label: t('countNote') }],
          body: (v) => ({ note: v.note, lines: items.data!.items.filter((i) => i.kind === 'CONSUMABLE' && v[i.id] !== undefined && v[i.id] !== '').map((i) => ({ itemId: i.id, counted: Number(v[i.id]) })) }),
        })}>{t('countStock')}</Button>
          <Button variant="secondary" onClick={() => f.show({
          title: t('addItem'), path: '/inventory-items',
          fields: [{ name: 'sku', label: t('code') }, { name: 'name', label: t('name') }, { name: 'unit', label: t('unit') }, { name: 'kind', label: t('kind'), options: (['CONSUMABLE', 'ASSET'] as const).map((k) => ({ value: k, label: t(k) })) }, { name: 'reorder', label: t('reorderLevel'), type: 'number', value: '0' }],
          body: (v) => ({ sku: v.sku, name: v.name, unit: v.unit, kind: v.kind, reorderLevel: Number(v.reorder) }),
        })}>{t('addItem')}</Button></span>}
        head={[t('code'), t('name'), t('inStock'), t('note')]}
        empty={t('noItems')}
        rows={items.data.items.map((i) => ({ key: i.id, cells: [i.sku, i.name, i.kind === 'CONSUMABLE' ? `${i.onHand} ${i.unit}` : t('tagged'), i.low ? t('runningLow') : ''] }))}
      />
      {requests.data.items.length > 0 && (
        <TablePanel
          title={t('stockRequests')}
          head={[t('item'), t('quantity'), t('purpose'), t('actions')]}
          empty=""
          rows={requests.data.items.map((r) => ({ key: r.id, cells: [r.item, `${r.quantity} ${r.unit}`, r.purpose,
            <span key="a" className="flex gap-2">
              <Button variant="secondary" onClick={() => f.act(`/item-requests/${r.id}/issue`)}>{t('handOut')}</Button>
              <Button variant="secondary" onClick={() => f.act(`/item-requests/${r.id}/reject`)}>{t('refuse')}</Button>
            </span>,
          ] }))}
        />
      )}
      <TablePanel
        title={t('equipment')}
        head={[t('tag'), t('item'), t('status'), t('with'), t('actions')]}
        empty={t('noEquipment')}
        rows={assets.data.items.map((a) => ({ key: a.id, cells: [a.assetTag, a.item, t(a.status), a.holder ?? '',
          <span key="x" className="flex flex-wrap gap-2">
            {a.status === 'IN_STORE' ? <Button key="a" variant="secondary" onClick={() => f.show({ title: t('giveTo', { tag: a.assetTag }), path: `/assets/${a.id}/assign`, fields: [{ name: 'who', label: t('name'), options: people }], body: (v) => ({ employeeId: v.who }) })}>{t('giveOut')}</Button>
            : a.status === 'ASSIGNED' ? <Button key="r" variant="secondary" onClick={() => f.act(`/assets/${a.id}/return`)}>{t('takeBack')}</Button> : null}
            {['IN_STORE', 'IN_REPAIR', 'LOST'].includes(a.status) && <Button key="d" variant="secondary" aria-label={t('disposeTag', { tag: a.assetTag })} onClick={() => f.show({ title: t('disposeTag', { tag: a.assetTag }), path: `/assets/${a.id}/dispose`, fields: [{ name: 'reason', label: t('disposeReason') }], body: (v) => ({ reason: v.reason }) })}>{t('askDispose')}</Button>}
          </span>,
        ] }))}
      />
    </>
  );
}

export default function PurchasingPage() {
  const t = useTranslations('ops');
  const can = useCan();
  const f = useForms();
  return (
    <>
      <PageTitle>{t('purchasing')}</PageTitle>
      <div className="flex flex-col gap-6">
        <Buying f={f} />
        {can('inventory.manage') && <Store f={f} />}
      </div>
      {f.ui}
    </>
  );
}
