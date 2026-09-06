import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Regression guard for "a push subscription belongs to a DEVICE, not an account".
 *
 * Reported from a real iPhone: signed in as A, signed out, signed in as B, and
 * A's notifications kept arriving. One phone holds ONE Web Push subscription
 * per origin regardless of who is signed in, so storing it for B while A's row
 * still held the same endpoint pointed two accounts at one device, and every
 * notify() to A lit up a phone now signed in as B, with a body naming A's
 * partner. Registering a token must therefore CLAIM the device.
 */

const h = vi.hoisted(() => ({
  calls: [] as { text: string; params: unknown[] }[],
  released: [] as { id: string }[],
  logged: [] as { event: string; fields: Record<string, unknown> }[],
}));

vi.mock('./db', () => ({
  q: vi.fn(async (text: string, params: unknown[]) => {
    h.calls.push({ text, params });
    if (text.includes('SET push_token = NULL') && text.includes('RETURNING id')) return h.released;
    return [];
  }),
}));

vi.mock('./log', () => ({
  log: vi.fn((_level: string, event: string, fields: Record<string, unknown>) => {
    h.logged.push({ event, fields });
  }),
  endpointHost: vi.fn((endpoint?: string) => {
    try {
      return endpoint ? new URL(endpoint).host : undefined;
    } catch {
      return undefined;
    }
  }),
  errorFields: vi.fn(() => ({})),
}));

vi.mock('web-push', () => ({ default: { setVapidDetails: vi.fn(), sendNotification: vi.fn() } }));

import { registerPushToken } from './push';

// Deliberately carries `_` and `-`, which real base64url endpoints do.
const ENDPOINT = 'https://web.push.apple.com/QRs_t-9K1mA_x0Bd-3fg';
const SUBSCRIPTION = JSON.stringify({
  endpoint: ENDPOINT,
  expirationTime: null,
  keys: { p256dh: 'key', auth: 'auth' },
});

function reclaimCall() {
  return h.calls.find((c) => c.text.includes('SET push_token = NULL') && c.text.includes('id != $1'));
}
function loggedEvent(event: string) {
  return h.logged.some((l) => l.event === event);
}

describe('registerPushToken claims the device off other accounts', () => {
  beforeEach(() => {
    h.calls.length = 0;
    h.released.length = 0;
    h.logged.length = 0;
  });

  it('clears the same endpoint from every other account', async () => {
    h.released.push({ id: 'user-A' });
    await registerPushToken('user-B', SUBSCRIPTION);

    const reclaim = reclaimCall();
    expect(reclaim).toBeTruthy();
    // Matched on the ENDPOINT, not the whole subscription JSON (whose key order
    // can differ between clients), and never against the new owner's own row.
    expect(reclaim!.params).toEqual(['user-B', ENDPOINT]);
    expect(loggedEvent('push.device_reclaimed')).toBe(true);
  });

  it('matches with strpos, never a LIKE wildcard', async () => {
    await registerPushToken('user-B', SUBSCRIPTION);
    const reclaim = reclaimCall()!;
    // An endpoint contains `_`, which LIKE would read as "any single character".
    expect(reclaim.text).toContain('strpos(');
    expect(reclaim.text).not.toContain('LIKE');
  });

  it('says nothing when no other account held the device', async () => {
    await registerPushToken('user-B', SUBSCRIPTION);
    expect(loggedEvent('push.device_reclaimed')).toBe(false);
    expect(loggedEvent('push.subscription_stored')).toBe(true);
  });

  it('claims a native Expo token by the token itself', async () => {
    await registerPushToken('user-B', 'ExponentPushToken[abc-123_xyz]');
    expect(reclaimCall()!.params).toEqual(['user-B', 'ExponentPushToken[abc-123_xyz]']);
  });

  it('never runs the claim when CLEARING a token, which would unsubscribe everybody', async () => {
    await registerPushToken('user-B', null);
    expect(reclaimCall()).toBeUndefined();
    expect(loggedEvent('push.subscription_cleared')).toBe(true);
  });

  it('skips the claim on an unparseable subscription rather than matching junk', async () => {
    await registerPushToken('user-B', '{not json at all');
    expect(reclaimCall()).toBeUndefined();
    // The store itself still happened; only the claim is skipped.
    expect(loggedEvent('push.subscription_stored')).toBe(true);
  });
});
