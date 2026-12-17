'use client';
import type { AcademicYearView, ImportResult, Page } from '@erp/contracts';
import { staffImportColumns, studentImportColumns } from '@erp/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { TablePanel } from '@/components/table';
import { Button, FormError, LoadError, Loading, PageTitle, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { list, useYear } from '@/lib/learning';

type Kind = 'students' | 'staff';
type Row = { row: number; values: Record<string, string> };
type Column = { key: string; heading: string; required: boolean };
const COLUMNS: Record<Kind, readonly Column[]> = { students: studentImportColumns, staff: staffImportColumns };

const normal = (heading: string) => heading.trim().toLowerCase().replace(/\s+/g, ' ');
const text = (value: unknown) => (value === null || value === undefined ? '' : value instanceof Date ? value.toISOString().slice(0, 10) : String(value).trim());

/** Reads the first sheet of the workbook. Columns are found by their heading, so their order does not matter. */
async function readRows(file: File, columns: readonly Column[]): Promise<{ rows: Row[] } | { missing: string[] }> {
  const { readSheet } = await import('read-excel-file/browser');
  const data = await readSheet(file);
  const headings = (data[0] ?? []).map((h) => normal(text(h)));
  const at = new Map(columns.map((c) => [c.key, headings.indexOf(normal(c.heading))]));
  const missing = columns.filter((c) => c.required && at.get(c.key) === -1).map((c) => c.heading);
  if (missing.length) return { missing };
  const rows: Row[] = [];
  for (const [i, cells] of data.entries()) {
    if (i === 0) continue;
    const values = Object.fromEntries(columns.map((c) => [c.key, at.get(c.key) === -1 ? '' : text(cells[at.get(c.key)!])]));
    if (Object.values(values).some(Boolean)) rows.push({ row: i + 1, values });
  }
  return { rows };
}

function Importer({ kind, academicYearId }: { kind: Kind; academicYearId: string }) {
  const t = useTranslations('dataImport');
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [fileName, setFileName] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const columns = COLUMNS[kind];

  const send = async (toSend: Row[], commit: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<ImportResult>(`/imports/${kind}`, { method: 'POST', body: { commit, rows: toSend, ...(kind === 'students' ? { academicYearId } : {}) } });
      setResult(res);
      if (res.committed) await qc.invalidateQueries();
    } catch (e) {
      setResult(null);
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const choose = async (file: File) => {
    setResult(null);
    setRows(null);
    setError(null);
    setFileName(file.name);
    let read;
    try {
      read = await readRows(file, columns);
    } catch {
      return setError(new Error(t('unreadable')));
    }
    if ('missing' in read) return setError(new Error(t('missingColumns', { columns: read.missing.join(', ') })));
    if (read.rows.length === 0) return setError(new Error(t('noRows')));
    setRows(read.rows);
    await send(read.rows, false);
  };
  const heading = (key: string) => columns.find((c) => c.key === key)?.heading ?? key;

  return (
    <>
      <Panel>
        <h2 className="text-lg font-semibold">{t(`${kind}Title`)}</h2>
        <ol className="mt-3 max-w-[70ch] list-decimal space-y-2 pl-5 text-sm">
          <li>{t('step1')}</li>
          <li>{t(`${kind}Step2`)}</li>
          <li>{t('step3')}</li>
        </ol>
        <div className="mt-4 flex flex-wrap gap-2">
          <a className="inline-flex min-h-10 items-center rounded-control border border-line bg-paper px-4 text-sm font-semibold hover:bg-ground" href={`/templates/${kind}-template.xlsx`} download>{t('template')}</a>
          <Button disabled={busy} onClick={() => input.current?.click()}>{t('choose')}</Button>
          <input
            ref={input} type="file" hidden aria-label={t('choose')} data-testid={`${kind}-file`}
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void choose(file);
            }}
          />
        </div>
        {fileName && <p className="mt-3 text-sm text-ink-soft">{fileName}</p>}
        {busy && <p role="status" className="mt-3 text-sm">{t('working')}</p>}
        {error ? <div className="mt-3"><FormError error={error} /></div> : null}
        {!busy && result && result.problems.length === 0 && !result.committed && rows && (
          <div className="mt-4">
            <p role="status" className="text-sm">{t(`${kind}Ready`, { count: result.toAdd })} {result.alreadyHere > 0 && t('alreadyHere', { count: result.alreadyHere })}</p>
            {result.toAdd > 0 && <Button className="mt-3" onClick={() => void send(rows, true)}>{t(`${kind}Import`, { count: result.toAdd })}</Button>}
          </div>
        )}
        {!busy && result?.committed && (
          <p role="status" className="mt-4 text-sm font-semibold">{t(`${kind}Done`, { count: result.toAdd })} {result.alreadyHere > 0 && t('alreadyHere', { count: result.alreadyHere })}</p>
        )}
      </Panel>
      {!busy && result && result.problems.length > 0 && (
        <TablePanel
          title={t('problems', { count: result.problems.length })}
          head={[t('row'), t('column'), t('problem')]}
          empty=""
          rows={result.problems.map((p, i) => ({ key: String(i), cells: [p.row, heading(p.column), p.message] }))}
        />
      )}
    </>
  );
}

export default function ImportPage() {
  const t = useTranslations('dataImport');
  const [kind, setKind] = useState<Kind>('students');
  const { yearId, setYearId } = useYear();
  const years = useQuery({ queryKey: ['academic-years'], queryFn: list<AcademicYearView>('/academic-years') as () => Promise<Page<AcademicYearView>> });
  if (years.error) return <LoadError error={years.error} retry={() => void years.refetch()} />;
  if (!years.data) return <Loading />;
  const open = years.data.items.filter((y) => y.status !== 'CLOSED');
  const year = open.find((y) => y.id === yearId) ?? open[0];
  return (
    <>
      <PageTitle help={t('help')}>{t('title')}</PageTitle>
      <div className="flex flex-col gap-6">
        <div className="grid max-w-xl gap-3 md:grid-cols-2">
          <Select label={t('what')} value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
            <option value="students">{t('students')}</option>
            <option value="staff">{t('staff')}</option>
          </Select>
          {kind === 'students' && open.length > 0 && (
            <Select label={t('year')} value={year!.id} onChange={(e) => setYearId(e.target.value)}>
              {open.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
            </Select>
          )}
        </div>
        {kind === 'students' && !year ? (
          <Panel><p className="text-sm text-ink-soft">{t('noYear')}</p></Panel>
        ) : (
          // A new key for a new kind or year: a check made against last year's classes must not be importable into this one.
          <Importer key={kind === 'students' ? `students:${year!.id}` : 'staff'} kind={kind} academicYearId={year?.id ?? ''} />
        )}
      </div>
    </>
  );
}
