import type { MobileBootstrap, SyncResult } from '@erp/contracts';
import { NetworkError, SessionRevokedError, type BootstrapTransport, type QueuedOp, type Transport } from '@erp/mobile-sync';
import { API_URL } from './config';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

async function call<T>(path: string, o: { method?: string; body?: unknown; token?: string | null } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: o.method ?? 'GET',
      headers: { 'content-type': 'application/json', ...(o.token ? { authorization: `Bearer ${o.token}` } : {}) },
      ...(o.body === undefined ? {} : { body: JSON.stringify(o.body) }),
    });
  } catch {
    throw new NetworkError();
  }
  if (res.status === 401 && o.token) throw new SessionRevokedError();
  if (res.status === 204) return undefined as T;
  const json = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } } & T;
  if (!res.ok) throw new ApiError(res.status, json.error?.code ?? 'ERROR', json.error?.message ?? 'Something went wrong. Try again.');
  return json;
}

export type SignIn = { status: 'SIGNED_IN'; token: string } | { status: 'MFA_REQUIRED'; challengeToken: string };

export const api = {
  minimumVersion: () => call<{ minimumVersion: string }>('/mobile/min-version').then((r) => r.minimumVersion),
  login: (identifier: string, password: string) => call<SignIn>('/auth/login', { method: 'POST', body: { identifier, password, client: 'mobile' } }),
  verifyMfa: (challengeToken: string, code: string) => call<SignIn>('/auth/mfa/verify', { method: 'POST', body: { challengeToken, code, client: 'mobile' } }),
  logout: (token: string) => call<void>('/auth/logout', { method: 'POST', token }),
  registerDevice: (token: string, body: { label: string; platform: 'android' | 'ios'; pushToken: string }) => call<{ id: string }>('/devices', { method: 'POST', body, token }),
  /** The same calls the engine makes, with the signed-in person's token. */
  transport(token: string): Transport & BootstrapTransport {
    return {
      send: async (ops: Pick<QueuedOp, 'clientUuid' | 'type' | 'payload' | 'occurredAt'>[]) => (await call<{ results: SyncResult[] }>('/sync/operations', { method: 'POST', body: { operations: ops }, token })).results,
      fetchBootstrap: () => call<MobileBootstrap>('/mobile/bootstrap', { token }),
    };
  },
  /** Online-only jobs for the driver. */
  startTrip: (token: string, id: string) => call<{ id: string }>(`/me/trips/${id}/start`, { method: 'POST', token }),
  endTrip: (token: string, id: string, busChecked: boolean) => call<{ id: string }>(`/me/trips/${id}/end`, { method: 'POST', body: { busChecked }, token }),
};
