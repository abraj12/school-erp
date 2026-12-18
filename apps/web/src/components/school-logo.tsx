'use client';
import type { StudentPhotoView } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { upload } from '@/components/documents';
import { Button, Field, FormError, LoadError, Loading, Panel } from '@/components/ui';
import { api } from '@/lib/api';

const TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/** The school's logo. A new one is checked for viruses first, and the old one stays on show until then. */
export function SchoolLogoPanel({ canManage, hasProfile }: { canManage: boolean; hasProfile: boolean }) {
  const t = useTranslations('logo');
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['school-logo'],
    queryFn: () => api<StudentPhotoView>('/school-profile/logo'),
    refetchInterval: (x) => (x.state.data?.pending === 'PENDING' ? 3000 : false),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['school-logo'] });
  const add = useMutation({
    mutationFn: async (file: File) => {
      if (!TYPES.includes(file.type)) throw new Error(t('wrongType'));
      const fileId = await upload(file, 'CONFIDENTIAL', t('uploadFailed'));
      await api('/school-profile/logo', { method: 'PUT', body: { fileId } });
    },
    onSuccess: refresh,
  });
  const remove = useMutation({ mutationFn: () => api('/school-profile/logo', { method: 'DELETE' }), onSuccess: refresh });
  if (q.error) return <LoadError error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <Panel>
      <h2 className="text-lg font-semibold">{t('title')}</h2>
      <div className="mt-3 flex flex-wrap items-start gap-6">
        {q.data.fileId
          ? <img src={`/api/v1/school-profile/logo/image?v=${q.data.fileId}`} alt={t('alt')} width={160} height={160} className="rounded-control border border-line" />
          : <p className="text-sm text-ink-soft">{t('none')}</p>}
        <div className="flex flex-col gap-3 text-sm">
          {q.data.pending === 'PENDING' && <p role="status">{t('checking')}</p>}
          {q.data.pending && q.data.pending !== 'PENDING' && <p role="alert" className="text-alarm">{t('rejected')}</p>}
          {canManage && hasProfile && (
            <Field label={q.data.fileId ? t('replace') : t('add')} name="logo" type="file" accept={TYPES.join(',')} disabled={add.isPending}
              onChange={(e) => { const file = e.target.files?.[0]; if (file) add.mutate(file); e.target.value = ''; }} />
          )}
          {canManage && !hasProfile && <p className="text-ink-soft">{t('profileFirst')}</p>}
          {add.isPending && <p role="status">{t('uploading')}</p>}
          {canManage && q.data.fileId && <div><Button variant="secondary" disabled={remove.isPending} onClick={() => remove.mutate()}>{t('remove')}</Button></div>}
          <FormError error={add.error ?? remove.error} />
        </div>
      </div>
    </Panel>
  );
}
