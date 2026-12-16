'use client';
import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { Button, Field, FormError } from './ui';

/** Shared by invitation acceptance and password reset: both redeem a single-use token from the URL fragment. */
export function SetPasswordForm({ endpoint, title }: { endpoint: string; title: string }) {
  const t = useTranslations('auth');
  const router = useRouter();
  const save = useMutation({
    mutationFn: (newPassword: string) => {
      const token = new URLSearchParams(window.location.hash.slice(1)).get('token');
      if (!token) throw new Error(t('linkMissing'));
      return api(endpoint, { method: 'POST', body: { token, newPassword } });
    },
    onSuccess: () => router.replace('/login'),
  });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(String(new FormData(e.currentTarget).get('password')));
      }}
    >
      <h1 className="text-[22px] font-semibold">{title}</h1>
      <Field label={t('newPassword')} name="password" type="password" autoComplete="new-password" required />
      <FormError error={save.error} />
      <Button type="submit" disabled={save.isPending}>{t('setPassword')}</Button>
    </form>
  );
}
