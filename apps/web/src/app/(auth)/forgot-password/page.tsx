'use client';
import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { Button, Field, FormError } from '@/components/ui';
import { api } from '@/lib/api';

export default function ForgotPasswordPage() {
  const t = useTranslations('auth');
  const send = useMutation({
    mutationFn: (identifier: string) => api('/auth/password/forgot', { method: 'POST', body: { identifier } }),
  });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        send.mutate(String(new FormData(e.currentTarget).get('identifier')));
      }}
    >
      <h1 className="text-[22px] font-semibold">{t('forgotTitle')}</h1>
      {send.isSuccess ? (
        <p role="status">{t('linkSent')}</p>
      ) : (
        <>
          <p className="text-sm text-ink-soft">{t('forgotHelp')}</p>
          <Field label={t('identifier')} name="identifier" autoComplete="username" required />
          <FormError error={send.error} />
          <Button type="submit" disabled={send.isPending}>{t('sendLink')}</Button>
        </>
      )}
      <Link href="/login" className="text-sm text-board underline">{t('backToSignIn')}</Link>
    </form>
  );
}
