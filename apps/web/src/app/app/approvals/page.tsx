'use client';
import type { ApprovalItem, Page } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Panel, Select } from '@/components/ui';
import { useMe } from '@/lib/me';
import { todayInIndia } from '@/lib/money';
import { api } from '@/lib/api';
import { rupees } from '@/lib/money';

export default function ApprovalsPage() {
  const t = useTranslations('approvals');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const [refusing, setRefusing] = useState<ApprovalItem | null>(null);
  const [delegating, setDelegating] = useState(false);
  const me = useMe();
  const people = useQuery({ queryKey: ['users-for-delegation'], enabled: delegating, queryFn: () => api<Page<{ id: string; loginIdentifier: string; status: string }>>('/users?limit=100') });
  const delegate = useMutation({
    mutationFn: (f: FormData) => api('/approval-delegations', { method: 'POST', body: { toUserId: f.get('toUserId'), validFrom: f.get('validFrom'), validUntil: f.get('validUntil') } }),
    onSuccess: () => setDelegating(false),
  });
  const q = useQuery({ queryKey: ['approvals'], staleTime: 0, queryFn: () => api<Page<ApprovalItem>>('/me/approvals') });
  const decide = useMutation({
    mutationFn: (v: { id: string; decision: 'APPROVE' | 'REJECT'; comment?: string }) =>
      api(`/approval-requests/${v.id}/decisions`, { method: 'POST', body: { decision: v.decision, ...(v.comment ? { comment: v.comment } : {}) } }),
    onSuccess: async () => {
      setRefusing(null);
      await qc.invalidateQueries();
    },
  });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <>
      <PageTitle action={me.data?.permissions.includes('users.read') && <Button variant="secondary" onClick={() => { delegate.reset(); setDelegating(true); }}>{t('delegate')}</Button>}>{t('title')}</PageTitle>
      <p role="status" className="mb-3 text-sm text-board">{delegate.isSuccess ? t('delegated') : ''}</p>
      {!refusing && <div className="mb-4"><FormError error={decide.error} /></div>}
      <Panel>
        {q.data.items.length === 0 ? (
          <p className="text-sm text-ink-soft">{t('none')}</p>
        ) : (
          <ul className="divide-y divide-line">
            {q.data.items.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                <div className="min-w-0">
                  <div className="font-semibold">{r.summary}</div>
                  <div className="mt-1 text-ink-soft">{t('by', { name: r.requestedBy })}{r.amount !== null ? `, ${rupees(r.amount)}` : ''}</div>
                </div>
                <div className="flex gap-2">
                  <Button disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, decision: 'APPROVE' })}>{t('approve')}</Button>
                  <Button variant="secondary" onClick={() => { decide.reset(); setRefusing(r); }}>{t('refuse')}</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <Dialog title={t('delegateTitle')} open={delegating} onClose={() => setDelegating(false)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); delegate.mutate(new FormData(e.currentTarget)); }}>
          <Select label={t('delegateTo')} name="toUserId">
            {people.data?.items.filter((u) => u.status === 'ACTIVE' && u.id !== me.data?.id).map((u) => <option key={u.id} value={u.id}>{u.loginIdentifier}</option>)}
          </Select>
          <Field label={t('first')} name="validFrom" type="date" defaultValue={todayInIndia()} required />
          <Field label={t('last')} name="validUntil" type="date" defaultValue={todayInIndia()} required />
          <FormError error={delegate.error ?? people.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDelegating(false)}>{c('cancel')}</Button>
            <Button type="submit" disabled={delegate.isPending || !people.data}>{c('save')}</Button>
          </div>
        </form>
      </Dialog>
      <Dialog title={t('refuseTitle')} open={refusing !== null} onClose={() => setRefusing(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (refusing) decide.mutate({ id: refusing.id, decision: 'REJECT', comment: String(new FormData(e.currentTarget).get('comment')) }); }}>
          {refusing && <p className="text-sm">{refusing.summary}</p>}
          <Field label={t('comment')} name="comment" required />
          <FormError error={decide.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setRefusing(null)}>{c('cancel')}</Button>
            <Button type="submit" variant="danger" disabled={decide.isPending}>{t('refuse')}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
