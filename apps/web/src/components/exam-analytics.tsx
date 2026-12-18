'use client';
import type { AcademicYearView, ClassComparisonRow, ClassTrendPoint, ExamView, Page, SectionView } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { TablePanel } from '@/components/table';
import { LoadError, Loading, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { list } from '@/lib/learning';

/** How classes compare in one exam, and how one class has done from exam to exam. Marks count once an exam has left marks entry. */
export function ExamAnalytics() {
  const t = useTranslations('examstats');
  const [examId, setExamId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const base = useQuery({
    queryKey: ['analytics-base'],
    queryFn: async () => {
      const years = (await api<Page<AcademicYearView>>('/academic-years')).items.filter((y) => y.status !== 'CLOSED');
      const exams = (await Promise.all(years.map(async (y) => (await api<Page<ExamView>>(`/exams?academicYearId=${y.id}`)).items))).flat().filter((e) => ['MODERATION', 'APPROVED', 'PUBLISHED'].includes(e.status));
      const sections = (await Promise.all(years.map(async (y) => (await api<Page<SectionView>>(`/sections?academicYearId=${y.id}`)).items.map((s) => ({ id: s.id, name: `${s.class.name} ${s.name} (${y.name})` }))))).flat();
      return { exams, sections };
    },
  });
  const exam = examId || base.data?.exams[0]?.id || '';
  const section = sectionId || base.data?.sections[0]?.id || '';
  const comparison = useQuery({ queryKey: ['class-comparison', exam], enabled: exam !== '', queryFn: list<ClassComparisonRow>(`/insights/class-comparison?examId=${exam}`) });
  const trend = useQuery({ queryKey: ['class-trend', section], enabled: section !== '', queryFn: list<ClassTrendPoint>(`/insights/class-trend?sectionId=${section}`) });
  if (base.error) return <LoadError error={base.error} retry={() => void base.refetch()} />;
  if (!base.data) return <Loading />;
  return (
    <>
      <TablePanel
        title={t('compare')}
        action={base.data.exams.length > 0 && (
          <Select label={t('exam')} value={exam} onChange={(e) => setExamId(e.target.value)}>
            {base.data.exams.map((e) => <option key={e.id} value={e.id}>{e.name} ({e.term})</option>)}
          </Select>
        )}
        head={[t('class'), t('subject'), t('students'), t('average'), t('passed')]}
        empty={base.data.exams.length === 0 ? t('noExams') : t('noMarks')}
        rows={(comparison.data?.items ?? []).map((r) => ({ key: `${r.class}${r.section}${r.subject}`, cells: [`${r.class} ${r.section}`, r.subject, r.students, `${r.average}%`, `${r.passed} of ${r.students}`] }))}
      />
      <Panel>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-lg font-semibold">{t('trend')}</h2>
          {base.data.sections.length > 0 && (
            <Select label={t('classLabel')} value={section} onChange={(e) => setSectionId(e.target.value)}>
              {base.data.sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          )}
        </div>
        {!trend.data || trend.data.items.length === 0 ? <p className="mt-3 text-sm text-ink-soft">{t('noTrend')}</p> : (
          <ul className="mt-3 flex flex-col gap-2 text-sm">
            {trend.data.items.map((p) => (
              <li key={p.examId} className="grid grid-cols-[10rem_1fr_4rem] items-center gap-3">
                <span>{p.exam}</span>
                <span className="h-3 rounded-control bg-line" aria-hidden="true"><span className="block h-3 rounded-control bg-board" style={{ width: `${Math.min(100, p.average)}%` }} /></span>
                <span>{p.average}%</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
