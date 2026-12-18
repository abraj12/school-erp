'use client';
import { useTranslations } from 'next-intl';
import { Conversations } from '@/components/conversations';
import { MessageReview } from '@/components/message-review';
import { PtmTeacher } from '@/components/ptm';
import { PageTitle } from '@/components/ui';
import { useCan } from '@/lib/learning';

export default function MessagesPage() {
  const t = useTranslations('engage');
  const can = useCan();
  return (
    <>
      <PageTitle help={t('messagesHelp')}>{t('messages')}</PageTitle>
      <Conversations />
      <PtmTeacher />
      {can('conversations.review') && <MessageReview />}
    </>
  );
}
