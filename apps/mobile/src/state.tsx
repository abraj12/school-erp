import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';
import * as LocalAuthentication from 'expo-local-authentication';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState, Platform } from 'react-native';
import type { MobileBootstrap } from '@erp/contracts';
import { backoffMs, isSupportedVersion, SyncEngine, type QueuedOp } from '@erp/mobile-sync';
import { api, ApiError } from './api';
import { APP_VERSION } from './config';
import { EncryptionUnavailable, SqliteOutbox } from './sqlite-outbox';

const TOKEN = 'session-token';
const LOCK = 'biometric-lock';
/** Away from the app longer than this and the lock asks again. */
const RELOCK_AFTER_MS = 30_000;

export type Phase = 'starting' | 'upgrade' | 'unsafe' | 'signedOut' | 'locked' | 'ready';

interface AppValue {
  phase: Phase;
  data: MobileBootstrap | null;
  fetchedAt: string | undefined;
  counts: { pending: number; needsAttention: number };
  attention: QueuedOp[];
  syncing: boolean;
  offline: boolean;
  biometricLock: boolean;
  signIn(identifier: string, password: string): Promise<{ challengeToken?: string }>;
  verifyMfa(challengeToken: string, code: string): Promise<void>;
  /** Returns how many unsent items there are when the person still has to agree to lose them. */
  signOut(o?: { discardUnsynced?: boolean }): Promise<{ done: boolean; unsynced: number }>;
  enqueue(type: string, payload: unknown): Promise<void>;
  syncNow(): Promise<void>;
  dismiss(clientUuid: string): Promise<void>;
  setBiometricLock(on: boolean): Promise<void>;
  unlock(): Promise<boolean>;
  /** The token, for the few jobs that need a signal (starting a trip). */
  token(): string | null;
}

const Ctx = createContext<AppValue | null>(null);
export const useApp = () => {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp outside AppProvider');
  return v;
};

export function AppProvider({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>('starting');
  const [data, setData] = useState<MobileBootstrap | null>(null);
  const [fetchedAt, setFetchedAt] = useState<string>();
  const [counts, setCounts] = useState({ pending: 0, needsAttention: 0 });
  const [attention, setAttention] = useState<QueuedOp[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [offline, setOffline] = useState(false);
  const [biometricLock, setLock] = useState(false);
  const token = useRef<string | null>(null);
  const engine = useRef<SyncEngine | null>(null);
  const store = useRef<SqliteOutbox | null>(null);
  const attempt = useRef(0);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshView = useCallback(async () => {
    const e = engine.current;
    if (!e) return;
    setCounts(await e.counts());
    setAttention(await e.needsAttention());
    const c = await e.cached();
    setData(c?.data ?? null);
    setFetchedAt(c?.fetchedAt);
  }, []);

  const open = useCallback(async () => {
    const s = await SqliteOutbox.open();
    store.current = s;
    engine.current = new SyncEngine({ store: s, newId: () => Crypto.randomUUID(), now: () => new Date() });
    await refreshView();
  }, [refreshView]);

  /** The phone has been signed out by the school, or the person signed out: nothing stays on it. */
  const wipe = useCallback(async () => {
    if (retry.current) clearTimeout(retry.current);
    await store.current?.destroy().catch(() => undefined);
    store.current = null;
    engine.current = null;
    token.current = null;
    await SecureStore.deleteItemAsync(TOKEN);
    setData(null);
    setFetchedAt(undefined);
    setCounts({ pending: 0, needsAttention: 0 });
    setAttention([]);
    setPhase('signedOut');
  }, []);

  const syncNow = useCallback(async () => {
    const e = engine.current;
    const t = token.current;
    if (!e || !t) return;
    setSyncing(true);
    try {
      const transport = api.transport(t);
      const sent = await e.flush(transport);
      if (sent.revoked) return void (await wipe());
      const got = await e.refresh(transport);
      if (got.revoked) return void (await wipe());
      const down = Boolean(sent.offline || got.offline);
      setOffline(down);
      attempt.current = down ? attempt.current + 1 : 0;
      if (retry.current) clearTimeout(retry.current);
      if (down || sent.remaining > 0) retry.current = setTimeout(() => void syncNow(), backoffMs(attempt.current));
      await refreshView();
    } finally {
      setSyncing(false);
    }
  }, [refreshView, wipe]);

  useEffect(() => {
    void (async () => {
      try {
        const minimum = await api.minimumVersion().catch(() => null);
        if (minimum && !isSupportedVersion(APP_VERSION, minimum)) return setPhase('upgrade');
        setLock((await SecureStore.getItemAsync(LOCK)) === '1');
        token.current = await SecureStore.getItemAsync(TOKEN);
        if (!token.current) return setPhase('signedOut');
        await open();
        setPhase((await SecureStore.getItemAsync(LOCK)) === '1' ? 'locked' : 'ready');
        void syncNow();
      } catch (e) {
        setPhase(e instanceof EncryptionUnavailable ? 'unsafe' : 'signedOut');
      }
    })();
    // Starts once.
  }, []);

  // The lock applies every time the app comes back after being away, not only when it starts.
  const lockOn = useRef(false);
  const leftAt = useRef<number | null>(null);
  lockOn.current = biometricLock;
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') {
        leftAt.current ??= Date.now();
        return;
      }
      const away = leftAt.current === null ? 0 : Date.now() - leftAt.current;
      leftAt.current = null;
      if (lockOn.current && away > RELOCK_AFTER_MS) setPhase((p) => (p === 'ready' ? 'locked' : p));
      void syncNow();
    });
    return () => sub.remove();
  }, [syncNow]);

  const finishSignIn = useCallback(async (t: string) => {
    token.current = t;
    await SecureStore.setItemAsync(TOKEN, t);
    await open();
    setPhase('ready');
    void syncNow();
    void registerPush(t);
  }, [open, syncNow]);

  const value = useMemo<AppValue>(() => ({
    phase, data, fetchedAt, counts, attention, syncing, offline, biometricLock,
    async signIn(identifier, password) {
      const r = await api.login(identifier, password);
      if (r.status === 'MFA_REQUIRED') return { challengeToken: r.challengeToken };
      await finishSignIn(r.token);
      return {};
    },
    async verifyMfa(challengeToken, code) {
      const r = await api.verifyMfa(challengeToken, code);
      if (r.status === 'SIGNED_IN') await finishSignIn(r.token);
    },
    async signOut(o = {}) {
      const e = engine.current;
      const out = e ? await e.signOut(o) : { done: true, unsynced: 0 };
      if (!out.done) return out;
      const t = token.current;
      if (t) await api.logout(t).catch(() => undefined);
      await wipe();
      return out;
    },
    async enqueue(type, payload) {
      await engine.current?.enqueue(type, payload);
      await refreshView();
      void syncNow();
    },
    syncNow,
    async dismiss(id) {
      await engine.current?.dismiss(id);
      await refreshView();
    },
    async setBiometricLock(on) {
      if (on) {
        const ok = (await LocalAuthentication.hasHardwareAsync()) && (await LocalAuthentication.isEnrolledAsync());
        if (!ok) return;
        await SecureStore.setItemAsync(LOCK, '1');
      } else await SecureStore.deleteItemAsync(LOCK);
      setLock(on);
    },
    async unlock() {
      const r = await LocalAuthentication.authenticateAsync({ promptMessage: 'Unlock the school app' });
      if (r.success) setPhase('ready');
      return r.success;
    },
    token: () => token.current,
  }), [phase, data, fetchedAt, counts, attention, syncing, offline, biometricLock, finishSignIn, refreshView, syncNow, wipe]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Best effort: a phone with no push set-up still works, it just is not told things as they happen. */
async function registerPush(token: string) {
  try {
    if (!Device.isDevice) return;
    const perm = await Notifications.requestPermissionsAsync();
    if (!perm.granted) return;
    const t = await Notifications.getDevicePushTokenAsync();
    await api.registerDevice(token, { label: Device.deviceName ?? 'Phone', platform: Platform.OS === 'ios' ? 'ios' : 'android', pushToken: String(t.data) });
  } catch (e) {
    if (!(e instanceof ApiError)) return;
  }
}
