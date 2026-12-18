'use client';
import type { StudentPhotoView } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { upload } from '@/components/documents';
import { Button, Dialog, Field, FormError, LoadError, Loading, Panel } from '@/components/ui';
import { api } from '@/lib/api';

const TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export function StudentPhoto({ studentId, name, canManage, base = '/students' }: { studentId: string; name: string; canManage: boolean; base?: '/students' | '/employees' }) {
  const t = useTranslations('photo');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const [open, setOpen] = useState<'add' | 'remove' | null>(null);
  const path = `${base}/${studentId}/photo`;
  const key = ['photo', base, studentId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api<StudentPhotoView>(path),
    // The virus check runs in the background, so keep looking until it has an answer.
    refetchInterval: (x) => (x.state.data?.pending === 'PENDING' ? 3000 : false),
  });
  const done = async () => {
    setOpen(null);
    await qc.invalidateQueries({ queryKey: key });
  };
  const add = useMutation({
    mutationFn: async (f: FormData) => {
      const file = f.get('file');
      if (!(file instanceof File) || !TYPES.includes(file.type)) throw new Error(t('wrongType'));
      const fileId = await upload(file, 'CONFIDENTIAL', t('uploadFailed'));
      await api(path, { method: 'PUT', body: { fileId } });
    },
    onSuccess: done,
  });
  const remove = useMutation({ mutationFn: () => api(path, { method: 'DELETE' }), onSuccess: done });
  const show = (next: 'add' | 'remove') => {
    add.reset();
    remove.reset();
    setOpen(next);
  };

  return (
    <Panel>
      <h2 className="mb-3 text-lg font-semibold">{t('title')}</h2>
      {q.error ? (
        <LoadError error={q.error} retry={() => void q.refetch()} />
      ) : !q.data ? (
        <Loading />
      ) : (
        <div className="flex flex-wrap items-end gap-4">
          {q.data.fileId ? (
            // A private image behind the session cookie, so it cannot go through the image optimiser.
            <img src={`/api/v1${path}/image?v=${q.data.fileId}`} alt={t('of', { name })} width={128} height={160} className="rounded-control border border-line" />
          ) : (
            <p className="text-sm text-ink-soft">{t('none')}</p>
          )}
          <div className="flex flex-col items-start gap-2 text-sm">
            {q.data.pending && <p role="status" className={q.data.pending === 'PENDING' ? 'text-ink-soft' : 'text-alarm'}>{t(q.data.pending)}</p>}
            {canManage && (
              <span className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => show('add')}>{t(q.data.fileId ? 'change' : 'add')}</Button>
                {(q.data.fileId || q.data.pending) && <Button variant="secondary" onClick={() => show('remove')}>{t('remove')}</Button>}
              </span>
            )}
          </div>
        </div>
      )}
      <Dialog title={t(q.data?.fileId ? 'change' : 'add')} open={open === 'add'} onClose={() => setOpen(null)}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); add.mutate(new FormData(e.currentTarget)); }}>
          <Field label={t('file')} name="file" type="file" required accept={TYPES.join(',')} />
          <p className="text-sm text-ink-soft">{t('help')}</p>
          <FormError error={add.error} />
          {add.isPending && <p role="status" className="text-sm">{t('uploading')}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(null)}>{c('cancel')}</Button>
            <Button type="submit" disabled={add.isPending}>{t('upload')}</Button>
          </div>
        </form>
      </Dialog>
      <Dialog title={t('remove')} open={open === 'remove'} onClose={() => setOpen(null)}>
        <div className="flex flex-col gap-4">
          <p className="text-sm">{t('removeHelp', { name })}</p>
          <FormError error={remove.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(null)}>{c('cancel')}</Button>
            <Button disabled={remove.isPending} onClick={() => remove.mutate()}>{t('remove')}</Button>
          </div>
        </div>
      </Dialog>
    </Panel>
  );
}
