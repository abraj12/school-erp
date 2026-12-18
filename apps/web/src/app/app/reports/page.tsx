'use client';
import type { ReportEntry, ReportResult } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import writeExcelFile from 'write-excel-file/browser';
import { TablePanel } from '@/components/table';
import { Button, FormError, LoadError, Loading, PageTitle, Panel } from '@/components/ui';
import { api } from '@/lib/api';
import { list } from '@/lib/learning';

/** Reports the person may run. Each can be read here, taken to Excel, or printed as a PDF. */
export default function ReportsPage() {
  const t = useTranslations('reportlib');
  const [shown, setShown] = useState<ReportResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const q = useQuery({ queryKey: ['report-library'], queryFn: list<ReportEntry>('/report-library') });
  const run = async (key: string) => {
    setError(null);
    setBusy(true);
    try {
      const r = await api<ReportResult>(`/report-library/${key}`);
      setShown(r);
      return r;
    } catch (e) {
      setError(e);
      return null;
    } finally {
      setBusy(false);
    }
  };
  const excel = async (key: string) => {
    const r = await run(key);
    if (!r) return;
    const head = r.columns.map((value) => ({ value, fontWeight: 'bold' as const }));
    const body = r.rows.map((row) => row.map((value) => ({ value })));
    await writeExcelFile([head, ...body]).toFile(`${r.key.toLowerCase()}.xlsx`);
  };
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <>
      <PageTitle>{t('title')}</PageTitle>
      {q.data.items.length === 0 ? <p className="text-sm text-ink-soft">{t('none')}</p> : (
        <div className="flex flex-col gap-6">
          <TablePanel
            title={t('available')}
            head={[t('report'), t('about'), t('actions')]}
            empty=""
            rows={q.data.items.map((r) => ({ key: r.key, cells: [r.title, r.description,
              <span key="a" className="flex flex-wrap gap-2">
                <Button variant="secondary" disabled={busy} aria-label={t('showNamed', { title: r.title })} onClick={() => void run(r.key)}>{t('show')}</Button>
                <Button variant="secondary" disabled={busy} aria-label={t('excelNamed', { title: r.title })} onClick={() => void excel(r.key)}>{t('excel')}</Button>
                <a className="inline-flex min-h-10 items-center text-sm underline" href={`/api/v1/report-library/${r.key}/pdf`} download aria-label={t('pdfNamed', { title: r.title })}>{t('pdf')}</a>
              </span>,
            ] }))}
          />
          <FormError error={error} />
          {shown && (
            <Panel>
              <h2 className="text-lg font-semibold">{shown.title}</h2>
              <p className="text-sm text-ink-soft">{t('rows', { count: shown.rows.length })}</p>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead><tr>{shown.columns.map((c) => <th key={c} scope="col" className="border-b border-line py-2 pr-4 font-semibold">{c}</th>)}</tr></thead>
                  <tbody>{shown.rows.map((row, i) => <tr key={i} className="border-b border-line">{row.map((v, j) => <td key={j} className="py-2 pr-4">{v}</td>)}</tr>)}</tbody>
                </table>
              </div>
            </Panel>
          )}
        </div>
      )}
    </>
  );
}
