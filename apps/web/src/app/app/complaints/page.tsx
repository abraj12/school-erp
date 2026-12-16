'use client';
import type { ComplaintListItem, ComplaintView } from '@erp/contracts';
import { useState } from 'react';
import { api } from '@/lib/api';
import { Panel } from '@/components/ui';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { TablePanel } from '@/components/table';
import { Button, LoadError, Loading, PageTitle } from '@/components/ui';
import { list, dateTime } from '@/lib/learning';
import { useForms } from '@/components/ops';

function Ticket({ id, f }: { id: string; f: ReturnType<typeof useForms> }) {
  const t = useTranslations('ops');
  const q = useQuery({ queryKey: ['complaint', id], queryFn: () => api<ComplaintView>(`/complaints/${id}`) });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  const c = q.data;
  const next = { OPEN: 'RESOLVED', IN_PROGRESS: 'RESOLVED', RESOLVED: 'CLOSED', CLOSED: null } as const;
  return (
    <Panel>
      <h2 className="text-lg font-semibold">{c.ticketNo}: {c.subject}</h2>
      <p className="mt-2 max-w-[70ch] whitespace-pre-line text-sm">{c.description}</p>
      <ul className="mt-4 divide-y divide-line">
        {c.messages.map((m) => (
          <li key={m.id} className="py-3 text-sm">
            <span className="text-ink-soft">{m.internal ? t('internalNote') : m.fromStaff ? t('schoolReply') : t('theirReply')}, {dateTime.format(new Date(m.at))}</span>
            <p className="mt-1 whitespace-pre-line">{m.body}</p>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button onClick={() => f.show({ title: t('answer'), path: `/complaints/${id}/messages`, fields: [{ name: 'body', label: t('message'), type: 'textarea' }, { name: 'internal', label: t('internalBox'), type: 'checkbox' }], body: (v) => ({ body: v.body, internal: v.internal === 'on' }) })}>{t('answer')}</Button>
        {next[c.status] && <Button variant="secondary" onClick={() => f.act(`/complaints/${id}/status`, { to: next[c.status] })}>{t(`mark${next[c.status]!}`)}</Button>}
      </div>
    </Panel>
  );
}

export default function ComplaintsPage() {
  const t = useTranslations('ops');
  const f = useForms();
  const [open, setOpen] = useState('');
  const q = useQuery({ queryKey: ['complaints'], queryFn: list<ComplaintListItem>('/complaints') });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <>
      <PageTitle>{t('complaints')}</PageTitle>
      <div className="flex flex-col gap-6">
        <TablePanel
          title={t('tickets')}
          head={[t('number'), t('subject'), t('about'), t('status'), t('actions')]}
          empty={t('noComplaints')}
          rows={q.data.items.map((c) => ({ key: c.id, cells: [c.ticketNo, c.confidential ? t('confidentialSubject', { subject: c.subject }) : c.subject, t(c.category), c.overdue ? t('statusOverdue', { status: t(c.status) }) : t(c.status),
            <Button key="o" variant="secondary" onClick={() => setOpen(c.id)}>{t('open')}</Button>,
          ] }))}
        />
        {open && <Ticket key={open} id={open} f={f} />}
      </div>
      {f.ui}
    </>
  );
}
