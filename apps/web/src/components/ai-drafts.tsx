'use client';
import type { AcademicYearView, AiDraftView, Page, SectionView } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { TablePanel } from '@/components/table';
import { Button, FormError, LoadError, Loading, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { list, useSend } from '@/lib/learning';

/**
 * Written drafts from the AI provider, if the school has switched one on. Nothing a draft says goes anywhere
 * until a person approves it, and only totals (never names) are sent to the provider.
 */
export function AiDrafts() {
  const t = useTranslations('aidrafts');
  const [sectionId, setSectionId] = useState('');
  const act = useSend();
  const drafts = useQuery({ queryKey: ['ai-drafts'], queryFn: list<AiDraftView>('/ai/drafts') });
  const sections = useQuery({
    queryKey: ['ai-sections'],
    queryFn: async () => {
      const years = await api<Page<AcademicYearView>>('/academic-years');
      const lists = await Promise.all(years.items.filter((y) => y.status !== 'CLOSED').map(async (y) => (await api<Page<SectionView>>(`/sections?academicYearId=${y.id}`)).items.map((s) => ({ id: s.id, name: `${s.class.name} ${s.name} (${y.name})` }))));
      return lists.flat();
    },
  });
  if (drafts.error) return <LoadError error={drafts.error} retry={() => void drafts.refetch()} />;
  if (!drafts.data || !sections.data) return <Loading />;
  const chosen = sectionId || sections.data[0]?.id || '';
  return (
    <>
    <TablePanel
      title={t('title')}
      action={sections.data.length > 0 && (
        <span className="flex flex-wrap items-end gap-2">
          <Select label={t('class')} value={chosen} onChange={(e) => setSectionId(e.target.value)}>
            {sections.data.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
          <Button variant="secondary" disabled={act.isPending} onClick={() => act.mutate({ path: '/ai/drafts', body: { kind: 'ATTENDANCE_SUMMARY', sectionId: chosen } })}>{t('write')}</Button>
        </span>
      )}
      head={[t('draft'), t('status'), t('actions')]}
      empty={t('none')}
      rows={drafts.data.items.map((d) => ({ key: d.id, cells: [d.text, t(d.status),
        d.status === 'PENDING' && (
          <span key="a" className="flex gap-2">
            <Button variant="secondary" aria-label={t('approveNamed', { n: drafts.data!.items.indexOf(d) + 1 })} onClick={() => act.mutate({ path: `/ai/drafts/${d.id}/decision`, body: { approve: true } })}>{t('approve')}</Button>
            <Button variant="secondary" aria-label={t('rejectNamed', { n: drafts.data!.items.indexOf(d) + 1 })} onClick={() => act.mutate({ path: `/ai/drafts/${d.id}/decision`, body: { approve: false } })}>{t('reject')}</Button>
          </span>
        ),
      ] }))}
    />
    <FormError error={act.error} />
    </>
  );
}
