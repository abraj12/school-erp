'use client';
import type { Page, StudentListItem } from '@erp/contracts';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Panel } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/me';

export default function StudentsPage() {
  const t = useTranslations('students');
  const c = useTranslations('common');
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const students = useInfiniteQuery({
    queryKey: ['students', q],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      // Searches can contain a guardian's phone number, so they are sent in the body and never in a URL.
      return api<Page<StudentListItem>>('/students/search', { method: 'POST', body: { ...(q ? { q } : {}), ...(pageParam ? { cursor: pageParam } : {}) } });
    },
    getNextPageParam: (last) => last.nextCursor,
  });
  const create = useMutation({
    mutationFn: (f: FormData) =>
      api<StudentListItem>('/students', {
        method: 'POST',
        body: {
          firstName: f.get('firstName'),
          lastName: f.get('lastName') || undefined,
          dateOfBirth: f.get('dateOfBirth') || undefined,
          admittedOn: f.get('admittedOn'),
        },
      }),
    onSuccess: async (s) => {
      await qc.invalidateQueries({ queryKey: ['students'] });
      router.push(`/app/students/${s.id}`);
    },
  });

  const rows = students.data?.pages.flatMap((p) => p.items) ?? [];
  const canCreate = me.data?.permissions.includes('students.create') ?? false;
  return (
    <>
      <PageTitle action={
        <span className="flex flex-wrap items-center gap-4">
          <a href="/api/v1/students/export.csv" download className="text-sm text-board underline">{t('exportList')}</a>
          {canCreate && <Button onClick={() => setAdding(true)}>{t('register')}</Button>}
        </span>
      }>{t('title')}</PageTitle>
      <form
        role="search"
        className="mb-4 flex max-w-md items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setQ(String(new FormData(e.currentTarget).get('q')).trim());
        }}
      >
        <div className="flex-1">
          <Field label={t('search')} name="q" type="search" />
        </div>
        <Button type="submit" variant="secondary">{t('searchButton')}</Button>
      </form>
      {students.error ? (
        <LoadError error={students.error} retry={() => void students.refetch()} />
      ) : !students.data ? (
        <Loading />
      ) : (
        <Panel className="overflow-x-auto !p-0">
          {rows.length === 0 ? (
            <p className="p-6 text-sm text-ink-soft">{t(q ? 'none' : 'empty')}</p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line">
                <tr>
                  {(['name', 'admissionNo', 'status'] as const).map((k) => (
                    <th key={k} scope="col" className="px-4 py-3 font-semibold">{t(k)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-3">
                      <Link href={`/app/students/${s.id}`} className="text-board underline">
                        {[s.firstName, s.lastName].filter(Boolean).join(' ')}
                      </Link>
                    </td>
                    <td className="px-4 py-3">{s.admissionNo}</td>
                    <td className="px-4 py-3">{t(s.status)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      )}
      {students.hasNextPage && (
        <Button variant="secondary" className="mt-4" onClick={() => void students.fetchNextPage()}>{c('loadMore')}</Button>
      )}

      <Dialog title={t('register')} open={adding} onClose={() => setAdding(false)}>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate(new FormData(e.currentTarget));
          }}
        >
          <Field label={t('firstName')} name="firstName" required />
          <Field label={t('lastName')} name="lastName" />
          <Field label={t('dob')} name="dateOfBirth" type="date" />
          <Field label={t('admittedOn')} name="admittedOn" type="date" required />
          <FormError error={create.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setAdding(false)}>{c('cancel')}</Button>
            <Button type="submit" disabled={create.isPending}>{c('save')}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
