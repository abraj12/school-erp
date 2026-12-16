import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

export default function AuthLayout({ children }: { children: ReactNode }) {
  const t = useTranslations('app');
  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-md overflow-hidden rounded-panel border border-line bg-paper">
        <div className="bg-board px-8 py-5 text-lg font-semibold text-white">{t('name')}</div>
        <div className="p-8">{children}</div>
      </div>
    </main>
  );
}
