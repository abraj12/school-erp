'use client';
import type { AcademicYearView, ClassView, Page, SectionView } from '@erp/contracts';
import { classStages } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/me';

const NEXT = { PLANNED: 'ACTIVE', ACTIVE: 'CLOSING', CLOSING: 'CLOSED', CLOSED: null } as const;
type Open =
  | { kind: 'year' }
  | { kind: 'class' }
  | { kind: 'section' }
  | { kind: 'transition'; year: AcademicYearView; to: 'ACTIVE' | 'CLOSING' | 'CLOSED' };

function Table({ title, action, head, empty, rows }: { title: string; action: ReactNode; head: string[]; empty: string; rows: ReactNode[] }) {
  return (
    <Panel>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        {action}
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-ink-soft">{empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line">
              <tr>
                {head.map((h) => (
                  <th key={h} scope="col" className="px-2 py-2 font-semibold">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>{rows}</tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

export default function AcademicsPage() {
  const t = useTranslations('academics');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const me = useMe();
  const can = (p: string) => me.data?.permissions.includes(p) ?? false;
  const [open, setOpen] = useState<Open | null>(null);
  const [chosenYear, setChosenYear] = useState('');

  const years = useQuery({ queryKey: ['academic-years'], queryFn: () => api<Page<AcademicYearView>>('/academic-years') });
  const classes = useQuery({ queryKey: ['classes'], queryFn: () => api<Page<ClassView>>('/classes') });
  const yearId = chosenYear || (years.data?.items.find((y) => y.status === 'ACTIVE') ?? years.data?.items[0])?.id;
  const sections = useQuery({
    queryKey: ['sections', yearId],
    enabled: yearId !== undefined,
    queryFn: () => api<Page<SectionView>>(`/sections?academicYearId=${yearId}`),
  });

  const save = useMutation({
    mutationFn: (v: { path: string; body: unknown }) => api(v.path, { method: 'POST', body: v.body }),
    onSuccess: async () => {
      setOpen(null);
      await qc.invalidateQueries();
    },
  });
  const show = (next: Open) => {
    save.reset();
    setOpen(next);
  };
  const submit = (f: FormData) => {
    if (!open) return;
    const text = (k: string) => String(f.get(k) ?? '');
    switch (open.kind) {
      case 'year':
        return save.mutate({ path: '/academic-years', body: { name: text('name'), startsOn: text('startsOn'), endsOn: text('endsOn') } });
      case 'class':
        return save.mutate({ path: '/classes', body: { name: text('name'), level: Number(text('level')), stage: text('stage') } });
      case 'section':
        return save.mutate({ path: '/sections', body: { academicYearId: yearId, classId: text('classId'), name: text('name'), capacity: Number(text('capacity')) } });
      case 'transition':
        return save.mutate({ path: `/academic-years/${open.year.id}/transitions`, body: { to: open.to } });
    }
  };

  const error = years.error ?? classes.error ?? sections.error;
  if (error) return <LoadError error={error} retry={() => void qc.invalidateQueries()} />;
  if (!years.data || !classes.data) return <Loading />;

  const title =
    open === null ? ''
    : open.kind === 'year' ? t('addYear')
    : open.kind === 'class' ? t('addClass')
    : open.kind === 'section' ? t('addSection')
    : t('confirmTitle', { action: t(`to_${open.to}`), name: open.year.name });

  return (
    <>
      <PageTitle>{t('title')}</PageTitle>
      <div className="flex flex-col gap-6">
        <Table
          title={t('years')}
          action={can('academic_years.manage') && <Button onClick={() => show({ kind: 'year' })}>{t('addYear')}</Button>}
          head={[t('name'), t('startsOn'), t('endsOn'), t('status'), c('actions')]}
          empty={t('noYears')}
          rows={years.data.items.map((y) => {
            const to = NEXT[y.status];
            return (
              <tr key={y.id} className="border-b border-line last:border-0">
                <td className="px-2 py-2">{y.name}</td>
                <td className="px-2 py-2">{y.startsOn}</td>
                <td className="px-2 py-2">{y.endsOn}</td>
                <td className="px-2 py-2">{t(y.status)}</td>
                <td className="px-2 py-2">
                  {to && can('academic_years.manage') && (
                    <Button variant="secondary" onClick={() => show({ kind: 'transition', year: y, to })}>{t(`to_${to}`)}</Button>
                  )}
                </td>
              </tr>
            );
          })}
        />
        <Table
          title={t('classes')}
          action={can('sections.manage') && <Button onClick={() => show({ kind: 'class' })}>{t('addClass')}</Button>}
          head={[t('name'), t('level'), t('stage')]}
          empty={t('noClasses')}
          rows={classes.data.items.map((k) => (
            <tr key={k.id} className="border-b border-line last:border-0">
              <td className="px-2 py-2">{k.name}</td>
              <td className="px-2 py-2">{k.level}</td>
              <td className="px-2 py-2">{t(k.stage)}</td>
            </tr>
          ))}
        />
        {years.data.items.length > 0 && (
          <Table
            title={t('sections')}
            action={
              <div className="flex flex-wrap items-end gap-3">
                <Select label={t('year')} value={yearId} onChange={(e) => setChosenYear(e.target.value)}>
                  {years.data.items.map((y) => (
                    <option key={y.id} value={y.id}>{y.name}</option>
                  ))}
                </Select>
                {can('sections.manage') && classes.data.items.length > 0 && (
                  <Button onClick={() => show({ kind: 'section' })}>{t('addSection')}</Button>
                )}
              </div>
            }
            head={[t('class'), t('enrolled')]}
            empty={t('noSections')}
            rows={(sections.data?.items ?? []).map((s) => (
              <tr key={s.id} className="border-b border-line last:border-0">
                <td className="px-2 py-2">{s.class.name} {s.name}</td>
                <td className="px-2 py-2">{t('seatCount', { enrolled: s.enrolled, capacity: s.capacity })}</td>
              </tr>
            ))}
          />
        )}
      </div>

      <Dialog title={title} open={open !== null} onClose={() => setOpen(null)}>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit(new FormData(e.currentTarget));
          }}
        >
          {open?.kind === 'year' && (
            <>
              <Field label={t('name')} name="name" required />
              <Field label={t('startsOn')} name="startsOn" type="date" required />
              <Field label={t('endsOn')} name="endsOn" type="date" required />
            </>
          )}
          {open?.kind === 'class' && (
            <>
              <Field label={t('name')} name="name" required />
              <Field label={t('level')} name="level" type="number" required />
              <Select label={t('stage')} name="stage">
                {classStages.map((s) => (
                  <option key={s} value={s}>{t(s)}</option>
                ))}
              </Select>
            </>
          )}
          {open?.kind === 'section' && (
            <>
              <Select label={t('class')} name="classId">
                {classes.data.items.map((k) => (
                  <option key={k.id} value={k.id}>{k.name}</option>
                ))}
              </Select>
              <Field label={t('name')} name="name" required />
              <Field label={t('seats')} name="capacity" type="number" min={1} required />
            </>
          )}
          {open?.kind === 'transition' && <p className="text-sm">{t('confirmBody')}</p>}
          <FormError error={save.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(null)}>{c('cancel')}</Button>
            <Button type="submit" disabled={save.isPending}>{open?.kind === 'transition' ? t(`to_${open.to}`) : c('save')}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
