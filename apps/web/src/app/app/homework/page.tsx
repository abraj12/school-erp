'use client';
import type { AttentionRow, HomeworkMatrixRow, HomeworkView, Page, StudyMaterialView, TeachingPair } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { AttachmentsDialog } from '@/components/documents';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime, inIndia, list, useCan, useSend } from '@/lib/learning';

type Row = HomeworkMatrixRow;
type Open = { kind: 'homework' } | { kind: 'material' };
type Marking = { row: Row; action: 'evaluate' | 'return' | 'tick' };

function ClassList({ homework, close }: { homework: HomeworkView; close: () => void }) {
  const t = useTranslations('homework');
  const c = useTranslations('common');
  const can = useCan();
  const [marking, setMarking] = useState<Marking | null>(null);
  const act = useSend(() => setMarking(null));
  const q = useQuery({ queryKey: ['homework-matrix', homework.id], queryFn: () => api<Page<Row>>(`/homework/${homework.id}/matrix`) });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  const show = (m: Marking) => { act.reset(); setMarking(m); };
  const name = (r: Row) => [r.firstName, r.lastName].filter(Boolean).join(' ');
  const submit = (f: FormData) => {
    if (!marking) return;
    const marks = String(f.get('marks') ?? '');
    const feedback = String(f.get('feedback') ?? '').trim();
    const extra = { ...(marks ? { marks: Number(marks) } : {}), ...(feedback ? { feedback } : {}) };
    if (marking.action === 'tick') return act.mutate({ path: `/homework/${homework.id}/tick`, body: { enrollmentId: marking.row.enrollmentId, ...extra } });
    const id = marking.row.submission!.id;
    act.mutate({ path: `/homework-submissions/${id}/${marking.action}`, body: marking.action === 'return' ? { feedback } : extra });
  };
  return (
    <Panel>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{homework.title}, {homework.class} {homework.section}</h2>
        <Button variant="secondary" onClick={close}>{t('back')}</Button>
      </div>
      <ul className="mt-3 divide-y divide-line">
        {q.data.items.map((r) => (
          <li key={r.enrollmentId} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm">
            <div className="min-w-0 max-w-[70ch]">
              <span className="font-semibold">{name(r)}</span>
              <span className="ml-2 text-ink-soft">
                {r.submission ? t(r.submission.status) : t('notIn')}
                {r.submission?.late ? `, ${t('late')}` : ''}
                {r.submission && r.submission.marks !== null ? `, ${t('marksValue', { marks: r.submission.marks })}` : ''}
              </span>
              {r.submission?.text && <p className="mt-1 whitespace-pre-line">{r.submission.text}</p>}
              {r.submission?.feedback && <p className="mt-1 text-ink-soft">{r.submission.feedback}</p>}
            </div>
            {can('homework.manage') && (
              <span className="flex gap-2">
                {homework.online && r.submission && r.submission.status !== 'RETURNED' && <Button variant="secondary" onClick={() => show({ row: r, action: 'evaluate' })}>{t('mark')}</Button>}
                {homework.online && r.submission?.status === 'SUBMITTED' && <Button variant="secondary" onClick={() => show({ row: r, action: 'return' })}>{t('sendBack')}</Button>}
                {!homework.online && <Button variant="secondary" onClick={() => show({ row: r, action: 'tick' })}>{t('tick')}</Button>}
              </span>
            )}
          </li>
        ))}
      </ul>
      <Dialog title={marking ? t(`${marking.action}Title`, { name: name(marking.row) }) : ''} open={marking !== null} onClose={() => setMarking(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); submit(new FormData(e.currentTarget)); }}>
          {marking?.action !== 'return' && homework.maxMarks !== null && <Field label={t('marksOutOf', { max: homework.maxMarks })} name="marks" type="number" min={0} />}
          <Field label={t('feedback')} name="feedback" required={marking?.action === 'return'} />
          <FormError error={act.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setMarking(null)}>{c('cancel')}</Button>
            <Button type="submit" disabled={act.isPending}>{c('save')}</Button>
          </div>
        </form>
      </Dialog>
    </Panel>
  );
}

export default function HomeworkPage() {
  const t = useTranslations('homework');
  const c = useTranslations('common');
  const can = useCan();
  const [open, setOpen] = useState<Open | null>(null);
  const [viewing, setViewing] = useState<HomeworkView | null>(null);
  const [kind, setKind] = useState('LINK');
  const [filesOf, setFilesOf] = useState<{ title: string; path: string } | null>(null);
  const act = useSend(() => setOpen(null));
  const homework = useQuery({ queryKey: ['homework'], queryFn: list<HomeworkView>('/homework') });
  const teaching = useQuery({ queryKey: ['my-teaching'], queryFn: list<TeachingPair>('/me/teaching') });
  const materials = useQuery({ queryKey: ['study-materials'], enabled: can('materials.manage'), queryFn: list<StudyMaterialView>('/study-materials') });
  const attention = useQuery({ queryKey: ['attention'], enabled: can('analytics.academic.read'), queryFn: list<AttentionRow>('/analytics/attention-list') });
  const error = homework.error ?? teaching.error ?? materials.error ?? attention.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (!homework.data || !teaching.data) return <Loading />;
  if (viewing) return <ClassList homework={viewing} close={() => setViewing(null)} />;
  const pairs = teaching.data.items;
  const show = (next: Open) => { act.reset(); setOpen(next); };
  const submit = (f: FormData) => {
    const text = (k: string) => String(f.get(k) ?? '');
    const p = pairs[Number(text('pair'))];
    if (!p) return;
    if (open?.kind === 'homework') {
      return act.mutate({ path: '/homework', body: { sectionId: p.sectionId, subjectId: p.subjectId, title: text('title'), instructions: text('instructions'), dueAt: inIndia(text('dueAt')), online: f.get('online') === 'on', allowLate: f.get('allowLate') === 'on', ...(text('maxMarks') ? { maxMarks: Number(text('maxMarks')) } : {}) } });
    }
    act.mutate({ path: '/study-materials', body: { classId: p.classId, sectionId: p.sectionId, subjectId: p.subjectId, kind: text('kind'), title: text('title'), ...(text('kind') === 'FILE' ? {} : { url: text('url') }) } });
  };
  return (
    <>
      <PageTitle>{t('title')}</PageTitle>
      <div className="flex flex-col gap-6">
        {!open && <FormError error={act.error} />}
        <TablePanel
          title={t('set')}
          action={can('homework.manage') && pairs.length > 0 && <Button onClick={() => show({ kind: 'homework' })}>{t('add')}</Button>}
          head={[t('homeworkTitle'), t('section'), t('subject'), t('due'), t('status'), t('actions')]}
          empty={t('none')}
          rows={homework.data.items.map((h) => ({ key: h.id, cells: [h.title, `${h.class} ${h.section}`, h.subject, dateTime.format(new Date(h.dueAt)), t(h.status),
            <span key="a" className="flex flex-wrap gap-2">
              {can('homework.manage') && h.status === 'DRAFT' && <Button variant="secondary" onClick={() => act.mutate({ path: `/homework/${h.id}/publish` })}>{t('publish')}</Button>}
              {can('homework.manage') && h.status === 'PUBLISHED' && <Button variant="secondary" onClick={() => act.mutate({ path: `/homework/${h.id}/close` })}>{t('closeIt')}</Button>}
              <Button variant="secondary" onClick={() => setFilesOf({ title: t('filesFor', { name: h.title }), path: `/homework/${h.id}/files` })}>{t('files')}</Button>
              {h.status !== 'DRAFT' && <Button variant="secondary" onClick={() => setViewing(h)}>{t('classList')}</Button>}
            </span>,
          ] }))}
        />
        {can('materials.manage') && (
          <TablePanel
            title={t('materials')}
            action={pairs.length > 0 && <Button onClick={() => show({ kind: 'material' })}>{t('addMaterial')}</Button>}
            head={[t('homeworkTitle'), t('section'), t('subject'), t('actions')]}
            empty={t('noMaterials')}
            rows={(materials.data?.items ?? []).map((m) => ({ key: m.id, cells: [
              m.kind === 'FILE' ? m.title : <a key="l" className="underline" href={m.url} target="_blank" rel="noopener noreferrer">{m.title}</a>,
              m.section ? `${m.class} ${m.section}` : m.class, m.subject,
              <span key="b" className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => setFilesOf({ title: t('filesFor', { name: m.title }), path: `/study-materials/${m.id}/files` })}>{t('files')}</Button>
                <Button variant="secondary" onClick={() => act.mutate({ path: `/study-materials/${m.id}/publish`, body: { published: !m.published } })}>{m.published ? t('hide') : t('showParents')}</Button>
              </span>,
            ] }))}
          />
        )}
        {can('analytics.academic.read') && attention.data && (
          <TablePanel
            title={t('attention')}
            head={[t('student'), t('section'), t('why')]}
            empty={t('noAttention')}
            rows={attention.data.items.map((a) => ({ key: a.studentId, cells: [a.student, `${a.class} ${a.section}`, <ul key="r">{a.reasons.map((r) => <li key={r}>{r}</li>)}</ul>] }))}
          />
        )}
      </div>
      <Dialog title={open?.kind === 'material' ? t('addMaterial') : t('add')} open={open !== null} onClose={() => setOpen(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); submit(new FormData(e.currentTarget)); }}>
          <Select label={t('classAndSubject')} name="pair">
            {pairs.map((p, i) => <option key={`${p.sectionId}:${p.subjectId}`} value={i}>{p.class} {p.section}, {p.subject}</option>)}
          </Select>
          <Field label={t('homeworkTitle')} name="title" required />
          {open?.kind === 'homework' && (
            <>
              <label className="flex flex-col gap-1">
                <span className="text-sm font-semibold">{t('instructions')}</span>
                <textarea name="instructions" rows={4} required className="rounded-control border border-[#8495a6] bg-paper px-3 py-2 text-base" />
              </label>
              <Field label={t('due')} name="dueAt" type="datetime-local" required />
              <Field label={t('maxMarksOptional')} name="maxMarks" type="number" min={1} />
              <label className="flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" name="online" defaultChecked /> {t('online')}</label>
              <label className="flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" name="allowLate" /> {t('allowLate')}</label>
            </>
          )}
          {open?.kind === 'material' && (
            <>
              <Select label={t('kind')} name="kind" value={kind} onChange={(e) => setKind(e.target.value)}>
                <option value="LINK">{t('LINK')}</option>
                <option value="VIDEO">{t('VIDEO')}</option>
                <option value="FILE">{t('FILE')}</option>
              </Select>
              {kind === 'FILE' ? <p className="text-sm text-ink-soft">{t('uploadAfter')}</p> : <Field label={t('url')} name="url" type="url" placeholder="https://" required />}
            </>
          )}
          <FormError error={act.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(null)}>{c('cancel')}</Button>
            <Button type="submit" disabled={act.isPending}>{c('save')}</Button>
          </div>
        </form>
      </Dialog>
      <AttachmentsDialog title={filesOf?.title ?? ''} path={filesOf?.path ?? ''} open={filesOf !== null} onClose={() => setFilesOf(null)} canAdd={can('homework.manage') || can('materials.manage')} />
    </>
  );
}
