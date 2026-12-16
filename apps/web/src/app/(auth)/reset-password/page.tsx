'use client';
import { useTranslations } from 'next-intl';
import { SetPasswordForm } from '@/components/set-password';

export default function ResetPasswordPage() {
  const t = useTranslations('auth');
  return <SetPasswordForm endpoint="/auth/password/reset" title={t('resetTitle')} />;
}
