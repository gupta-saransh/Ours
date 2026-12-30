import { Platform } from 'react-native';
import { api } from './api';
import { logClientError, logEvent } from './log';

/**
 * Web Push (browser / installed PWA) client. Native builds use expo-notifications
 * instead and never call into here; every export is a no-op off web. The service
 * worker at /sw.js does the actual notification display and tap handling.
 */

const SW_URL = '/sw.js';

/** Whether this browser can do Web Push at all (Safari 16.4+, Chrome, etc.). */
export function webPushSupported(): boolean {
  return (
    Platform.OS === 'web' &&
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof window !== 'undefined' &&
    'PushManager' in window &&
    'Notification' in window
  );
}

/**
 * True on an iPhone that is browsing in a Safari TAB. iOS only exposes
 * PushManager/Notification to an app added to the home screen, so
 * `webPushSupported()` is false here and subscribing is impossible until they
 * install. Worth telling them, rather than silently hiding notifications.
 */
export function webPushNeedsInstall(): boolean {
  if (Platform.OS !== 'web' || typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  if (webPushSupported()) return false; // already able to subscribe
  const isIOS =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    // iPadOS 13+ reports itself as a Mac; the touch points give it away.
    (navigator.platform === 'MacIntel' && ((navigator as { maxTouchPoints?: number }).maxTouchPoints ?? 0) > 1);
  const standalone =
    (window.navigator as { standalone?: boolean }).standalone === true ||
    window.matchMedia?.('(display-mode: standalone)')?.matches === true;
  return isIOS && !standalone;
}

/** Convert the base64url VAPID public key into the Uint8Array subscribe() wants. */
function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}

/**
 * Register the service worker on web. Called once on app mount. If the browser
 * is already subscribed, re-POST the subscription so the server stays in sync;
 * never prompts for permission here.
 */
export async function registerServiceWorker(): Promise<void> {
  if (Platform.OS !== 'web') return;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    logEvent('push.sw_unavailable', { supported: false });
    return;
  }
  try {
    const reg = await navigator.serviceWorker.register(SW_URL);
    const existing = await reg.pushManager.getSubscription().catch(() => null);
    // The single most useful line when notifications "don't come": it says
    // whether this device is subscribed at all and what permission it holds.
    logEvent('push.sw_registered', {
      permission: typeof Notification !== 'undefined' ? Notification.permission : 'unavailable',
      subscribed: !!existing,
      endpoint_host: existing ? hostOf(existing.endpoint) : undefined,
    });
    if (existing) {
      // Re-POST so the server's copy cannot drift from the browser's.
      await api('/api/push/subscribe', {
        method: 'POST',
        body: { subscription: existing.toJSON() },
      }).catch(() => {});
    }
  } catch (err) {
    // Service workers are unavailable (private mode, unsupported browser). Fine.
    logClientError('push.sw_register_failed', { message: messageOf(err) });
  }
}

function hostOf(endpoint: string): string | undefined {
  try {
    return new URL(endpoint).host;
  } catch {
    return undefined;
  }
}

function messageOf(err: unknown): string {
  return String((err as Error)?.message ?? err ?? 'unknown').slice(0, 200);
}

/**
 * Repair a missing subscription without ever prompting.
 *
 * Called on every signed-in app load. If permission is ALREADY granted but the
 * browser has no subscription (or has one the server never stored), subscribe
 * and store it. This covers the cases that silently break delivery: an endpoint
 * the push service rotated, a subscription the server dropped after a 410, and
 * accounts whose notifications_enabled says "yes" while push_token is null.
 *
 * Does nothing when permission is 'default' or 'denied': asking is the Settings
 * toggle's job, and a silent prompt on load would be hostile.
 */
export async function ensureWebPushSubscribed(): Promise<void> {
  if (!webPushSupported()) return;
  if (Notification.permission !== 'granted') return;
  try {
    const reg = (await navigator.serviceWorker.getRegistration()) ?? (await navigator.serviceWorker.register(SW_URL));
    await navigator.serviceWorker.ready;

    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const { key } = await api<{ key: string | null }>('/api/push/vapid-public-key');
      if (!key) return;
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(key),
      });
      logEvent('push.resubscribed', { endpoint_host: hostOf(sub.endpoint) });
    }
    // Always re-POST: the server's copy may be missing or stale even when the
    // browser's is fine.
    await api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
  } catch (err) {
    logClientError('push.ensure_failed', { message: messageOf(err) });
  }
}

/** True if a Web Push subscription is currently active. */
export async function isWebPushSubscribed(): Promise<boolean> {
  if (!webPushSupported()) return false;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    return !!sub;
  } catch {
    return false;
  }
}

/**
 * Prompt for permission and subscribe. Only call from an explicit user action
 * (the Settings toggle). Returns true when a subscription is active on the
 * server. Throws with a friendly message if permission is denied.
 */
export async function enableWebPush(): Promise<boolean> {
  if (!webPushSupported()) {
    logClientError('push.enable_failed', { step: 'unsupported' });
    throw new Error('This browser cannot show notifications. Try adding Ribbon to your home screen first.');
  }
  const reg =
    (await navigator.serviceWorker.getRegistration()) ?? (await navigator.serviceWorker.register(SW_URL));
  await navigator.serviceWorker.ready;

  const permission = await Notification.requestPermission();
  logEvent('push.permission_requested', { permission });
  if (permission !== 'granted') {
    throw new Error('Notifications are blocked. Turn them on for this site in your browser settings.');
  }

  const { key } = await api<{ key: string | null }>('/api/push/vapid-public-key');
  if (!key) {
    logClientError('push.enable_failed', { step: 'no-server-key' });
    throw new Error('Notifications are not set up on the server yet.');
  }

  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    try {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(key),
      });
    } catch (err) {
      // Usually a VAPID key mismatch with an older subscription, or a browser
      // that granted permission but refuses the push service.
      logClientError('push.subscribe_failed', { message: messageOf(err) });
      throw err;
    }
  }
  await api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
  logEvent('push.enabled', { endpoint_host: hostOf(sub.endpoint) });
  return true;
}

/**
 * Hand this device's push subscription back, on the way out of an account.
 *
 * A subscription belongs to the DEVICE, not the account: one phone holds one
 * subscription for this origin no matter who is signed in. Leaving it on the
 * outgoing account's row is what let a phone keep receiving the previous
 * account's notifications after someone signed out and signed in as somebody
 * else. Called from signOut() BEFORE the session token is cleared, since the
 * server call needs it.
 *
 * Best effort in both halves, and it never throws: the server-side claim in
 * `registerPushToken` is the layer that guarantees correctness. Unsubscribing
 * locally as well is what makes an OFFLINE sign-out heal too, because the dead
 * endpoint then 410s on the next send and `sendPush` already clears the row it
 * came from.
 */
export async function releaseWebPushForSignOut(): Promise<void> {
  // Ends this session, and stops notifications only if THIS device is the one
  // receiving them: signing out in a browser must not silence the phone.
  await api('/api/auth/sessions?id=current', { method: 'DELETE', timeoutMs: 8_000 }).catch(() => {});
  if (Platform.OS === 'web') {
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      if (sub) await sub.unsubscribe().catch(() => {});
    } catch {
      // No service worker (private mode, unsupported browser). The server-side
      // clear above is the half that actually stops the notifications.
    }
  }
  logEvent('push.released_on_signout');
}

/** Unsubscribe and clear the token server-side so pushes stop. */
export async function disableWebPush(): Promise<void> {
  if (Platform.OS !== 'web') return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (sub) await sub.unsubscribe().catch(() => {});
  } catch {
    // ignore
  }
  await api('/api/auth/profile', { method: 'PATCH', body: { pushToken: null } }).catch(() => {});
  logEvent('push.disabled');
}
