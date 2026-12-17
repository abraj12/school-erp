import { z } from 'zod';

/** Reading what a person typed into a spreadsheet cell. Each returns null when it cannot be read. */

export function readDate(text: string): string | null {
  let y: number, m: number, d: number;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  // Day first, as dates are written in India.
  const local = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text);
  if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (local) [y, m, d] = [Number(local[3]), Number(local[2]), Number(local[1])];
  else return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (y < 1900 || date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10);
}

export function readPhone(text: string): string | null {
  const compact = text.replace(/[\s().-]/g, '');
  if (/^[6-9]\d{9}$/.test(compact)) return `+91${compact}`;
  if (/^0[6-9]\d{9}$/.test(compact)) return `+91${compact.slice(1)}`;
  if (/^91[6-9]\d{9}$/.test(compact)) return `+${compact}`;
  if (/^\+[1-9]\d{7,14}$/.test(compact)) return compact;
  return null;
}

const email = z.email();
export const readEmail = (text: string): string | null => (email.safeParse(text).success ? text.toLowerCase() : null);

/** Matches a cell against a fixed list of words, ignoring case, spaces, dashes and underscores. */
export function readChoice<T extends string>(text: string, choices: Record<string, T>): T | null {
  return choices[text.toLowerCase().replace(/[\s_-]/g, '')] ?? null;
}
