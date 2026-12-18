'use client';
import type { ClassSubjectView, ClassView, CompletionRow, ExamStatus, ExamView, GradingSchemeView, MarkRowView, MarksPaperView, Page, SubjectView, TermView } from '@erp/contracts';
import { examKinds } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { TablePanel } from '@/components/table';
import { ModerationDialog, RanksDialog, SeatingDialog } from '@/components/exam-extras';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { list, useCan, useSend, useYear } from '@/lib/learning';

const NEXT: Partial<Record<ExamStatus, ExamStatus>> = { DRAFT: 'SCHEDULED', SCHEDULED: 'IN_PROGRESS', IN_PROGRESS: 'MARKS_ENTRY', MARKS_ENTRY: 'MODERATION', MODERATION: 'APPROVED' };
type Extra = { kind: 'moderate' | 'ranks' | 'seating'; exam: ExamView };
type Open = { kind: 'exam' } | { kind: 'paper'; exam: ExamView } | { kind: 'completion'; exam: ExamView } | { kind: 'classSubject' } | { kind: 'scheme' };
type MarkStatus = NonNullable<MarkRowView['status']>;
type Draft = { status: MarkStatus; marks: string };

function parseBands(text: string) {
  return text.split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
    const m = /^(\S+)\s+(\d+)\s*-\s*(\d+)$/.exec(line);
    return m ? { grade: m[1], min: Number(m[2]), max: Number(m[3]) } : { grade: line, min: -1, max: -1 };
  });
}

function MarksGrid({ paper, close }: { paper: MarksPaperView; close: () => void }) {
  const t = useTranslations('exams');
  const key = ['marks', paper.paperId, paper.sectionId];
  const q = useQuery({ queryKey: key, queryFn: () => api<Page<MarkRowView>>(`/exam-papers/${paper.paperId}/marks?sectionId=${paper.sectionId}`) });
  const [edits, setEdits] = useState<Record<string, Draft>>({});
  const save = useSend(() => setEdits({}));
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  const value = (r: MarkRowView): Draft => edits[r.enrollmentId] ?? { status: r.status ?? 'PRESENT', marks: r.marks === null ? '' : String(r.marks) };
  const change = (r: MarkRowView, patch: Partial<Draft>) => {
    save.reset();
    setEdits((old) => ({ ...old, [r.enrollmentId]: { ...value(r), ...patch } }));
  };
  const rows = q.data.items
    .filter((r) => edits[r.enrollmentId])
    .map((r) => {
      const v = value(r);
      return { enrollmentId: r.enrollmentId, status: v.status, ...(v.status === 'PRESENT' && v.marks !== '' ? { marks: Number(v.marks) } : {}), ...(r.revision ? { revision: r.revision } : {}) };
    });
  const control = 'min-h-10 rounded-control border border-[#8495a6] bg-paper px-2 text-sm';
  return (
    <Panel>
      <h2 className="text-lg font-semibold">{t('marksFor', { exam: paper.exam, subject: paper.subject, cls: `${paper.class} ${paper.section}` })}</h2>
      <p className="mt-1 text-sm text-ink-soft">{t('outOf', { max: paper.maxMarks })}</p>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-line">
            <tr>
              <th scope="col" className="px-2 py-2 font-semibold">{t('student')}</th>
              <th scope="col" className="px-2 py-2 font-semibold">{t('sat')}</th>
              <th scope="col" className="px-2 py-2 font-semibold">{t('marks')}</th>
            </tr>
          </thead>
          <tbody>
            {q.data.items.map((r) => {
              const name = [r.firstName, r.lastName].filter(Boolean).join(' ');
              const v = value(r);
              return (
                <tr key={r.enrollmentId} className="border-b border-line last:border-0">
                  <th scope="row" className="px-2 py-2 font-normal">{name}</th>
                  <td className="px-2 py-2">
                    <select className={control} aria-label={t('statusFor', { name })} value={v.status} onChange={(e) => change(r, { status: e.target.value as MarkStatus })}>
                      {(['PRESENT', 'ABSENT', 'EXEMPT', 'MALPRACTICE'] as const).map((s) => <option key={s} value={s}>{t(s)}</option>)}
                    </select>
                  </td>
                  <td className="px-2 py-2">
                    <input className={`${control} w-24`} type="number" min={0} max={paper.maxMarks} step="0.5" aria-label={t('marksOf', { name })} disabled={v.status !== 'PRESENT'} value={v.status === 'PRESENT' ? v.marks : ''} onChange={(e) => change(r, { marks: e.target.value })} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-4 flex flex-col gap-3">
        <FormError error={save.error} />
        {save.isSuccess && <p role="status" className="text-sm">{t('saved')}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={close}>{t('close')}</Button>
          <Button disabled={save.isPending || rows.length === 0} onClick={() => save.mutate({ path: `/exam-papers/${paper.paperId}/marks`, method: 'PUT', body: { sectionId: paper.sectionId, rows } })}>{t('saveMarks')}</Button>
        </div>
      </div>
    </Panel>
  );
}

function MyPapers() {
  const t = useTranslations('exams');
  const [open, setOpen] = useState<MarksPaperView | null>(null);
  const q = useQuery({ queryKey: ['my-marks-papers'], queryFn: list<MarksPaperView>('/me/marks-papers') });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  if (open) return <MarksGrid key={`${open.paperId}:${open.sectionId}`} paper={open} close={() => setOpen(null)} />;
  return (
    <TablePanel
      title={t('myPapers')}
      head={[t('exam'), t('section'), t('subject'), t('actions')]}
      empty={t('noPapersToMark')}
      rows={q.data.items.map((p) => ({ key: `${p.paperId}:${p.sectionId}`, cells: [p.exam, `${p.class} ${p.section}`, p.subject,
        <Button key="b" variant="secondary" onClick={() => setOpen(p)}>{t('enterMarks')}</Button>,
      ] }))}
    />
  );
}

export default function ExamsPage() {
  const t = useTranslations('exams');
  const c = useTranslations('common');
  const x = useTranslations('examExtras');
  const can = useCan();
  const { years, yearId } = useYear();
  const [open, setOpen] = useState<Open | null>(null);
  const [extra, setExtra] = useState<Extra | null>(null);
  const act = useSend(() => setOpen(null));
  const on = yearId !== '';
  const exams = useQuery({ queryKey: ['exams', yearId], enabled: on, queryFn: list<ExamView>(`/exams?academicYearId=${yearId}`) });
  const terms = useQuery({ queryKey: ['terms', yearId], enabled: on && can('exams.manage'), queryFn: list<TermView>(`/academic-years/${yearId}/terms`) });
  const classSubjects = useQuery({ queryKey: ['class-subjects', yearId], enabled: on && can('exams.manage'), queryFn: list<ClassSubjectView>(`/class-subjects?academicYearId=${yearId}`) });
  const schemes = useQuery({ queryKey: ['grading-schemes'], enabled: can('session_config.manage'), queryFn: list<GradingSchemeView>('/grading-schemes') });
  const classes = useQuery({ queryKey: ['classes'], enabled: open?.kind === 'classSubject', queryFn: list<ClassView>('/classes') });
  const subjects = useQuery({ queryKey: ['subjects'], enabled: open?.kind === 'classSubject', queryFn: list<SubjectView>('/subjects') });
  const completion = useQuery({
    queryKey: ['completion', open?.kind === 'completion' ? open.exam.id : ''],
    enabled: open?.kind === 'completion',
    queryFn: () => api<Page<CompletionRow>>(`/exams/${open?.kind === 'completion' ? open.exam.id : ''}/completion`),
  });
  const show = (next: Open) => { act.reset(); setOpen(next); };
  if (years.error ?? exams.error) return <LoadError error={years.error ?? exams.error} retry={() => window.location.reload()} />;
  if (!years.data || (on && !exams.data)) return <Loading />;

  const submit = (f: FormData) => {
    const text = (k: string) => String(f.get(k) ?? '');
    switch (open?.kind) {
      case 'exam':
        return act.mutate({ path: '/exams', body: { academicYearId: yearId, termId: text('termId'), name: text('name'), kind: text('kind'), weightPct: Number(text('weight')) } });
      case 'paper':
        return act.mutate({ path: `/exams/${open.exam.id}/papers`, body: { classSubjectId: text('classSubjectId'), date: text('date'), startsAt: text('startsAt'), durationMin: Number(text('duration')), maxMarks: Number(text('max')), passMarks: Number(text('pass')) } });
      case 'classSubject':
        return act.mutate({ path: '/class-subjects', body: { academicYearId: yearId, classId: text('classId'), subjectId: text('subjectId') } });
      case 'scheme':
        return act.mutate({ path: '/grading-schemes', body: { name: text('name'), bands: parseBands(text('bands')) } });
    }
  };
  const titles = { exam: t('addExam'), paper: t('addPaper'), completion: t('progress'), classSubject: t('addClassSubject'), scheme: t('addScheme') };
  return (
    <>
      <PageTitle>{t('title')}</PageTitle>
      <div className="flex flex-col gap-6">
        {can('marks.enter') && <MyPapers />}
        {!open && <FormError error={act.error} />}
        <TablePanel
          title={t('exams')}
          action={can('exams.manage') && on && <Button onClick={() => show({ kind: 'exam' })}>{t('addExam')}</Button>}
          head={[t('name'), t('term'), t('weight'), t('dateSheet'), t('status'), t('actions')]}
          empty={t('noExams')}
          rows={(exams.data?.items ?? []).map((e) => ({ key: e.id, cells: [e.name, e.term, `${e.weightPct}%`,
            e.papers.length === 0 ? '' : <ul key="p">{e.papers.map((p) => <li key={p.id}>{p.class} {p.subject}: {p.date}, {p.startsAt}</li>)}</ul>,
            t(e.status),
            can('exams.manage') && (
              <span className="flex flex-wrap gap-2">
                {e.status === 'DRAFT' && <Button variant="secondary" onClick={() => show({ kind: 'paper', exam: e })}>{t('addPaper')}</Button>}
                {NEXT[e.status] && <Button variant="secondary" onClick={() => act.mutate({ path: `/exams/${e.id}/transitions`, body: { to: NEXT[e.status] } })}>{t(`to${NEXT[e.status]}`)}</Button>}
                {e.papers.length > 0 && <Button variant="secondary" onClick={() => show({ kind: 'completion', exam: e })}>{t('progress')}</Button>}
                {e.papers.length > 0 && e.status !== 'MARKS_ENTRY' && e.status !== 'MODERATION' && e.status !== 'APPROVED' && e.status !== 'PUBLISHED' && e.status !== 'REVOKED' && (
                  <Button variant="secondary" onClick={() => setExtra({ kind: 'seating', exam: e })}>{x('seating')}</Button>
                )}
                {(e.status === 'MODERATION' || e.status === 'APPROVED' || e.status === 'PUBLISHED') && <Button variant="secondary" onClick={() => setExtra({ kind: 'ranks', exam: e })}>{x('ranks')}</Button>}
                {e.status === 'MODERATION' && can('marks.moderate') && <Button variant="secondary" onClick={() => setExtra({ kind: 'moderate', exam: e })}>{x('moderate')}</Button>}
              </span>
            ),
          ] }))}
        />
        {can('exams.manage') && (
          <TablePanel
            title={t('classSubjects')}
            action={can('subjects.manage') && on && <Button onClick={() => show({ kind: 'classSubject' })}>{t('addClassSubject')}</Button>}
            head={[t('class'), t('subject')]}
            empty={t('noClassSubjects')}
            rows={(classSubjects.data?.items ?? []).map((x) => ({ key: x.id, cells: [x.class, x.subject] }))}
          />
        )}
        {can('session_config.manage') && (
          <TablePanel
            title={t('schemes')}
            action={<Button onClick={() => show({ kind: 'scheme' })}>{t('addScheme')}</Button>}
            head={[t('name'), t('bands'), t('actions')]}
            empty={t('noSchemes')}
            rows={(schemes.data?.items ?? []).map((s) => ({ key: s.id, cells: [s.name, s.bands.map((b) => `${b.grade} ${b.min}-${b.max}`).join(', '),
              on && <Button key="u" variant="secondary" onClick={() => act.mutate({ path: `/academic-years/${yearId}/grading-scheme`, method: 'PUT', body: { schemeId: s.id } })}>{t('useScheme')}</Button>,
            ] }))}
          />
        )}
      </div>
      {extra?.kind === 'moderate' && <ModerationDialog examId={extra.exam.id} name={extra.exam.name} onClose={() => setExtra(null)} />}
      {extra?.kind === 'ranks' && <RanksDialog examId={extra.exam.id} name={extra.exam.name} onClose={() => setExtra(null)} />}
      {extra?.kind === 'seating' && <SeatingDialog examId={extra.exam.id} name={extra.exam.name} canPrint={extra.exam.status !== 'DRAFT'} onClose={() => setExtra(null)} />}
      <Dialog title={open ? titles[open.kind] : ''} open={open !== null} onClose={() => setOpen(null)}>
        {open?.kind === 'completion' ? (
          <>
            {!completion.data ? <Loading /> : (
              <ul className="divide-y divide-line text-sm">
                {completion.data.items.map((r) => (
                  <li key={`${r.paperId}:${r.section}`} className="py-2">
                    <span className="font-semibold">{r.class} {r.section}, {r.subject}</span>
                    <span className="block text-ink-soft">{t('entered', { entered: r.entered, total: r.total })} {r.teachers.join(', ')}</span>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-4 flex justify-end"><Button variant="secondary" onClick={() => setOpen(null)}>{t('close')}</Button></div>
          </>
        ) : (
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); submit(new FormData(e.currentTarget)); }}>
            {open?.kind === 'exam' && (
              <>
                <Field label={t('name')} name="name" required />
                <Select label={t('term')} name="termId">
                  {(terms.data?.items ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </Select>
                <Select label={t('kind')} name="kind">
                  {examKinds.map((k) => <option key={k} value={k}>{t(k)}</option>)}
                </Select>
                <Field label={t('weightField')} name="weight" type="number" min={1} max={100} required />
              </>
            )}
            {open?.kind === 'paper' && (
              <>
                <Select label={t('classAndSubject')} name="classSubjectId">
                  {(classSubjects.data?.items ?? []).map((x) => <option key={x.id} value={x.id}>{x.class} {x.subject}</option>)}
                </Select>
                <Field label={t('date')} name="date" type="date" required />
                <Field label={t('startTime')} name="startsAt" type="time" required />
                <Field label={t('duration')} name="duration" type="number" min={10} required />
                <Field label={t('maxMarks')} name="max" type="number" min={1} required />
                <Field label={t('passMarks')} name="pass" type="number" min={0} required />
              </>
            )}
            {open?.kind === 'classSubject' && (
              <>
                <Select label={t('class')} name="classId">
                  {(classes.data?.items ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </Select>
                <Select label={t('subject')} name="subjectId">
                  {(subjects.data?.items ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </Select>
              </>
            )}
            {open?.kind === 'scheme' && (
              <>
                <Field label={t('name')} name="name" required />
                <label className="flex flex-col gap-1">
                  <span className="text-sm font-semibold">{t('bandsField')}</span>
                  <textarea name="bands" rows={6} required className="rounded-control border border-[#8495a6] bg-paper px-3 py-2 text-base" placeholder={'A 75-100\nB 50-74\nC 33-49\nD 0-32'} />
                </label>
              </>
            )}
            <FormError error={act.error} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setOpen(null)}>{c('cancel')}</Button>
              <Button type="submit" disabled={act.isPending}>{c('save')}</Button>
            </div>
          </form>
        )}
      </Dialog>
    </>
  );
}
