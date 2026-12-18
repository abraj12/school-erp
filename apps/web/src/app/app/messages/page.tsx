'use client';
import { useTranslations } from 'next-intl';
import { Conversations } from '@/components/conversations';
import { PtmTeacher } from '@/components/ptm';
import { PageTitle } from '@/components/ui';

export default function MessagesPage() {
  const t = useTranslations('engage');
  return (
    <>
      <PageTitle help={t('messagesHelp')}>{t('messages')}</PageTitle>
      <Conversations />
      <PtmTeacher />
    </>
  );
}
