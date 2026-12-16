'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import QRCode from 'qrcode';
import { Button, Field, FormError, LoadError, Loading } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/me';

export default function SetupMfaPage() {
  const t = useTranslations('auth');
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const setup = useQuery({
    queryKey: ['mfa-setup'],
    enabled: me.isSuccess,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const r = await api<{ secret: string; uri: string }>('/auth/mfa/setup', { method: 'POST' });
      return { ...r, qr: await QRCode.toDataURL(r.uri, { margin: 1, width: 176 }) };
    },
  });
  const confirm = useMutation({
    mutationFn: (code: string) =>
      api<{ recoveryCodes: string[] }>('/auth/mfa/confirm', { method: 'POST', body: { code } }),
  });

  if (me.error || setup.error) {
    return <LoadError error={me.error ?? setup.error} retry={() => router.replace('/login')} />;
  }
  if (confirm.data) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-[22px] font-semibold">{t('recoveryTitle')}</h1>
        <p className="text-sm text-ink-soft">{t('recoveryHelp')}</p>
        <ul data-testid="recovery-codes" className="grid grid-cols-2 gap-2 rounded-control bg-ground p-3 text-sm">
          {confirm.data.recoveryCodes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <Button
          onClick={() => {
            qc.clear();
            router.replace('/app');
          }}
        >
          {t('recoverySaved')}
        </Button>
      </div>
    );
  }
  if (!setup.data) return <Loading />;
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        confirm.mutate(String(new FormData(e.currentTarget).get('code')).trim());
      }}
    >
      <h1 className="text-[22px] font-semibold">{t('setupTitle')}</h1>
      <p className="text-sm text-ink-soft">{t('setupHelp')}</p>
      <img src={setup.data.qr} alt={t('qrAlt')} width={176} height={176} className="self-center" />
      <div>
        <div className="text-sm font-semibold">{t('setupKey')}</div>
        <code data-testid="totp-secret" className="break-all text-sm">{setup.data.secret}</code>
      </div>
      <Field label={t('code')} name="code" inputMode="numeric" autoComplete="one-time-code" required />
      <FormError error={confirm.error} />
      <Button type="submit" disabled={confirm.isPending}>{t('turnOn')}</Button>
    </form>
  );
}
