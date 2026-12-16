'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { inviteUserSchema, type Page } from '@erp/contracts';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/me';

interface UserRow {
  id: string;
  loginIdentifier: string;
  status: 'INVITED' | 'ACTIVE' | 'LOCKED' | 'DISABLED';
  person: { firstName: string; lastName: string | null };
  roles: { id: string; status: 'PENDING' | 'ACTIVE'; role: { key: string; name: string } }[];
}
const nameOf = (u: UserRow) => [u.person.firstName, u.person.lastName].filter(Boolean).join(' ');
const formSchema = inviteUserSchema.extend({
  lastName: z
    .string()
    .trim()
    .max(100)
    .transform((v) => v || undefined),
});

export default function UsersPage() {
  const t = useTranslations('users');
  const qc = useQueryClient();
  const me = useMe();
  const can = (p: string) => me.data?.permissions.includes(p) ?? false;
  const [inviting, setInviting] = useState(false);
  const [changing, setChanging] = useState<UserRow | null>(null);
  const [granting, setGranting] = useState<UserRow | null>(null);
  const users = useInfiniteQuery({
    queryKey: ['users'],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => api<Page<UserRow>>(`/users${pageParam ? `?cursor=${pageParam}` : ''}`),
    getNextPageParam: (last) => last.nextCursor,
  });
  const roles = useQuery({
    queryKey: ['roles'],
    enabled: granting !== null,
    queryFn: () => api<Page<{ key: string; name: string }>>('/roles'),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['users'] });

  const form = useForm({
    resolver: zodResolver(formSchema),
    defaultValues: { email: '', firstName: '', lastName: '' },
  });
  const invite = useMutation({
    mutationFn: (body: z.output<typeof formSchema>) => api('/users', { method: 'POST', body }),
    onSuccess: async () => {
      setInviting(false);
      form.reset();
      await refresh();
    },
  });
  const transition = useMutation({
    mutationFn: (v: { user: UserRow; reason: string }) =>
      api(`/users/${v.user.id}/transitions`, {
        method: 'POST',
        body: { to: v.user.status === 'DISABLED' ? 'ACTIVE' : 'DISABLED', reason: v.reason },
      }),
    onSuccess: async () => {
      setChanging(null);
      await refresh();
    },
  });
  const grant = useMutation({
    mutationFn: (v: { userId: string; roleKey: string }) =>
      api(`/users/${v.userId}/roles`, { method: 'POST', body: { roleKey: v.roleKey } }),
    onSuccess: async () => {
      setGranting(null);
      await refresh();
    },
  });
  const grantAction = useMutation({
    mutationFn: (v: { id: string; action: 'approve' | 'revoke' }) =>
      v.action === 'approve'
        ? api(`/user-roles/${v.id}/approve`, { method: 'POST' })
        : api(`/user-roles/${v.id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });

  if (users.error) return <LoadError error={users.error} retry={() => void users.refetch()} />;
  if (!users.data) return <Loading />;
  const rows = users.data.pages.flatMap((p) => p.items);
  const columns = ['name', 'signInId', 'roles', 'status', 'actions'] as const;
  return (
    <>
      <PageTitle action={can('users.manage') && <Button onClick={() => setInviting(true)}>{t('invite')}</Button>}>
        {t('title')}
      </PageTitle>
      <FormError error={grantAction.error} />
      <Panel className="overflow-x-auto !p-0">
        {rows.length === 0 ? (
          <p className="p-6 text-sm text-ink-soft">{t('empty')}</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line">
              <tr>
                {columns.map((k) => (
                  <th key={k} scope="col" className="px-4 py-3 font-semibold">{t(k)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((u) => (
                <tr key={u.id} className="border-b border-line last:border-0">
                  <td className="px-4 py-3">{nameOf(u)}</td>
                  <td className="px-4 py-3">{u.loginIdentifier}</td>
                  <td className="px-4 py-3">
                    {u.roles.length === 0 && <span className="text-ink-soft">{t('noRoles')}</span>}
                    <ul className="flex flex-col items-start gap-1">
                      {u.roles.map((g) => (
                        <li key={g.id} className="flex flex-wrap items-center gap-2">
                          <span>{g.role.name}</span>
                          {g.status === 'PENDING' && (
                            <span className="rounded-control bg-bell px-1.5 text-xs text-ink">{t('pending')}</span>
                          )}
                          {can('roles.assign') && g.status === 'PENDING' && (
                            <button type="button" className="text-board underline" onClick={() => grantAction.mutate({ id: g.id, action: 'approve' })}>
                              {t('approve', { role: g.role.name })}
                            </button>
                          )}
                          {can('roles.assign') && (
                            <button type="button" className="text-alarm underline" onClick={() => grantAction.mutate({ id: g.id, action: 'revoke' })}>
                              {t('removeRole', { role: g.role.name })}
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </td>
                  <td className="px-4 py-3">{t(u.status)}</td>
                  <td className="px-4 py-3">
                    <div className="flex gap-2">
                      {can('roles.assign') && u.id !== me.data?.id && (
                        <Button variant="secondary" onClick={() => setGranting(u)}>{t('addRole')}</Button>
                      )}
                      {can('users.manage') && u.status !== 'INVITED' && (
                        <Button variant="secondary" onClick={() => setChanging(u)}>
                          {t(u.status === 'DISABLED' ? 'enable' : 'disable')}
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
      {users.hasNextPage && (
        <Button variant="secondary" className="mt-4" onClick={() => void users.fetchNextPage()}>{t('loadMore')}</Button>
      )}

      <Dialog title={t('invite')} open={inviting} onClose={() => setInviting(false)}>
        <form className="flex flex-col gap-4" noValidate onSubmit={form.handleSubmit((v) => invite.mutate(v))}>
          <Field label={t('email')} type="email" error={form.formState.errors.email?.message} {...form.register('email')} />
          <Field label={t('firstName')} error={form.formState.errors.firstName?.message} {...form.register('firstName')} />
          <Field label={t('lastName')} {...form.register('lastName')} />
          <FormError error={invite.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setInviting(false)}>{t('cancel')}</Button>
            <Button type="submit" disabled={invite.isPending}>{t('send')}</Button>
          </div>
        </form>
      </Dialog>
      <Dialog
        title={changing ? t(changing.status === 'DISABLED' ? 'enableTitle' : 'disableTitle', { name: nameOf(changing) }) : ''}
        open={changing !== null}
        onClose={() => setChanging(null)}
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (changing) transition.mutate({ user: changing, reason: String(new FormData(e.currentTarget).get('reason')) });
          }}
        >
          <Field label={t('reason')} name="reason" required minLength={3} />
          <FormError error={transition.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setChanging(null)}>{t('cancel')}</Button>
            <Button type="submit" disabled={transition.isPending}>{t('confirm')}</Button>
          </div>
        </form>
      </Dialog>
      <Dialog
        title={granting ? t('addRoleTitle', { name: nameOf(granting) }) : ''}
        open={granting !== null}
        onClose={() => setGranting(null)}
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (granting) grant.mutate({ userId: granting.id, roleKey: String(new FormData(e.currentTarget).get('roleKey')) });
          }}
        >
          <Select label={t('role')} name="roleKey" required>
            {roles.data?.items.map((r) => (
              <option key={r.key} value={r.key}>{r.name}</option>
            ))}
          </Select>
          <FormError error={grant.error ?? roles.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setGranting(null)}>{t('cancel')}</Button>
            <Button type="submit" disabled={grant.isPending || !roles.data}>{t('confirm')}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
