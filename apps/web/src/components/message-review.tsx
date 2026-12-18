'use client';
import type { ConversationView, ReviewerThread } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime, list } from '@/lib/learning';

/**
 * The Principal's view of parent and teacher conversations. The list shows who is talking and how much; reading what was said
 * needs a reason, and the reading is written to the audit log with that reason.
 */
export function MessageReview() {
  const t = useTranslations('review');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const [thread, setThread] = useState<ReviewerThread | null>(null);
  const [opened, setOpened] = useState<ConversationView | null>(null);
  const threads = useQuery({ queryKey: ['reviewer-threads'], queryFn: list<ReviewerThread>('/conversations') });
  const read = useMutation({
    mutationFn: (f: FormData) => api<ConversationView>(`/conversations/${thread!.id}/review`, { method: 'POST', body: { reason: String(f.get('reason')).trim() } }),
    onSuccess: setOpened,
  });
  const hide = useMutation({
    mutationFn: (v: { id: string; reason: string }) => api(`/messages/${v.id}/hide`, { method: 'POST', body: { reason: v.reason } }),
    onSuccess: async (_x, v) => {
      setOpened((o) => (o ? { ...o, messages: o.messages.filter((m) => m.id !== v.id) } : o));
      await qc.invalidateQueries({ queryKey: ['reviewer-threads'] });
    },
  });
  const close = () => { setThread(null); setOpened(null); read.reset(); hide.reset(); };
  if (threads.error) return <LoadError error={threads.error} retry={() => void threads.refetch()} />;
  if (!threads.data) return <Loading />;
  return (
    <>
      <TablePanel
        title={t('title')}
        head={[t('child'), t('parent'), t('teacher'), t('messages'), t('last'), t('actions')]}
        empty={t('none')}
        rows={threads.data.items.map((x) => ({ key: x.id, cells: [x.student, x.parent, x.teacher, x.messages, x.lastAt ? dateTime.format(new Date(x.lastAt)) : '',
          <Button key="r" variant="secondary" aria-label={t('readNamed', { child: x.student, teacher: x.teacher })} onClick={() => setThread(x)}>{t('read')}</Button>,
        ] }))}
      />
      <Dialog title={thread ? t('conversationAbout', { child: thread.student }) : ''} open={thread !== null} onClose={close}>
        {thread && !opened && (
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); read.mutate(new FormData(e.currentTarget)); }}>
            <p className="text-sm">{t('reasonHelp')}</p>
            <Field label={t('reason')} name="reason" required minLength={3} maxLength={500} />
            <FormError error={read.error} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={close}>{c('cancel')}</Button>
              <Button type="submit" disabled={read.isPending}>{t('open')}</Button>
            </div>
          </form>
        )}
        {opened && (
          <div className="flex flex-col gap-3 text-sm">
            {opened.messages.length === 0 ? <p className="text-ink-soft">{t('noMessages')}</p> : (
              <ul className="divide-y divide-line">
                {opened.messages.map((m) => (
                  <li key={m.id} className="flex flex-col gap-1 py-2">
                    <span className="text-ink-soft">{m.fromStaff ? thread?.teacher : thread?.parent}, {dateTime.format(new Date(m.at))}</span>
                    <span className="whitespace-pre-wrap">{m.body}</span>
                    <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); const reason = String(new FormData(e.currentTarget).get('why')).trim(); hide.mutate({ id: m.id, reason }); }}>
                      <Field label={t('whyHide')} name="why" required minLength={3} maxLength={500} />
                      <Button type="submit" variant="secondary" disabled={hide.isPending}>{t('hide')}</Button>
                    </form>
                  </li>
                ))}
              </ul>
            )}
            <FormError error={hide.error} />
            <div className="flex justify-end"><Button variant="secondary" onClick={close}>{c('close')}</Button></div>
          </div>
        )}
      </Dialog>
    </>
  );
}
