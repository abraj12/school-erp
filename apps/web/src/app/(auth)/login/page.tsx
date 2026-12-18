'use client';
import type { Me, SignInResult } from '@erp/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Button, Field, FormError } from '@/components/ui';
import { api } from '@/lib/api';

export default function LoginPage() {
  const t = useTranslations('auth');
  const router = useRouter();
  const qc = useQueryClient();
  const [challenge, setChallenge] = useState<string | null>(null);
  // Text-message sign-in: ask for the number, then for the code that was sent to it.
  const [sms, setSms] = useState<'off' | 'phone' | 'code'>('off');
  const [phone, setPhone] = useState('');

  const submit = useMutation({
    mutationFn: async (form: FormData) => {
      if (sms === 'phone') {
        const number = String(form.get('phone')).trim();
        await api('/auth/otp/request', { method: 'POST', body: { phone: number } });
        setPhone(number);
        return null;
      }
      if (sms === 'code') return api<SignInResult>('/auth/otp/verify', { method: 'POST', body: { phone, code: String(form.get('code')).trim(), client: 'web' } });
      return challenge
        ? api<SignInResult>('/auth/mfa/verify', {
            method: 'POST',
            body: { challengeToken: challenge, client: 'web', code: String(form.get('code')).trim() },
          })
        : api<SignInResult>('/auth/login', {
            method: 'POST',
            body: { identifier: form.get('identifier'), password: form.get('password'), client: 'web' },
          });
    },
    onSuccess: async (result) => {
      if (result === null) return setSms('code');
      if (result.status === 'MFA_REQUIRED') return setChallenge(result.challengeToken);
      qc.clear();
      const me = await api<Me>('/me');
      const parentOnly = me.roles.length > 0 && me.roles.every((r) => r === 'PARENT' || r === 'STUDENT');
      router.replace(me.mfaSetupRequired ? '/setup-mfa' : parentOnly ? '/portal' : '/app');
    },
  });
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    submit.mutate(new FormData(e.currentTarget));
  };

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" key={challenge ? 'code' : `password-${sms}`}>
      {sms === 'phone' ? (
        <>
          <h1 className="text-[22px] font-semibold">{t('signIn')}</h1>
          <Field label={t('phone')} name="phone" type="tel" autoComplete="tel" placeholder="+919876543210" required />
          <FormError error={submit.error} />
          <Button type="submit" disabled={submit.isPending}>{t('sendCode')}</Button>
          <button type="button" className="min-h-10 self-start text-sm text-board underline" onClick={() => { submit.reset(); setSms('off'); }}>{t('usePassword')}</button>
        </>
      ) : sms === 'code' ? (
        <>
          <h1 className="text-[22px] font-semibold">{t('signIn')}</h1>
          <p role="status" className="text-sm text-ink-soft">{t('codeSent')}</p>
          <Field label={t('smsCode')} name="code" inputMode="numeric" autoComplete="one-time-code" required autoFocus />
          <FormError error={submit.error} />
          <Button type="submit" disabled={submit.isPending}>{t('verify')}</Button>
          <button type="button" className="min-h-10 self-start text-sm text-board underline" onClick={() => { submit.reset(); setSms('off'); }}>{t('usePassword')}</button>
        </>
      ) : challenge ? (
        <>
          <h1 className="text-[22px] font-semibold">{t('mfaTitle')}</h1>
          <p className="text-sm text-ink-soft">{t('mfaHelp')}</p>
          <Field label={t('code')} name="code" inputMode="numeric" autoComplete="one-time-code" required autoFocus />
          <FormError error={submit.error} />
          <Button type="submit" disabled={submit.isPending}>{t('verify')}</Button>
        </>
      ) : (
        <>
          <h1 className="text-[22px] font-semibold">{t('signIn')}</h1>
          <Field label={t('identifier')} name="identifier" autoComplete="username" required />
          <Field label={t('password')} name="password" type="password" autoComplete="current-password" required />
          <FormError error={submit.error} />
          <Button type="submit" disabled={submit.isPending}>{t('signIn')}</Button>
          <Link href="/forgot-password" className="text-sm text-board underline">{t('forgot')}</Link>
          <button type="button" className="min-h-10 self-start text-sm text-board underline" onClick={() => { submit.reset(); setSms('phone'); }}>{t('useCode')}</button>
        </>
      )}
    </form>
  );
}
