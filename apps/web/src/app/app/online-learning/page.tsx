'use client';
import type { AchievementView, AssessmentView, CourseView, OnlineClassView, QuestionView, TeachingPair } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { opts, useForms } from '@/components/ops';
import { TablePanel } from '@/components/table';
import { Button, LoadError, Loading, PageTitle } from '@/components/ui';
import { dateTime, inIndia, list, useCan } from '@/lib/learning';

export default function OnlineLearningPage() {
  const t = useTranslations('engage');
  const can = useCan();
  const f = useForms();
  const teaching = useQuery({ queryKey: ['my-teaching'], queryFn: list<TeachingPair>('/me/teaching') });
  const courses = useQuery({ queryKey: ['courses'], queryFn: list<CourseView>('/courses') });
  const classes = useQuery({ queryKey: ['online-classes'], queryFn: list<OnlineClassView>('/online-classes') });
  const questions = useQuery({ queryKey: ['questions'], queryFn: list<QuestionView>('/questions') });
  const tests = useQuery({ queryKey: ['assessments'], queryFn: list<AssessmentView>('/assessments') });
  const achievements = useQuery({ queryKey: ['achievements'], queryFn: list<AchievementView>('/achievements') });
  const students = useQuery({ queryKey: ['students-for-achievement'], queryFn: list<{ id: string; name: string }>('/achievement-students') });
  const error = teaching.error ?? courses.error ?? classes.error ?? questions.error ?? tests.error ?? achievements.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (!teaching.data || !students.data || !courses.data || !classes.data || !questions.data || !tests.data || !achievements.data) return <Loading />;
  const pairs = teaching.data.items;
  const pairOptions = pairs.map((p, i) => ({ value: String(i), label: `${p.class} ${p.section}, ${p.subject}` }));
  const subjects = [...new Map(pairs.map((p) => [p.subjectId, { id: p.subjectId, name: p.subject }])).values()];
  const approved = questions.data.items.filter((q) => q.approved);
  return (
    <>
      <PageTitle>{t('onlineLearning')}</PageTitle>
      <div className="flex flex-col gap-6">
        <TablePanel
          title={t('lessons')}
          action={pairs.length > 0 && <Button onClick={() => f.show({
            title: t('addCourse'), path: '/courses',
            fields: [{ name: 'pair', label: t('classAndSubject'), options: pairOptions }, { name: 'title', label: t('title') }],
            body: (v) => ({ classId: pairs[Number(v.pair)]!.classId, subjectId: pairs[Number(v.pair)]!.subjectId, title: v.title }),
          })}>{t('addCourse')}</Button>}
          head={[t('title'), t('classAndSubject'), t('lessonCount'), t('actions')]}
          empty={t('noCourses')}
          rows={courses.data.items.map((c) => ({ key: c.id, cells: [c.title, `${c.class}, ${c.subject}`, c.lessons,
            <span key="a" className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => f.show({ title: t('addLesson'), path: `/courses/${c.id}/lessons`, fields: [{ name: 'title', label: t('title') }, { name: 'body', label: t('lessonText'), type: 'textarea' }], body: (v) => ({ title: v.title, body: v.body }) })}>{t('addLesson')}</Button>
              <Button variant="secondary" onClick={() => f.act(`/courses/${c.id}/publish`, { published: !c.published })}>{c.published ? t('hideFromParents') : t('showToParents')}</Button>
            </span>,
          ] }))}
        />
        <TablePanel
          title={t('onlineClasses')}
          action={pairs.length > 0 && <Button onClick={() => f.show({
            title: t('scheduleClass'), path: '/online-classes',
            fields: [{ name: 'pair', label: t('classAndSubject'), options: pairOptions }, { name: 'title', label: t('title') }, { name: 'at', label: t('startsAt'), type: 'datetime-local' }, { name: 'link', label: t('meetingLink') }],
            body: (v) => ({ sectionId: pairs[Number(v.pair)]!.sectionId, subjectId: pairs[Number(v.pair)]!.subjectId, title: v.title, startsAt: inIndia(v.at!), link: v.link }),
          })}>{t('scheduleClass')}</Button>}
          head={[t('title'), t('classAndSubject'), t('startsAt')]}
          empty={t('noOnlineClasses')}
          rows={classes.data.items.map((c) => ({ key: c.id, cells: [c.title, `${c.class}, ${c.subject}`, dateTime.format(new Date(c.startsAt))] }))}
        />
        <TablePanel
          title={t('questionBank')}
          action={subjects.length > 0 && <Button onClick={() => f.show({
            title: t('addQuestion'), path: '/questions',
            fields: [{ name: 'subject', label: t('subject'), options: opts(subjects) }, { name: 'text', label: t('question') }, { name: 'options', label: t('optionsField'), type: 'textarea' }, { name: 'correct', label: t('correctField'), type: 'number' }],
            body: (v) => ({ subjectId: v.subject, text: v.text, options: v.options!.split('\n').map((x) => x.trim()).filter(Boolean), correct: Number(v.correct) - 1 }),
          })}>{t('addQuestion')}</Button>}
          head={[t('question'), t('subject'), t('answer'), t('actions')]}
          empty={t('noQuestions')}
          rows={questions.data.items.map((q) => ({ key: q.id, cells: [q.text, q.subject, q.options[q.correct] ?? '',
            q.approved ? t('approved') : can('questions.approve') ? <Button key="a" variant="secondary" onClick={() => f.act(`/questions/${q.id}/approve`)}>{t('approve')}</Button> : t('waitingApproval'),
          ] }))}
        />
        <TablePanel
          title={t('onlineTests')}
          action={pairs.length > 0 && approved.length > 0 && <Button onClick={() => f.show({
            title: t('addTest'), path: '/assessments',
            fields: [{ name: 'pair', label: t('classAndSubject'), options: pairOptions }, { name: 'title', label: t('title') }, { name: 'minutes', label: t('minutes'), type: 'number', value: '10' }, ...approved.map((q) => ({ name: q.id, label: q.text, type: 'checkbox' as const }))],
            body: (v) => ({ sectionId: pairs[Number(v.pair)]!.sectionId, subjectId: pairs[Number(v.pair)]!.subjectId, title: v.title, durationMin: Number(v.minutes), questionIds: approved.filter((q) => v[q.id] === 'on').map((q) => q.id) }),
          })}>{t('addTest')}</Button>}
          head={[t('title'), t('classAndSubject'), t('handedIn'), t('actions')]}
          empty={t('noTests')}
          rows={tests.data.items.map((a) => ({ key: a.id, cells: [a.title, `${a.class}, ${a.subject}`, a.submitted,
            a.status === 'DRAFT' ? <Button key="o" variant="secondary" onClick={() => f.act(`/assessments/${a.id}/open`)}>{t('openTest')}</Button>
            : a.status === 'OPEN' ? <Button key="r" variant="secondary" onClick={() => f.act(`/assessments/${a.id}/release`)}>{t('releaseScores')}</Button> : t('scoresReleased'),
          ] }))}
        />
        {(achievements.data.items.length > 0 || students.data.items.length > 0) && (
          <TablePanel
            title={t('achievements')}
            action={students.data.items.length > 0 && <Button variant="secondary" onClick={() => f.show({
              title: t('recordAchievement'), path: '/achievements',
              fields: [{ name: 'student', label: t('student'), options: opts(students.data!.items) }, { name: 'title', label: t('whatTheyAchieved') }],
              body: (v) => ({ studentId: v.student, title: v.title }),
            })}>{t('recordAchievement')}</Button>}
            head={[t('student'), t('title'), t('actions')]}
            empty=""
            rows={achievements.data.items.map((a) => ({ key: a.id, cells: [a.student, a.title,
              a.approved ? t('approved') : can('achievements.approve') ? <Button key="a" variant="secondary" onClick={() => f.act(`/achievements/${a.id}/approve`)}>{t('approve')}</Button> : t('waitingApproval'),
            ] }))}
          />
        )}
      </div>
      {f.ui}
    </>
  );
}
