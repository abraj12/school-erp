'use client';
import type { AlbumView, AttemptView, ChildAchievement, ChildAssessment, ChildCourse, OnlineClassView, Page, TeacherOption } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Conversations } from '@/components/conversations';
import { opts, useForms } from '@/components/ops';
import { Button, FormError, Panel } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime, list, useSend } from '@/lib/learning';

function TakeTest({ studentId, test, close }: { studentId: string; test: ChildAssessment; close: () => void }) {
  const t = useTranslations('engage');
  const [answers, setAnswers] = useState<number[]>([]);
  const [written, setWritten] = useState<Record<string, string>>({});
  const send = useSend(close);
  const q = useQuery({ queryKey: ['attempt', studentId, test.id], staleTime: Infinity, retry: false, queryFn: () => api<AttemptView>(`/me/children/${studentId}/assessments/${test.id}/start`, { method: 'POST', body: {} }) });
  if (q.error) return <FormError error={q.error} />;
  if (!q.data) return null;
  return (
    <form className="mt-3 flex flex-col gap-5" onSubmit={(e) => { e.preventDefault(); send.mutate({ path: `/me/assessment-attempts/${q.data!.id}/submit`, body: { answers: q.data!.questions.map((_, i) => answers[i] ?? -1), written } }); }}>
      <p className="text-sm text-ink-soft">{t('finishBy', { when: dateTime.format(new Date(q.data.endsAt)) })}</p>
      {q.data.questions.map((question, i) => (
        <fieldset key={question.id}>
          <legend className="text-sm font-semibold">{i + 1}. {question.text}{question.kind === 'WRITTEN' ? ` (${t('worth', { n: question.maxMarks })})` : ''}</legend>
          {question.kind === 'WRITTEN' && (
            <textarea aria-label={question.text} className="mt-1 min-h-28 w-full rounded border border-line p-2 text-sm" maxLength={4000} value={written[question.id] ?? ''} onChange={(e) => setWritten({ ...written, [question.id]: e.target.value })} />
          )}
          {question.options.map((option, j) => (
            <label key={j} className="flex min-h-10 items-center gap-2 text-sm">
              <input type="radio" name={question.id} className="size-5 accent-board" checked={answers[i] === j} onChange={() => { const next = [...answers]; next[i] = j; setAnswers(next); }} />
              {option}
            </label>
          ))}
        </fieldset>
      ))}
      <FormError error={send.error} />
      <div><Button type="submit" disabled={send.isPending}>{t('handInTest')}</Button></div>
    </form>
  );
}

export function ChildEngagement({ studentId }: { studentId: string }) {
  const t = useTranslations('engage');
  const f = useForms();
  const [taking, setTaking] = useState('');
  const base = `/me/children/${studentId}`;
  const teachers = useQuery({ queryKey: ['child-teachers', studentId], queryFn: list<TeacherOption>(`${base}/teachers`) });
  const tests = useQuery({ queryKey: ['child-tests', studentId], queryFn: list<ChildAssessment>(`${base}/assessments`) });
  const courses = useQuery({ queryKey: ['child-courses', studentId], queryFn: list<ChildCourse>(`${base}/courses`) });
  const classes = useQuery({ queryKey: ['child-online-classes', studentId], queryFn: list<OnlineClassView>(`${base}/online-classes`) });
  const achievements = useQuery({ queryKey: ['child-achievements', studentId], queryFn: list<ChildAchievement>(`${base}/achievements`) });
  return (
    <>
      <Conversations action={(teachers.data?.items.length ?? 0) > 0 && <Button variant="secondary" onClick={() => f.show({
        title: t('writeToTeacher'), path: '/me/conversations', submit: t('sendMessage'),
        fields: [{ name: 'teacher', label: t('teacher'), options: opts(teachers.data!.items.map((x) => ({ id: x.id, name: `${x.name} (${x.subjects.join(', ')})` }))) }, { name: 'body', label: t('yourMessage'), type: 'textarea' }],
        body: (v) => ({ studentId, employeeId: v.teacher, body: v.body }),
      })}>{t('writeToTeacher')}</Button>} />
      {(tests.data?.items.length ?? 0) > 0 && (
        <Panel>
          <h2 className="mb-2 text-lg font-semibold">{t('onlineTests')}</h2>
          <ul className="divide-y divide-line">
            {tests.data!.items.map((x) => (
              <li key={x.id} className="py-3 text-sm">
                <div className="font-semibold">{x.subject}: {x.title}</div>
                {x.state === 'SUBMITTED' ? (
                  <p className="mt-1">{x.score === null ? t('testHandedIn') : t('testScore', { score: x.score, outOf: x.outOf })}</p>
                ) : taking === x.id ? (
                  <TakeTest studentId={studentId} test={x} close={() => setTaking('')} />
                ) : (
                  <Button variant="secondary" className="mt-2" onClick={() => setTaking(x.id)}>{t(x.state === 'IN_PROGRESS' ? 'continueTest' : 'startTest', { minutes: x.durationMin })}</Button>
                )}
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {(classes.data?.items.length ?? 0) > 0 && (
        <Panel>
          <h2 className="mb-2 text-lg font-semibold">{t('onlineClasses')}</h2>
          <ul className="divide-y divide-line">
            {classes.data!.items.map((c) => (
              <li key={c.id} className="py-2 text-sm">
                <span className="font-semibold">{c.subject}: {c.title}</span>
                <span className="block text-ink-soft">{dateTime.format(new Date(c.startsAt))}</span>
                <a className="inline-flex min-h-10 items-center underline" href={c.link} target="_blank" rel="noopener noreferrer">{t('joinClass')}</a>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {(courses.data?.items.length ?? 0) > 0 && (
        <Panel>
          <h2 className="mb-2 text-lg font-semibold">{t('lessons')}</h2>
          {courses.data!.items.map((c) => (
            <div key={c.id} className="mt-3">
              <h3 className="text-sm font-semibold">{c.subject}: {c.title}</h3>
              {c.lessons.map((l) => (
                <details key={l.id} className="border-b border-line last:border-0">
                  <summary className="min-h-10 cursor-pointer py-2 text-sm">{l.title}{l.done ? ` (${t('done')})` : ''}</summary>
                  <p className="whitespace-pre-line pb-2 text-sm">{l.body}</p>
                  {!l.done && <Button variant="secondary" className="mb-3" onClick={() => f.act(`${base}/lessons/${l.id}/done`)}>{t('markDone')}</Button>}
                </details>
              ))}
            </div>
          ))}
        </Panel>
      )}
      {(achievements.data?.items.length ?? 0) > 0 && (
        <Panel>
          <h2 className="mb-2 text-lg font-semibold">{t('achievements')}</h2>
          <ul className="text-sm">{achievements.data!.items.map((a) => <li key={a.id} className="py-1">{a.title}</li>)}</ul>
        </Panel>
      )}
      {f.ui}
    </>
  );
}

export function SharedAlbums() {
  const t = useTranslations('engage');
  const q = useQuery({ queryKey: ['shared-albums'], queryFn: () => api<Page<AlbumView>>('/me/albums') });
  const albums = (q.data?.items ?? []).filter((a) => a.photos.length > 0);
  if (albums.length === 0) return null;
  return (
    <Panel>
      <h2 className="mb-2 text-lg font-semibold">{t('photos')}</h2>
      {albums.map((a) => (
        <div key={a.id} className="mt-3">
          <h3 className="text-sm font-semibold">{a.title}</h3>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {a.photos.map((id, i) => (
              // A plain img: the photo is served by the API behind sign-in, which next/image cannot fetch.
              <img key={id} src={`/api/v1/me/photos/${id}`} alt={t('photoOf', { title: a.title, number: i + 1 })} className="aspect-square w-full rounded-control object-cover" loading="lazy" />
            ))}
          </div>
        </div>
      ))}
    </Panel>
  );
}
