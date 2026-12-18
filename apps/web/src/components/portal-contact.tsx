'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button, Dialog, Field, FormError, Panel } from '@/components/ui';
import { api } from '@/lib/api';

type Kind = 'EMAIL' | 'PHONE';

/** A parent changes their own email or mobile: a code goes to the new one, and has to be entered. */
export function ContactDetails() {
  const t = useTranslations('contact');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const [kind, setKind] = useState<Kind | null>(null);
  const [value, setValue] = useState('');
  const [done, setDone] = useState(false);
  const close = () => { setKind(null); setValue(''); };
  const ask = useMutation({
    mutationFn: (v: { kind: Kind; value: string }) => api('/me/contact/code', { method: 'POST', body: v }),
    onSuccess: (_d, v) => setValue(v.value),
  });
  const verify = useMutation({
    mutationFn: (v: { kind: Kind; value: string; code: string; currentPassword: string }) => api('/me/contact/verify', { method: 'POST', body: v }),
    onSuccess: async () => {
      close();
      setDone(true);
      await qc.invalidateQueries();
    },
  });
  const open = (k: Kind) => { ask.reset(); verify.reset(); setDone(false); setValue(''); setKind(k); };
  const waiting = ask.isSuccess && value !== '';
  return (
    <Panel>
      <h2 className="mb-1 text-lg font-semibold">{t('title')}</h2>
      <p className="mb-3 text-sm text-ink-soft">{t('help')}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => open('EMAIL')}>{t('changeEmail')}</Button>
        <Button variant="secondary" onClick={() => open('PHONE')}>{t('changePhone')}</Button>
      </div>
      <p role="status" className="mt-3 text-sm text-board">{done ? t('changed') : ''}</p>
      <Dialog title={kind === 'EMAIL' ? t('changeEmail') : t('changePhone')} open={kind !== null} onClose={close}>
        {kind && !waiting && (
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); ask.mutate({ kind, value: String(new FormData(e.currentTarget).get('value')).trim() }); }}>
            <Field label={kind === 'EMAIL' ? t('newEmail') : t('newPhone')} name="value" type={kind === 'EMAIL' ? 'email' : 'tel'} required {...(kind === 'PHONE' ? { placeholder: '+919876543210' } : {})} />
            <FormError error={ask.error} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={close}>{c('cancel')}</Button>
              <Button type="submit" disabled={ask.isPending}>{t('sendCode')}</Button>
            </div>
          </form>
        )}
        {kind && waiting && (
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); verify.mutate({ kind, value, code: String(f.get('code')).trim(), currentPassword: String(f.get('currentPassword')) }); }}>
            <p className="text-sm">{t('codeSent', { to: value })}</p>
            <Field label={t('code')} name="code" inputMode="numeric" autoComplete="one-time-code" required />
            <Field label={t('password')} name="currentPassword" type="password" autoComplete="current-password" required />
            <FormError error={verify.error} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={close}>{c('cancel')}</Button>
              <Button type="submit" disabled={verify.isPending}>{t('confirm')}</Button>
            </div>
          </form>
        )}
      </Dialog>
    </Panel>
  );
}
