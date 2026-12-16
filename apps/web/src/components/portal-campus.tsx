'use client';
import type { ComplaintListItem, ComplaintView, LoanView } from '@erp/contracts';
import { complaintCategories } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useForms } from '@/components/ops';
import { Button, LoadError, Loading, Panel } from '@/components/ui';
import { api } from '@/lib/api';
import { list } from '@/lib/learning';

export function LibraryBooks({ studentId }: { studentId: string }) {
  const t = useTranslations('ops');
  const q = useQuery({ queryKey: ['child-loans', studentId], queryFn: list<LoanView>(`/me/children/${studentId}/loans`) });
  if (!q.data || q.data.items.length === 0) return null;
  return (
    <Panel>
      <h2 className="mb-3 text-lg font-semibold">{t('libraryBooks')}</h2>
      <ul className="divide-y divide-line">
        {q.data.items.map((l) => (
          <li key={l.id} className="py-2 text-sm">
            <span className="font-semibold">{l.title}</span>
            <span className="block text-ink-soft">{t(l.overdue ? 'wasDue' : 'dueBack', { date: l.dueOn })}</span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function Thread({ id }: { id: string }) {
  const t = useTranslations('ops');
  const q = useQuery({ queryKey: ['my-complaint', id], queryFn: () => api<ComplaintView>(`/me/complaints/${id}`) });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  if (q.data.messages.length === 0) return <p className="mt-2 text-ink-soft">{t('noReplyYet')}</p>;
  return (
    <ul className="mt-2 flex flex-col gap-2">
      {q.data.messages.map((m) => (
        <li key={m.id}>
          <span className="text-ink-soft">{m.fromStaff ? t('schoolReply') : t('yourReply')}</span>
          <p className="whitespace-pre-line">{m.body}</p>
        </li>
      ))}
    </ul>
  );
}

export function ParentComplaints() {
  const t = useTranslations('ops');
  const f = useForms();
  const [open, setOpen] = useState('');
  const q = useQuery({ queryKey: ['my-complaints'], queryFn: list<ComplaintListItem>('/me/complaints') });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <Panel>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{t('tellTheSchool')}</h2>
        <Button variant="secondary" onClick={() => f.show({
          title: t('raiseComplaint'), path: '/me/complaints', submit: t('send'),
          fields: [{ name: 'category', label: t('about'), options: complaintCategories.map((k) => ({ value: k, label: t(k) })) }, { name: 'subject', label: t('subject') }, { name: 'description', label: t('whatHappened'), type: 'textarea' }, { name: 'confidential', label: t('confidentialBox'), type: 'checkbox' }],
          body: (v) => ({ category: v.category, subject: v.subject, description: v.description, confidential: v.confidential === 'on' }),
        })}>{t('raiseComplaint')}</Button>
      </div>
      {q.data.items.length === 0 ? <p className="mt-3 text-sm text-ink-soft">{t('noComplaintsYours')}</p> : (
        <ul className="mt-2 divide-y divide-line">
          {q.data.items.map((c) => (
            <li key={c.id} className="py-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span><span className="font-semibold">{c.subject}</span><span className="block text-ink-soft">{c.ticketNo}, {t(c.status)}</span></span>
                <Button variant="secondary" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? '' : c.id)}>{t('replies')}</Button>
              </div>
              {open === c.id && <Thread id={c.id} />}
            </li>
          ))}
        </ul>
      )}
      {f.ui}
    </Panel>
  );
}
