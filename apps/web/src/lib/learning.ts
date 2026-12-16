'use client';
import type { AcademicYearView, Page } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from './api';
import { useMe } from './me';

export const list = <T,>(path: string) => () => api<Page<T>>(path);

export function useCan() {
  const me = useMe();
  return (p: string) => me.data?.permissions.includes(p) ?? false;
}

/** The academic years, with one selected: the running year if there is one, otherwise the newest. */
export function useYear(enabled = true) {
  const [chosen, setYearId] = useState('');
  const years = useQuery({ queryKey: ['academic-years'], enabled, queryFn: () => api<Page<AcademicYearView>>('/academic-years') });
  const items = years.data?.items ?? [];
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const yearId = chosen || (items.find((y) => y.status === 'ACTIVE') ?? items.find((y) => y.startsOn <= today && y.endsOn >= today) ?? items[0])?.id || '';
  return { years, items, yearId, setYearId };
}

/** A write to the API that refreshes what is on screen when it succeeds. */
export function useSend(onDone?: () => void) {
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: (v: { path: string; method?: string; body?: unknown }) => api<unknown>(v.path, { method: v.method ?? 'POST', body: v.body ?? {} }),
    onSuccess: () => qc.invalidateQueries(),
  });
  // onDone usually closes a dialog, so it belongs to this one request: after reset() (which opening
  // another dialog calls) an earlier request that finishes late must not close the new dialog.
  return { ...m, mutate: (v: Parameters<typeof m.mutate>[0]) => m.mutate(v, { onSuccess: () => onDone?.() }) };
}

export const dateTime = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
/** <input type="datetime-local"> has no zone; the school's clock is Indian Standard Time. */
export const inIndia = (local: string) => `${local}:00+05:30`;
