'use client';
import type { EnquiryOptions } from '@erp/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Button, Field, FormError, LoadError, Loading, Select } from '@/components/ui';
import { api } from '@/lib/api';

export default function EnquirePage() {
  const t = useTranslations('enquire');
  const options = useQuery({ queryKey: ['enquiry-options'], queryFn: () => api<EnquiryOptions>('/public/enquiry-options') });
  const send = useMutation({
    mutationFn: (f: FormData) =>
      api('/public/enquiries', {
        method: 'POST',
        body: {
          childName: f.get('childName'), classId: f.get('classId'), academicYearId: f.get('academicYearId'),
          contactName: f.get('contactName'), contactPhone: f.get('contactPhone'),
          contactEmail: f.get('contactEmail') || undefined, company: f.get('company') || undefined,
        },
      }),
  });
  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-md overflow-hidden rounded-panel border border-line bg-paper">
        <div className="bg-board px-8 py-5 text-lg font-semibold text-white">{t('title')}</div>
        <div className="p-8">
          {options.error ? (
            <LoadError error={options.error} retry={() => void options.refetch()} />
          ) : !options.data ? (
            <Loading />
          ) : send.isSuccess ? (
            <p role="status">{t('thanks')}</p>
          ) : options.data.classes.length === 0 || options.data.years.length === 0 ? (
            <p className="text-sm">{t('closed')}</p>
          ) : (
            <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); send.mutate(new FormData(e.currentTarget)); }}>
              <p className="text-sm text-ink-soft">{t('help')}</p>
              <Field label={t('childName')} name="childName" required />
              <Select label={t('class_')} name="classId">{options.data.classes.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</Select>
              <Select label={t('year')} name="academicYearId">{options.data.years.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}</Select>
              <Field label={t('contactName')} name="contactName" autoComplete="name" required />
              <Field label={t('phone')} name="contactPhone" type="tel" autoComplete="tel" placeholder="+919876543210" required />
              <Field label={t('email')} name="contactEmail" type="email" autoComplete="email" />
              <div aria-hidden="true" className="absolute -left-[9999px]">
                <label>{t('company')}<input name="company" tabIndex={-1} autoComplete="off" /></label>
              </div>
              <FormError error={send.error} />
              <Button type="submit" disabled={send.isPending}>{t('send')}</Button>
            </form>
          )}
        </div>
      </div>
    </main>
  );
}
