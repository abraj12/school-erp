'use client';
import type { ReactNode } from 'react';
import { Panel } from './ui';

export function TablePanel({ title, action, head, empty, rows }: { title: string; action?: ReactNode; head: string[]; empty: string; rows: { key: string; cells: ReactNode[] }[] }) {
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
              <tr>{head.map((h) => <th key={h} scope="col" className="px-2 py-2 font-semibold">{h}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="border-b border-line last:border-0">
                  {r.cells.map((cell, i) => <td key={i} className="px-2 py-2">{cell}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
