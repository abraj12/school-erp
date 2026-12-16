'use client';
import { useTranslations } from 'next-intl';
import { SetPasswordForm } from '@/components/set-password';

export default function AcceptInvitePage() {
  const t = useTranslations('auth');
  return <SetPasswordForm endpoint="/auth/invite/accept" title={t('inviteTitle')} />;
}
