'use client';
import { useTranslations } from 'next-intl';
import { useId, useState, type ReactNode } from 'react';
import { Button, Dialog, Field, FormError, Select } from '@/components/ui';
import { useSend } from '@/lib/learning';

export type Values = Record<string, string>;
export interface FieldSpec {
  name: string;
  label: string;
  type?: 'text' | 'number' | 'date' | 'month' | 'time' | 'datetime-local' | 'textarea' | 'checkbox';
  options?: { value: string; label: string }[];
  optional?: boolean;
  value?: string;
}
export interface FormSpec {
  title: string;
  fields: FieldSpec[];
  path: string;
  /** For a form whose address depends on what was chosen in it. */
  pathOf?: (v: Values) => string;
  method?: 'POST' | 'PUT' | 'PATCH';
  body: (v: Values) => unknown;
  submit?: string;
}

/** Rupees as typed into a form, in paise as the API wants them. */
export const paiseOf = (rupees: string) => Math.round(Number(rupees || 0) * 100);
export const opts = (items: readonly { id: string; name: string }[]) => items.map((x) => ({ value: x.id, label: x.name }));

function TextArea({ label, name, required }: { label: string; name: string; required: boolean }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-semibold">{label}</label>
      <textarea id={id} name={name} required={required} rows={4} className="rounded-control border border-[#8495a6] bg-paper px-3 py-2 text-base" />
    </div>
  );
}

/**
 * One dialog for every "fill in a few fields and save" action on a page. `show(spec)` opens it;
 * `act` performs one-click actions and shares the same error display.
 */
export function useForms() {
  const c = useTranslations('common');
  const [spec, setSpec] = useState<FormSpec | null>(null);
  const save = useSend(() => setSpec(null));
  const act = useSend();
  const show = (next: FormSpec) => {
    save.reset();
    act.reset();
    setSpec(next);
  };
  const ui: ReactNode = (
    <>
      {!spec && act.error && <div className="mt-4"><FormError error={act.error} /></div>}
      <Dialog title={spec?.title ?? ''} open={spec !== null} onClose={() => setSpec(null)}>
        {spec && (
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              const values: Values = Object.fromEntries(spec.fields.map((f) => [f.name, String(form.get(f.name) ?? '')]));
              save.mutate({ path: spec.pathOf ? spec.pathOf(values) : spec.path, method: spec.method ?? 'POST', body: spec.body(values) });
            }}
          >
            {spec.fields.map((f) =>
              f.options ? (
                <Select key={f.name} label={f.label} name={f.name} defaultValue={f.value}>
                  {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
              ) : f.type === 'textarea' ? (
                <TextArea key={f.name} label={f.label} name={f.name} required={!f.optional} />
              ) : f.type === 'checkbox' ? (
                <label key={f.name} className="flex min-h-10 items-center gap-2 text-sm">
                  <input type="checkbox" name={f.name} className="size-5 accent-board" defaultChecked={f.value === 'on'} />
                  {f.label}
                </label>
              ) : (
                <Field key={f.name} label={f.label} name={f.name} type={f.type ?? 'text'} required={!f.optional} defaultValue={f.value} {...(f.type === 'number' ? { min: 0, step: 'any' } : {})} />
              ),
            )}
            <FormError error={save.error} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setSpec(null)}>{c('cancel')}</Button>
              <Button type="submit" disabled={save.isPending}>{spec.submit ?? c('save')}</Button>
            </div>
          </form>
        )}
      </Dialog>
    </>
  );
  return { show, ui, act: (path: string, body: unknown = {}, method = 'POST') => act.mutate({ path, method, body }) };
}
