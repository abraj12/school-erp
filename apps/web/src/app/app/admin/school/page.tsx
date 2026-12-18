'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { schoolProfileSchema, type SchoolProfileInput } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { Button, Field, FormError, LoadError, Loading, PageTitle, Panel } from '@/components/ui';
import { SchoolLogoPanel } from '@/components/school-logo';
import { api } from '@/lib/api';
import { useCan } from '@/lib/learning';

type Stored = SchoolProfileInput & { updatedAt: string };

const fieldsSchema = schoolProfileSchema.pick({
  name: true,
  legalName: true,
  board: true,
  address: true,
  phone: true,
  email: true,
});

function ProfileForm({ profile }: { profile: Stored | null }) {
  const t = useTranslations('school');
  const qc = useQueryClient();
  const form = useForm({
    resolver: zodResolver(fieldsSchema),
    defaultValues: profile ?? {
      name: '',
      legalName: '',
      board: '',
      phone: '',
      email: '',
      address: { line1: '', city: '', state: '', postalCode: '' },
    },
  });
  const save = useMutation({
    mutationFn: (body: Omit<SchoolProfileInput, 'updatedAt'>) =>
      api<{ profile: Stored }>('/school-profile', {
        method: 'PUT',
        body: { ...body, ...(profile ? { updatedAt: profile.updatedAt } : {}) },
      }),
    onSuccess: (data) => qc.setQueryData(['school-profile'], data),
  });
  const err = (e: object | undefined) => (e ? t('required') : undefined);
  const e = form.formState.errors;
  return (
    <form className="grid max-w-2xl gap-4 sm:grid-cols-2" noValidate onSubmit={form.handleSubmit((v) => save.mutate(v))}>
      <div className="sm:col-span-2"><Field label={t('name')} error={err(e.name)} {...form.register('name')} /></div>
      <div className="sm:col-span-2"><Field label={t('legalName')} error={err(e.legalName)} {...form.register('legalName')} /></div>
      <Field label={t('board')} error={err(e.board)} {...form.register('board')} />
      <div className="hidden sm:block" />
      <div className="sm:col-span-2"><Field label={t('line1')} error={err(e.address?.line1)} {...form.register('address.line1')} /></div>
      <Field label={t('city')} error={err(e.address?.city)} {...form.register('address.city')} />
      <Field label={t('state')} error={err(e.address?.state)} {...form.register('address.state')} />
      <Field label={t('postalCode')} error={err(e.address?.postalCode)} {...form.register('address.postalCode')} />
      <div className="hidden sm:block" />
      <Field label={t('phone')} error={err(e.phone)} {...form.register('phone')} />
      <Field label={t('email')} type="email" error={err(e.email)} {...form.register('email')} />
      <div className="flex items-center gap-4 sm:col-span-2">
        <Button type="submit" disabled={save.isPending}>{t('save')}</Button>
        <p role="status" className="text-sm text-board">{save.isSuccess ? t('saved') : ''}</p>
      </div>
      <div className="sm:col-span-2"><FormError error={save.error} /></div>
    </form>
  );
}

export default function SchoolProfilePage() {
  const t = useTranslations('school');
  const q = useQuery({
    queryKey: ['school-profile'],
    queryFn: () => api<{ profile: Stored | null }>('/school-profile'),
  });
  const can = useCan();
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <>
      <PageTitle help={t('help')}>{t('title')}</PageTitle>
      <Panel>
        <ProfileForm profile={q.data.profile} />
      </Panel>
      <div className="mt-6"><SchoolLogoPanel canManage={can('school.manage')} hasProfile={q.data.profile !== null} /></div>
    </>
  );
}
