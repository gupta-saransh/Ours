import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { api, ApiError, getAuthToken, setAuthToken, setClientKind, setUnauthorizedHandler } from './api';
import { loadAuthSnapshot, loadToken, saveAuthSnapshot, saveToken } from './storage';
import { claimSession, clearStashedSession, stashSession } from './handoff';
import { releaseWebPushForSignOut } from './push-web';
import { logEvent } from './log';
import { isStandalone } from './install';
import { outbox } from './chatOutbox';
import { lock } from './secretChat';
import { isThemePresetId, persistThemePreset, themePreset } from '@/theme';

export interface User {
  id: string;
  email: string;
  display_name: string;
  couple_id: string | null;
  notifications_enabled: boolean;
  avatar?: string | null; // mark id (src/components/Avatar.tsx); absent on signup/login responses
}

export interface Couple {
  id: string;
  invite_code: string;
  created_at: string;
  theme_preset: string | null; // shared: either partner sets it, both wear it
}

export interface Partner {
  id: string;
  /** The name to show for the partner: their nickname if you set one, else their real name. */
  display_name: string;
  realName?: string;
  /** The pet name you gave them (null if none). Only you see it. */
  nickname?: string | null;
  avatar?: string | null;
}

type Status = 'loading' | 'signedOut' | 'signedIn';

/** The `/api/auth/me` payload, also what gets cached for the next cold launch. */
interface MeResponse {
  user: User;
  couple: Couple | null;
  partner: Partner | null;
  encryption?: boolean;
  encryptionCode?: string | null;
  needsOnboarding?: boolean;
  /** Null: this token has no session of its own yet. Absent: an older server. */
  sessionId?: string | null;
  /** A renewed token, when the one we sent was getting old. */
  token?: string;
}

setClientKind(
  Platform.OS === 'android' ? 'android-app' : Platform.OS === 'ios' ? 'ios-app' : isStandalone() ? 'home-screen' : 'browser'
);

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * Is this failure the session actually ending?
 *
 * Used ONLY on `/api/auth/me`, where any 401 is definitive because that
 * endpoint takes no second credential, so it needs no `session_invalid` tag
 * and keeps working against a server deployed before that tag existed.
 * Everywhere else the tag is what decides, since the secret-chat grant answers
 * 401 on its own routine 15-minute expiry. Critically, a network error is
 * NEVER this: it means we could not ask, not that the answer was no.
 */
const sessionIsGone = (err: unknown): boolean => err instanceof ApiError && err.status === 401;

interface AuthContextValue {
  status: Status;
  user: User | null;
  couple: Couple | null;
  partner: Partner | null;
  token: string | null;
  /** Why the server ended the last session, to say on the sign-in screen. Null after an ordinary sign-out. */
  signedOutReason: string | null;
  encryption: boolean; // server confirms envelope encryption at rest is active
  encryptionCode: string | null; // "seal code": same for both partners, derived from the couple's key
  /** True only for a brand new signup that has not finished the first-run flow. */
  needsOnboarding: boolean;
  /** `ref` is a friend-referral code from a /sign-up?ref= link, if any. */
  signUp(email: string, password: string, displayName: string, ref?: string | null): Promise<void>;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  deleteAccount(): Promise<void>;
  /** Change the password while signed in; keeps this device signed in on a fresh token. */
  changePassword(currentPassword: string, newPassword: string): Promise<void>;
  /** Signed-out: email a reset code. Always resolves, even for an unknown email. */
  requestPasswordReset(email: string): Promise<void>;
  /** Signed-out: redeem a reset code, set a new password, and land signed in. */
  resetPassword(email: string, code: string, newPassword: string): Promise<void>;
  refresh(): Promise<void>;
  createSpace(): Promise<Couple>;
  joinSpace(code: string): Promise<void>;
  updateProfile(patch: {
    displayName?: string;
    notificationsEnabled?: boolean;
    themePreset?: string;
    avatar?: string | null;
    partnerNickname?: string | null;
    /** Marks the first-run flow finished. One way, set only by onboarding. */
    onboarded?: boolean;
  }): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [couple, setCouple] = useState<Couple | null>(null);
  const [partner, setPartner] = useState<Partner | null>(null);
  const [encryption, setEncryption] = useState(false);
  const [encryptionCode, setEncryptionCode] = useState<string | null>(null);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);
  const [signedOutReason, setSignedOutReason] = useState<string | null>(null);

  const applySession = useCallback(async (newToken: string, newUser: User) => {
    setAuthToken(newToken);
    await saveToken(newToken);
    setToken(newToken);
    setUser(newUser);
    setSignedOutReason(null);
    setStatus('signedIn');
    // Leave it where the home-screen app can pick it up, so installing does not
    // dump them back on the sign-in screen. Best effort, never blocks.
    stashSession(newToken).catch(() => {});
  }, []);

  const clearSession = useCallback(async () => {
    setAuthToken(null);
    // Nothing of this account may be sent, or stay unlocked, under the next one.
    outbox.clear();
    lock();
    await saveToken(null);
    setToken(null);
    setUser(null);
    setCouple(null);
    setPartner(null);
    setEncryption(false);
    setEncryptionCode(null);
    setNeedsOnboarding(false);
    // The cached account goes with the token, always. Leaving it behind would
    // let the next launch open as somebody who is no longer signed in.
    await saveAuthSnapshot(null);
    // Never leave the install hand-off key behind after a sign-out.
    await clearStashedSession();
    setStatus('signedOut');
  }, []);

  const applyMe = useCallback((data: MeResponse, fromCache = false) => {
    setUser(data.user);
    setCouple(data.couple);
    setPartner(data.partner);
    setEncryption(!!data.encryption);
    setEncryptionCode(data.encryptionCode ?? null);
    // Absent (pre-v17 server) means "already onboarded": never trap an existing
    // account in the first-run flow.
    setNeedsOnboarding(!!data.needsOnboarding);
    // Cached data is by definition what this device already rendered under, so
    // there is nothing to switch to and a reload here would fire on every cold
    // launch. The live refresh right behind it owns the theme handover.
    if (fromCache) return;
    // The couple's shared preset bakes into module-scope styles at bundle
    // evaluation, so a look either partner chose (on any device) applies here
    // via one reload on the next app load.
    const shared = data.couple?.theme_preset;
    if (isThemePresetId(shared) && shared !== themePreset) {
      persistThemePreset(shared);
      // Web can put the new palette on screen at once. Native has no reload, so
      // the write above is the whole job and it lands on the next launch.
      if (Platform.OS === 'web' && typeof window !== 'undefined') window.location.reload();
    }
  }, []);

  const replaceToken = useCallback(async (next: string) => {
    setAuthToken(next);
    setToken(next);
    await saveToken(next);
  }, []);

  /**
   * Give this device a session of its own, so it appears in the signed-in
   * devices list and can be ended without ending another. Needed for a token
   * from before sessions existed, and for one handed over by the browser at
   * install, which would otherwise share the browser's. Failing costs nothing.
   */
  const adopting = useRef(false);
  const adoptSession = useCallback(async () => {
    if (adopting.current) return;
    adopting.current = true;
    const asked = getAuthToken();
    try {
      const { token: own } = await api<{ token: string }>('/api/auth/sessions', { method: 'POST', body: { action: 'new' } });
      if (own && getAuthToken() === asked) await replaceToken(own);
    } catch {
      // Next launch tries again.
    } finally {
      adopting.current = false;
    }
  }, [replaceToken]);

  const refresh = useCallback(async () => {
    const asked = getAuthToken();
    const { token: renewed, ...data } = await api<MeResponse>('/api/auth/me');
    // Signed out, or in as somebody else, while this was in flight.
    if (getAuthToken() !== asked) return;
    applyMe(data);
    // Cache it for the next cold launch. Fire and forget: a storage failure
    // costs a round trip later, it must never fail the refresh itself.
    void saveAuthSnapshot(data);
    if (renewed) await replaceToken(renewed);
    else if (data.sessionId === null) await adoptSession();
  }, [applyMe, replaceToken, adoptSession]);

  // The server can end this session while the app is open: a password change,
  // or someone signing this device out from another one.
  // Land on the sign-in screen straight away instead of leaving a dead app
  // throwing 401s from every screen the person touches.
  useEffect(() => {
    setUnauthorizedHandler((message) => {
      logEvent('session.revoked_by_server', { reason: message });
      setSignedOutReason(message);
      // clearSession FIRST, for two reasons. It nulls the auth token, so the
      // push release below cannot 401 its way straight back into this handler;
      // and the release is what stops a device that is no longer signed in
      // from going on buzzing. Its server call will fail unauthenticated, which
      // is fine: the local unsubscribe is the half that matters here, and the
      // now-dead endpoint 410s on the next send, which sendPush already treats
      // as "clear this row".
      clearSession()
        .then(() => releaseWebPushForSignOut())
        .catch(() => {});
    });
    return () => setUnauthorizedHandler(null);
  }, [clearSession]);

  // Hydrate the session on launch.
  useEffect(() => {
    (async () => {
      let stored = await loadToken();
      let handedOver = false;
      if (!stored) {
        // Nothing stored. This may be the home-screen app's very first launch,
        // which on iOS starts with an empty storage jar even though the person
        // signed up in the browser moments ago. See lib/handoff.ts.
        const handed = await claimSession();
        if (handed) {
          stored = handed;
          handedOver = true;
          await saveToken(handed);
          logEvent('session.handoff_claimed');
        }
      }
      if (!stored) {
        setStatus('signedOut');
        return;
      }
      setAuthToken(stored);
      setToken(stored);
      if (handedOver) await adoptSession();

      // Open from the cached account when there is one. This is the fix for
      // "I close the app and come back signed out": launching used to block on
      // /api/auth/me and treat ANY failure as the end of the session, so a
      // phone whose radio had not woken yet, or one bad second of signal,
      // deleted the token for good. Now the network only ever CONFIRMS what is
      // already on screen.
      const cached = await loadAuthSnapshot<MeResponse>();
      if (cached?.user) {
        applyMe(cached, true);
        setStatus('signedIn');
        refresh().catch((err) => {
          if (sessionIsGone(err)) void clearSession();
        });
        return;
      }

      // No cached account to open from, so this one launch does need the
      // server. Give a bad connection a few chances before showing the sign-in
      // screen, which to the person reads as "it logged me out again".
      for (const delay of [0, 1_000, 3_000]) {
        if (delay) await wait(delay);
        try {
          await refresh();
          setStatus('signedIn');
          return;
        } catch (err) {
          // Only a real 401 ends the session.
          if (sessionIsGone(err)) {
            await clearSession();
            return;
          }
        }
      }
      // Still unreachable. The TOKEN IS LEFT ALONE, so the next launch with a
      // working connection picks the session straight back up.
      logEvent('session.launch_unreachable');
      setStatus('signedOut');
    })();
  }, [refresh, clearSession, applyMe, adoptSession]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user,
      couple,
      partner,
      token,
      signedOutReason,
      encryption,
      encryptionCode,
      needsOnboarding,
      async signUp(email, password, displayName, ref) {
        const data = await api<{ token: string; user: User }>('/api/auth/signup', {
          method: 'POST',
          body: { email, password, displayName, ref: ref || undefined },
        });
        await applySession(data.token, data.user);
        // The signup response carries only the user row. The space (and its
        // invite code) is created server-side in the same request, so pull the
        // full session in before onboarding asks them to share that code.
        // Without this the first step showed an empty code until something
        // else happened to call /auth/me.
        await refresh().catch(() => {});
        // A fresh signup always owes the first-run flow. Set locally AFTER the
        // refresh, so a pre-v17 server (which omits the flag) cannot clear it.
        setNeedsOnboarding(true);
      },
      async signIn(email, password) {
        const data = await api<{ token: string; user: User }>('/api/auth/login', {
          method: 'POST',
          body: { email, password },
        });
        await applySession(data.token, data.user);
        await refresh().catch(() => {});
      },
      async signOut() {
        // FIRST, while this session's token is still valid: give the device's
        // push subscription back. It belongs to the phone, not the account, so
        // leaving it behind is what let the next person to sign in here keep
        // receiving the previous account's notifications. Never throws, so it
        // cannot strand somebody in a half-signed-out state.
        await releaseWebPushForSignOut();
        await clearSession();
      },
      async deleteAccount() {
        await api('/api/auth/account', { method: 'DELETE' });
        await clearSession();
      },
      async changePassword(currentPassword, newPassword) {
        const data = await api<{ token: string; user: User }>('/api/auth/change-password', {
          method: 'POST',
          body: { currentPassword, newPassword },
        });
        // The old token is now server-side revoked; swap in the fresh one so
        // this device is not logged out on its next request. User state is
        // unchanged (same account), so leave the richer /auth/me-hydrated user.
        setAuthToken(data.token);
        await saveToken(data.token);
        setToken(data.token);
        stashSession(data.token).catch(() => {});
      },
      async requestPasswordReset(email) {
        // Generic by design: the server answers the same for any email.
        await api('/api/auth/forgot-password', { method: 'POST', body: { email } });
      },
      async resetPassword(email, code, newPassword) {
        const data = await api<{ token: string; user: User }>('/api/auth/reset-password', {
          method: 'POST',
          body: { email, code, newPassword },
        });
        await applySession(data.token, data.user);
        await refresh().catch(() => {});
      },
      refresh,
      async createSpace() {
        const data = await api<{ couple: Couple }>('/api/couple/create', { method: 'POST' });
        await refresh();
        return data.couple;
      },
      async joinSpace(code) {
        await api('/api/couple/join', { method: 'POST', body: { code } });
        await refresh();
      },
      async updateProfile(patch) {
        const data = await api<{ user: User }>('/api/auth/profile', { method: 'PATCH', body: patch });
        setUser(data.user);
        if (patch.onboarded) setNeedsOnboarding(false);
      },
    }),
    [
      status,
      user,
      couple,
      partner,
      token,
      signedOutReason,
      encryption,
      encryptionCode,
      needsOnboarding,
      applySession,
      clearSession,
      refresh,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
