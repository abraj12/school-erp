'use client';
import { useTranslations } from 'next-intl';
import { SetupChecklist } from '@/components/setup-checklist';
import { PageTitle } from '@/components/ui';

export default function SetupPage() {
  const t = useTranslations('setup');
  return (
    <>
      <PageTitle help={t('help')}>{t('pageTitle')}</PageTitle>
      <SetupChecklist />
    </>
  );
}
