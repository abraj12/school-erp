'use client';
import type { AttachedFileView } from '@erp/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button, Dialog, Field, FormError, LoadError, Loading, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';

const TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

interface Item {
  id: string;
  kind: string;
  status: 'PENDING' | 'VERIFIED' | 'REJECTED';
  file: AttachedFileView | null;
}

/** Sends the bytes straight to storage with a short-lived link, and returns the id to attach to a record. */
export async function upload(file: File, classification: 'CONFIDENTIAL' | 'RESTRICTED', failed: string): Promise<string> {
  const intent = await api<{ id: string; uploadUrl: string; headers: Record<string, string> }>('/files/upload-intents', {
    method: 'POST',
    body: { name: file.name, mimeType: file.type, sizeBytes: file.size, classification },
  });
  const put = await fetch(intent.uploadUrl, { method: 'PUT', headers: intent.headers, body: file }).catch(() => null);
  if (!put?.ok) throw new Error(failed);
  await api(`/files/${intent.id}/complete`, { method: 'POST' });
  return intent.id;
}

export function DocumentsPanel({ path, decisionPath, kinds, classification, canManage }: {
  /** List and create endpoint of the owning record. */
  path: string;
  decisionPath: (id: string) => string;
  /** A fixed list to choose from; without it the kind is typed in. */
  kinds?: readonly { value: string; label: string }[];
  classification: 'CONFIDENTIAL' | 'RESTRICTED';
  canManage: boolean;
}) {
  const t = useTranslations('documents');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const docs = useQuery({
    queryKey: ['documents', path],
    queryFn: () => api<{ items: Item[] }>(path),
    // The virus check runs in the background, so keep looking while anything is waiting for it.
    refetchInterval: (q) => (q.state.data?.items.some((d) => d.file?.scan === 'PENDING') ? 3000 : false),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['documents', path] });
  const add = useMutation({
    mutationFn: async (f: FormData) => {
      const file = f.get('file');
      if (!(file instanceof File) || !TYPES.includes(file.type)) throw new Error(t('wrongType'));
      const fileId = await upload(file, classification, t('uploadFailed'));
      await api(path, { method: 'POST', body: { kind: String(f.get('kind')).trim(), fileId } });
    },
    onSuccess: async () => {
      setOpen(false);
      await refresh();
    },
  });
  const act = useMutation({
    mutationFn: (v: { id: string; verified: boolean }) => api(decisionPath(v.id), { method: 'POST', body: { verified: v.verified } }),
    onSuccess: refresh,
  });
  const download = useMutation({
    mutationFn: (fileId: string) => api<{ url: string }>(`/files/${fileId}/download-url`),
    onSuccess: ({ url }) => {
      const a = document.createElement('a');
      a.href = url;
      a.download = '';
      a.click();
    },
  });
  const label = (kind: string) => kinds?.find((k) => k.value === kind)?.label ?? kind;

  return (
    <Panel>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{t('title')}</h2>
        {canManage && (
          <Button
            onClick={() => {
              add.reset();
              setOpen(true);
            }}
          >
            {t('add')}
          </Button>
        )}
      </div>
      {!open && <FormError error={act.error ?? download.error} />}
      {docs.error ? (
        <LoadError error={docs.error} retry={() => void docs.refetch()} />
      ) : !docs.data ? (
        <Loading />
      ) : docs.data.items.length === 0 ? (
        <p className="text-sm text-ink-soft">{t('none')}</p>
      ) : (
        <ul className="divide-y divide-line">
          {docs.data.items.map((d) => {
            const name = label(d.kind);
            const scan = d.file?.scan;
            return (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="font-semibold">{name}</span>
                  <span className="ml-2 text-ink-soft">{t(d.status)}</span>
                  {d.file && <span className="block break-all text-ink-soft">{d.file.name}</span>}
                  {scan && scan !== 'CLEAN' && (
                    <span role="status" className={`block ${scan === 'PENDING' ? 'text-ink-soft' : 'text-alarm'}`}>{t(`scan_${scan}`)}</span>
                  )}
                </span>
                <span className="flex flex-wrap gap-2">
                  {d.file && scan === 'CLEAN' && (
                    <Button variant="secondary" aria-label={t('downloadNamed', { name })} onClick={() => download.mutate(d.file!.id)}>{t('download')}</Button>
                  )}
                  {canManage && d.status === 'PENDING' && (
                    <>
                      {(!scan || scan === 'CLEAN') && (
                        <Button variant="secondary" aria-label={t('verifyNamed', { name })} disabled={act.isPending} onClick={() => act.mutate({ id: d.id, verified: true })}>{t('verify')}</Button>
                      )}
                      <Button variant="secondary" aria-label={t('rejectNamed', { name })} disabled={act.isPending} onClick={() => act.mutate({ id: d.id, verified: false })}>{t('reject')}</Button>
                    </>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <Dialog title={t('add')} open={open} onClose={() => setOpen(false)}>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate(new FormData(e.currentTarget));
          }}
        >
          {kinds ? (
            <Select label={t('kind')} name="kind">
              {kinds.map((k) => (
                <option key={k.value} value={k.value}>{k.label}</option>
              ))}
            </Select>
          ) : (
            <Field label={t('kind')} name="kind" required maxLength={100} />
          )}
          <Field label={t('file')} name="file" type="file" required accept={TYPES.join(',')} />
          <p className="text-sm text-ink-soft">{t('help')}</p>
          <FormError error={add.error} />
          {add.isPending && <p role="status" className="text-sm">{t('uploading')}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)}>{c('cancel')}</Button>
            <Button type="submit" disabled={add.isPending}>{t('upload')}</Button>
          </div>
        </form>
      </Dialog>
    </Panel>
  );
}
