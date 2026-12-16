'use client';
import type { AcademicYearView, IdCardView, Page, SectionView } from '@erp/contracts';
import { api } from '@/lib/api';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { TablePanel } from '@/components/table';
import { Button, LoadError, Loading, PageTitle } from '@/components/ui';
import { list } from '@/lib/learning';
import { useForms, opts } from '@/components/ops';

export default function IdCardsPage() {
  const t = useTranslations('ops');
  const f = useForms();
  const cards = useQuery({ queryKey: ['id-cards'], queryFn: list<IdCardView>('/id-cards') });
  const sections = useQuery({
    queryKey: ['id-card-sections'],
    queryFn: async () => {
      const years = await api<Page<AcademicYearView>>('/academic-years');
      const lists = await Promise.all(years.items.filter((y) => y.status !== 'CLOSED').map(async (y) => (await api<Page<SectionView>>(`/sections?academicYearId=${y.id}`)).items.map((s) => ({ id: s.id, name: `${s.class.name} ${s.name} (${y.name})` }))));
      return lists.flat();
    },
  });
  const error = cards.error ?? sections.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (!cards.data || !sections.data) return <Loading />;
  const has = (kind: 'STUDENT' | 'STAFF') => cards.data.items.some((c) => c.kind === kind && c.status === 'ACTIVE');
  return (
    <>
      <PageTitle>{t('idCards')}</PageTitle>
      <TablePanel
        title={t('cards')}
        action={
          <span className="flex flex-wrap items-center gap-2">
            {sections.data.length > 0 && <Button onClick={() => f.show({
              title: t('issueStudentCards'), path: '/id-cards/issue',
              fields: [{ name: 'section', label: t('classSection'), options: opts(sections.data!) }, { name: 'until', label: t('validUntil'), type: 'date' }],
              body: (v) => ({ kind: 'STUDENT', sectionId: v.section, validUntil: v.until }),
            })}>{t('issueStudentCards')}</Button>}
            <Button variant="secondary" onClick={() => f.show({ title: t('issueStaffCards'), path: '/id-cards/issue', fields: [{ name: 'until', label: t('validUntil'), type: 'date' }], body: (v) => ({ kind: 'STAFF', validUntil: v.until }) })}>{t('issueStaffCards')}</Button>
            {has('STUDENT') && <a className="text-sm underline" href="/api/v1/id-cards/print.pdf?kind=STUDENT" download>{t('printStudentCards')}</a>}
            {has('STAFF') && <a className="text-sm underline" href="/api/v1/id-cards/print.pdf?kind=STAFF" download>{t('printStaffCards')}</a>}
          </span>
        }
        head={[t('number'), t('name'), t('validUntil'), t('status'), t('actions')]}
        empty={t('noCards')}
        rows={cards.data.items.map((c) => ({ key: c.id, cells: [c.cardNo, c.name, c.validUntil, t(`card${c.status}`),
          c.status === 'ACTIVE' && <Button key="l" variant="secondary" onClick={() => f.act(`/id-cards/${c.id}/status`, { to: 'LOST' })}>{t('reportLost')}</Button>,
        ] }))}
      />
      {f.ui}
    </>
  );
}
