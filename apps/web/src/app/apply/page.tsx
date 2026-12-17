'use client';
import type { AdmissionOptions, ApplicationReceipt } from '@erp/contracts';
import { guardianRelations } from '@erp/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button, Field, FormError, LoadError, Loading, Select } from '@/components/ui';
import { api } from '@/lib/api';

export default function ApplyPage() {
  const t = useTranslations('apply');
  const [cycleId, setCycleId] = useState('');
  const options = useQuery({ queryKey: ['admission-options'], queryFn: () => api<AdmissionOptions>('/public/admission-options') });
  const send = useMutation({
    mutationFn: (f: FormData) => {
      const text = (k: string) => String(f.get(k) ?? '').trim() || undefined;
      return api<ApplicationReceipt>('/public/applications', {
        method: 'POST',
        body: {
          admissionCycleId: text('cycle'), classId: text('classId'),
          applicant: { firstName: text('childFirst'), lastName: text('childLast'), dateOfBirth: text('dob') },
          guardian: { firstName: text('parentFirst'), lastName: text('parentLast'), phone: text('phone'), email: text('email'), relation: text('relation') },
          company: text('company'),
        },
      });
    },
  });
  const cycle = options.data?.cycles.find((c) => c.id === cycleId) ?? options.data?.cycles[0];
  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-md overflow-hidden rounded-panel border border-line bg-paper">
        <h1 className="bg-board px-8 py-5 text-lg font-semibold text-white">{t('title')}</h1>
        <div className="p-8">
          {options.error ? (
            <LoadError error={options.error} retry={() => void options.refetch()} />
          ) : !options.data ? (
            <Loading />
          ) : send.data ? (
            <div role="status" className="flex flex-col gap-4 text-sm">
              <p>{t('received', { number: send.data.applicationNo })}</p>
              <p>{t('keepLink')}</p>
              <a href={`/apply/track#${send.data.token}`} className="break-all text-board underline">{t('trackLink')}</a>
            </div>
          ) : !cycle ? (
            <p className="text-sm">{t('closed')}</p>
          ) : (
            <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); send.mutate(new FormData(e.currentTarget)); }}>
              <Select label={t('cycle')} name="cycle" value={cycle.id} onChange={(e) => setCycleId(e.target.value)}>
                {options.data.cycles.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
              <Select label={t('class_')} name="classId">{cycle.classes.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</Select>
              <Field label={t('childFirst')} name="childFirst" required />
              <Field label={t('childLast')} name="childLast" />
              <Field label={t('dob')} name="dob" type="date" required />
              <Field label={t('parentFirst')} name="parentFirst" autoComplete="given-name" required />
              <Field label={t('parentLast')} name="parentLast" autoComplete="family-name" />
              <Select label={t('relation')} name="relation">{guardianRelations.map((r) => <option key={r} value={r}>{t(r)}</option>)}</Select>
              <Field label={t('phone')} name="phone" type="tel" autoComplete="tel" placeholder="+919876543210" required />
              <Field label={t('email')} name="email" type="email" autoComplete="email" />
              <div aria-hidden="true" className="absolute -left-[9999px]">
                <label>{t('company')}<input name="company" tabIndex={-1} autoComplete="off" /></label>
              </div>
              <p className="text-sm text-ink-soft">{t('privacy')}</p>
              <FormError error={send.error} />
              <Button type="submit" disabled={send.isPending}>{t('send')}</Button>
            </form>
          )}
        </div>
      </div>
    </main>
  );
}
