import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

const TOKEN_KEY = 'ours.session';

/**
 * The last good `/api/auth/me` payload, so opening the app does not depend on
 * the network being up in the first second.
 *
 * THE BUG THIS EXISTS FOR. The launch path used to be: read the token, call
 * `/api/auth/me`, and on ANY failure clear the session. `api()` throws on a
 * failed fetch as well as on a rejected one, so a phone that woke with its
 * radio still coming up, a Vercel cold start, or one bad second of signal
 * DELETED the stored token. That is unrecoverable from the user's side: they
 * closed the app and came back signed out, over and over, and no amount of
 * reopening fixed it because the token was already gone.
 *
 * With a snapshot the app opens signed in from cache and revalidates behind
 * the screen, which is both the fix and how a mobile app should have launched
 * all along. It is a cache, never the authority: the token still is, and only
 * a real `session_invalid` 401 ends a session.
 */
const SNAPSHOT_KEY = 'ours.session-user';

// SecureStore on device, localStorage on web.
export async function loadToken(): Promise<string | null> {
  if (Platform.OS === 'web') {
    try {
      return (globalThis as any).localStorage?.getItem(TOKEN_KEY) ?? null;
    } catch {
      return null;
    }
  }
  return SecureStore.getItemAsync(TOKEN_KEY);
}

export async function saveToken(token: string | null): Promise<void> {
  if (Platform.OS === 'web') {
    try {
      if (token) (globalThis as any).localStorage?.setItem(TOKEN_KEY, token);
      else (globalThis as any).localStorage?.removeItem(TOKEN_KEY);
    } catch {
      // private browsing — session just won't persist
    }
    return;
  }
  if (token) await SecureStore.setItemAsync(TOKEN_KEY, token);
  else await SecureStore.deleteItemAsync(TOKEN_KEY);
}

export async function loadAuthSnapshot<T = any>(): Promise<T | null> {
  try {
    const raw =
      Platform.OS === 'web'
        ? ((globalThis as any).localStorage?.getItem(SNAPSHOT_KEY) ?? null)
        : await SecureStore.getItemAsync(SNAPSHOT_KEY);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    // Unreadable or unparseable is simply "no cache": the app falls back to
    // asking the server, which is where it started.
    return null;
  }
}

export async function saveAuthSnapshot(value: unknown | null): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      if (value) (globalThis as any).localStorage?.setItem(SNAPSHOT_KEY, JSON.stringify(value));
      else (globalThis as any).localStorage?.removeItem(SNAPSHOT_KEY);
      return;
    }
    if (value) await SecureStore.setItemAsync(SNAPSHOT_KEY, JSON.stringify(value));
    else await SecureStore.deleteItemAsync(SNAPSHOT_KEY);
  } catch {
    // Private browsing, a full quota, or a value past SecureStore's size limit.
    // Losing the cache costs a network round trip on the next launch, nothing
    // more, so it must never throw into the caller.
  }
}

/**
 * Ask the browser to stop evicting our storage.
 *
 * The session token lives in localStorage on web, and a browser is free to
 * clear that whenever it likes unless the origin is marked persistent. Two
 * real cases, both of which look to a user exactly like "the app logged me
 * out": Chrome on Android evicts under storage pressure, and Safari's tracking
 * prevention deletes all script-writeable storage after seven days without a
 * visit, which is why a phone left alone for a week comes back signed out.
 *
 * Granting is the browser's call, not ours. An INSTALLED app is usually
 * granted automatically, which is one more reason the onboarding flow leads
 * with adding Ribbon to the home screen. Best effort throughout: unsupported
 * browsers and a refusal are both fine, this only ever improves the odds.
 */
export async function requestPersistentStorage(): Promise<void> {
  if (Platform.OS !== 'web') return; // SecureStore is not evictable
  try {
    const storage = (globalThis as any).navigator?.storage;
    if (!storage?.persist || !storage?.persisted) return;
    if (await storage.persisted()) return; // already durable, do not re-prompt
    await storage.persist();
  } catch {
    // Not supported, or blocked. Nothing to do and nothing to report.
  }
}
