'use client';
import { useTranslations } from 'next-intl';
import { useForms } from '@/components/ops';
import { Button, Panel } from '@/components/ui';

/** The office gives a student their own sign-in; they choose a password from the emailed link. */
export function StudentSignIn({ studentId, name }: { studentId: string; name: string }) {
  const t = useTranslations('studentAccount');
  const f = useForms();
  return (
    <Panel>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{t('title')}</h2>
          <p className="text-sm text-ink-soft">{t('help')}</p>
        </div>
        <Button
          variant="secondary"
          onClick={() => f.show({
            title: t('give', { name }), path: `/students/${studentId}/account`, submit: t('send'),
            fields: [{ name: 'email', label: t('email') }],
            body: (v) => ({ email: v.email }),
          })}
        >
          {t('give', { name })}
        </Button>
      </div>
      {f.ui}
    </Panel>
  );
}
