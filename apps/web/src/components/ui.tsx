'use client';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type Ref, type SelectHTMLAttributes } from 'react';
import { ApiError } from '@/lib/api';

type Variant = 'primary' | 'secondary' | 'danger';
const variants: Record<Variant, string> = {
  primary: 'bg-board text-white hover:bg-board-strong',
  secondary: 'bg-paper text-ink border border-line hover:bg-ground',
  danger: 'bg-alarm text-white hover:opacity-90',
};

export function Button({ variant = 'primary', className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      className={`min-h-10 rounded-control px-4 text-sm font-semibold disabled:opacity-50 ${variants[variant]} ${className}`}
      {...props}
    />
  );
}

const control = 'min-h-10 w-full rounded-control border border-[#8495a6] bg-paper px-3 text-base';

export function Field({ label, error, ref, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string; error?: string | undefined; ref?: Ref<HTMLInputElement> }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-semibold">{label}</label>
      <input id={id} ref={ref} className={control} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-e` : undefined} {...props} />
      {error && <p id={`${id}-e`} className="text-sm text-alarm">{error}</p>}
    </div>
  );
}

export function Select({ label, children, ...props }: SelectHTMLAttributes<HTMLSelectElement> & { label: string }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-semibold">{label}</label>
      <select id={id} className={control} {...props}>{children}</select>
    </div>
  );
}

export function FormError({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p role="alert" className="rounded-control border border-alarm bg-paper px-3 py-2 text-sm text-alarm">
      {error instanceof Error ? error.message : String(error)}
    </p>
  );
}

export function Panel({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-panel border border-line bg-paper p-6 ${className}`}>{children}</section>;
}

export function PageTitle({ children, action, help }: { children: ReactNode; action?: ReactNode; help?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-[22px] font-semibold leading-tight">{children}</h1>
        {help && <p className="mt-1 max-w-[70ch] text-sm text-ink-soft">{help}</p>}
      </div>
      {action}
    </header>
  );
}

export function Loading() {
  const t = useTranslations('app');
  return (
    <div role="progressbar" aria-busy="true" aria-label={t('loading')} className="flex flex-col gap-3">
      {[0, 1, 2].map((i) => <div key={i} className="h-10 animate-pulse rounded-control bg-line/60" />)}
    </div>
  );
}

export function LoadError({ error, retry }: { error: unknown; retry: () => void }) {
  const t = useTranslations('states');
  if (error instanceof ApiError && error.status === 403) {
    return (
      <Panel>
        <h2 className="font-semibold">{t('noPermissionTitle')}</h2>
        <p className="mt-2 text-sm text-ink-soft">{t('noPermissionBody')}</p>
      </Panel>
    );
  }
  return (
    <Panel>
      <h2 className="font-semibold">{t('errorTitle')}</h2>
      <p className="mt-2 text-sm">{error instanceof Error ? error.message : String(error)}</p>
      {error instanceof ApiError && error.requestId && <p className="mt-1 text-xs text-ink-soft">{t('reference', { id: error.requestId })}</p>}
      <Button variant="secondary" className="mt-4" onClick={retry}>{t('retry')}</Button>
    </Panel>
  );
}

export function Dialog({ title, open, onClose, children }: { title: string; open: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (open && d && !d.open) d.showModal();
  }, [open]);
  if (!open) return null;
  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby={id} className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-panel border border-line bg-paper p-6 text-ink backdrop:bg-ink/40">
      <h2 id={id} className="mb-4 text-lg font-semibold">{title}</h2>
      {children}
    </dialog>
  );
}
