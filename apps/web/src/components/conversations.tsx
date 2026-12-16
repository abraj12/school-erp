'use client';
import type { ConversationListItem, ConversationView } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button, FormError, LoadError, Loading, Panel } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime, list, useSend } from '@/lib/learning';

function Thread({ id }: { id: string }) {
  const t = useTranslations('engage');
  const [body, setBody] = useState('');
  const send = useSend(() => setBody(''));
  const q = useQuery({ queryKey: ['conversation', id], refetchInterval: 30_000, queryFn: () => api<ConversationView>(`/me/conversations/${id}`) });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <div className="mt-3">
      <ul className="flex flex-col gap-3">
        {q.data.messages.map((m) => (
          <li key={m.id} className="text-sm">
            <span className="text-ink-soft">{t(m.fromStaff ? 'fromTeacher' : 'fromParent')}, {dateTime.format(new Date(m.at))}</span>
            <p className="whitespace-pre-line">{m.body}</p>
          </li>
        ))}
      </ul>
      <form className="mt-3 flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (body.trim()) send.mutate({ path: `/me/conversations/${id}/messages`, body: { body } }); }}>
        <label className="flex flex-col gap-1">
          <span className="text-sm font-semibold">{t('yourMessage')}</span>
          <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={3} className="rounded-control border border-[#8495a6] bg-paper px-3 py-2 text-base" />
        </label>
        <FormError error={send.error} />
        <div><Button type="submit" disabled={send.isPending || !body.trim()}>{t('sendMessage')}</Button></div>
      </form>
    </div>
  );
}

/** The caller's conversations: a parent's threads with teachers, or a teacher's threads with parents. */
export function Conversations({ action }: { action?: React.ReactNode }) {
  const t = useTranslations('engage');
  const [open, setOpen] = useState('');
  const q = useQuery({ queryKey: ['conversations'], refetchInterval: 30_000, queryFn: list<ConversationListItem>('/me/conversations') });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <Panel>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{t('messages')}</h2>
        {action}
      </div>
      {q.data.items.length === 0 ? <p className="mt-3 text-sm text-ink-soft">{t('noMessages')}</p> : (
        <ul className="mt-2 divide-y divide-line">
          {q.data.items.map((c) => (
            <li key={c.id} className="py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm"><span className="font-semibold">{c.with}</span><span className="block text-ink-soft">{t('about', { name: c.student })}</span></span>
                <Button variant="secondary" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? '' : c.id)}>{open === c.id ? t('hide') : t('open')}</Button>
              </div>
              {open === c.id && <Thread id={c.id} />}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
