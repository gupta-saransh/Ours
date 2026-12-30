import { beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';

/**
 * When is a token over?
 *
 * Since v31 a token names a row in `sessions`, and deleting the row ends it.
 * Older tokens name nothing and are still governed by the v29 cutoff,
 * `sessions_valid_from`. Easy to get subtly wrong, and impossible to notice
 * until somebody is locked out:
 *
 *   1. a token at or after a cutoff must survive it,
 *   2. a NULL stamp must never revoke, or deploying this signs everybody out,
 *   3. a database hiccup must never read as "signed out", or as "still fine".
 */

const h = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  // Columns the fake database "has". Selecting a missing one throws, which is
  // how the real pre-migration deploy behaves and what the fallbacks handle.
  columns: new Set<string>(['id', 'email', 'display_name', 'couple_id', 'notifications_enabled']),
  session: undefined as { stale: boolean } | undefined,
  down: false,
  writes: [] as string[],
}));

vi.mock('./db', () => ({
  one: vi.fn(async (text: string) => {
    if (h.down) throw new Error('Connection terminated unexpectedly');
    if (text.includes('FROM sessions')) return h.session;
    const selected = /SELECT (.+) FROM users/.exec(text)?.[1] ?? '';
    for (const col of selected.split(',').map((c) => c.trim())) {
      if (!h.columns.has(col)) throw Object.assign(new Error(`column "${col}" does not exist`), { code: '42703' });
    }
    return { ...h.row };
  }),
  q: vi.fn(async (text: string) => {
    h.writes.push(text);
    return [];
  }),
}));

vi.mock('./log', () => ({ log: vi.fn(), logContext: vi.fn(), errorFields: vi.fn(() => ({})) }));

process.env.JWT_SECRET = 'test-secret-for-sessions';

import { renewedToken, requireUser, SESSION_INVALID, sessionOf, signSession } from './auth';

const BASE = { id: 'user-A', email: 'a@example.com', display_name: 'Ana', couple_id: 'couple-1', notifications_enabled: true };
const req = (token: string) => ({ headers: { authorization: `Bearer ${token}` } }) as any;
const secondsAgo = (n: number) => new Date(Date.now() - n * 1000).toISOString();

describe('a token from before v31 answers to the cutoff', () => {
  beforeEach(() => {
    h.columns = new Set([...Object.keys(BASE), 'password_changed_at', 'sessions_valid_from']);
    h.row = { ...BASE, password_changed_at: null, sessions_valid_from: null };
  });

  it('lets a token minted at the cutoff straight through', async () => {
    const { token, issuedAt } = signSession('user-A');
    h.row.sessions_valid_from = new Date(issuedAt * 1000).toISOString();
    await expect(requireUser(req(token))).resolves.toMatchObject({ id: 'user-A' });
  });

  it('survives a stamp made mid-second, which is the real-world case', async () => {
    // to_timestamp(iat) is exact, but be explicit that sub-second drift within
    // the same second must not kill the token: iat has second granularity.
    const { token, issuedAt } = signSession('user-A');
    h.row.sessions_valid_from = new Date(issuedAt * 1000 + 999).toISOString();
    await expect(requireUser(req(token))).resolves.toMatchObject({ id: 'user-A' });
  });

  it('kills a token issued before the cutoff, with its own wording', async () => {
    const old = jwt.sign({ iat: Math.floor(Date.now() / 1000) - 300 }, 'test-secret-for-sessions', {
      subject: 'user-A',
    });
    h.row.sessions_valid_from = secondsAgo(10);
    await expect(requireUser(req(old))).rejects.toThrow('You were signed out from another device.');
  });

  it('never revokes on a NULL stamp, so the deploy logs nobody out', async () => {
    const old = jwt.sign({ iat: Math.floor(Date.now() / 1000) - 86_400 }, 'test-secret-for-sessions', {
      subject: 'user-A',
    });
    h.row.sessions_valid_from = null;
    await expect(requireUser(req(old))).resolves.toMatchObject({ id: 'user-A' });
  });

  it('keeps the password message distinct from the other-device one', async () => {
    const old = jwt.sign({ iat: Math.floor(Date.now() / 1000) - 300 }, 'test-secret-for-sessions', {
      subject: 'user-A',
    });
    h.row.password_changed_at = secondsAgo(10);
    await expect(requireUser(req(old))).rejects.toThrow('Your password changed. Please sign in again.');
  });

  it('never leaks either stamp into the returned user', async () => {
    const { token, issuedAt } = signSession('user-A');
    h.row.sessions_valid_from = new Date(issuedAt * 1000).toISOString();
    h.row.password_changed_at = secondsAgo(600);
    const user = await requireUser(req(token));
    expect(user).not.toHaveProperty('sessions_valid_from');
    expect(user).not.toHaveProperty('password_changed_at');
  });

  it('still signs people in on a deploy that landed before the v29 migration', async () => {
    // No sessions_valid_from column at all: the select throws and the fallback
    // takes over, rather than 401ing every request in the app.
    h.columns = new Set([...Object.keys(BASE), 'password_changed_at']);
    h.row = { ...BASE, password_changed_at: null };
    const { token } = signSession('user-A');
    await expect(requireUser(req(token))).resolves.toMatchObject({ id: 'user-A' });
  });

  it('degrades all the way to a pre-v22 deploy with neither stamp', async () => {
    h.columns = new Set(Object.keys(BASE));
    h.row = { ...BASE };
    const { token } = signSession('user-A');
    await expect(requireUser(req(token))).resolves.toMatchObject({ id: 'user-A' });
  });
});

describe('a token with a session of its own', () => {
  beforeEach(() => {
    h.columns = new Set([...Object.keys(BASE), 'password_changed_at', 'sessions_valid_from']);
    h.row = { ...BASE, password_changed_at: null, sessions_valid_from: null };
    h.session = { stale: false };
    h.down = false;
    h.writes = [];
  });
  const old = (days: number, claims: object = { sid: 's1' }) =>
    jwt.sign({ ...claims, iat: Math.floor(Date.now() / 1000) - days * 86_400 }, 'test-secret-for-sessions', {
      subject: 'user-A',
    });

  it('outlives a sign-in anywhere else, which is the whole point', async () => {
    h.row.sessions_valid_from = secondsAgo(1);
    await expect(requireUser(req(old(1)))).resolves.toMatchObject({ id: 'user-A' });
  });

  it('is over once its row is gone', async () => {
    h.session = undefined;
    await expect(requireUser(req(old(1)))).rejects.toMatchObject({
      message: 'You were signed out from another device.',
      code: SESSION_INVALID,
    });
  });

  it('still ends on a password change', async () => {
    h.row.password_changed_at = secondsAgo(10);
    await expect(requireUser(req(old(1)))).rejects.toMatchObject({ code: SESSION_INVALID });
  });

  it('never mistakes a dropped database connection for being signed out', async () => {
    h.down = true;
    const err = await requireUser(req(old(1))).catch((e) => e);
    expect(err.message).toBe('Connection terminated unexpectedly');
    expect(err.status).toBeUndefined(); // a 500, not a 401
  });

  it('notes when it was last used, but not on every request', async () => {
    await requireUser(req(old(1)));
    expect(h.writes).toEqual([]);
    h.session = { stale: true };
    await requireUser(req(old(1)));
    expect(h.writes[0]).toMatch(/^UPDATE sessions SET last_seen_at/);
  });

  it('is renewed once a week old, for the same session', async () => {
    const fresh = req(old(1));
    await requireUser(fresh);
    expect(renewedToken(fresh, 'user-A')).toBeUndefined();
    const aged = req(old(8));
    await requireUser(aged);
    expect(jwt.decode(renewedToken(aged, 'user-A')!)).toMatchObject({ sid: 's1', sub: 'user-A' });
    expect(sessionOf(aged)?.id).toBe('s1');
  });

  it('is not something a secret-chat grant can stand in for', async () => {
    await expect(requireUser(req(old(0, { secret: true })))).rejects.toMatchObject({ code: SESSION_INVALID });
  });
});

describe('signSession', () => {
  it('reports the iat the token actually carries, not a second guess at it', () => {
    const { token, issuedAt } = signSession('user-A');
    const decoded = jwt.decode(token) as { iat: number; sub: string };
    expect(issuedAt).toBe(decoded.iat);
    expect(decoded.sub).toBe('user-A');
  });
});

/**
 * Every 401 requireUser throws is tagged `session_invalid`, and NOTHING ELSE
 * may be.
 *
 * This is the guard for a real sign-out bug. The client signs people out the
 * moment it sees a 401 carrying this code, so the code is what separates "your
 * session is over" from "some other credential expired". The secret-chat
 * unlock grant also answers 401, on a 15-minute timer, by design; before the
 * tag existed that routine expiry signed people out of the entire app.
 */
describe('the session_invalid tag', () => {
  const codeOf = async (token: string): Promise<string | undefined> => {
    try {
      await requireUser(req(token));
      return '(no error)';
    } catch (err) {
      return (err as { code?: string }).code;
    }
  };

  it('tags a token issued before a sign-in on another device', async () => {
    h.columns = new Set([...Object.keys(BASE), 'password_changed_at', 'sessions_valid_from']);
    const { token } = signSession('user-A');
    h.row = {
      ...BASE,
      password_changed_at: null,
      sessions_valid_from: new Date((Math.floor(Date.now() / 1000) + 60) * 1000).toISOString(),
    };
    expect(await codeOf(token)).toBe(SESSION_INVALID);
  });

  it('tags a token issued before a password change', async () => {
    h.columns = new Set([...Object.keys(BASE), 'password_changed_at', 'sessions_valid_from']);
    const { token } = signSession('user-A');
    h.row = {
      ...BASE,
      password_changed_at: new Date((Math.floor(Date.now() / 1000) + 60) * 1000).toISOString(),
      sessions_valid_from: null,
    };
    expect(await codeOf(token)).toBe(SESSION_INVALID);
  });

  it('tags a signature that does not verify', async () => {
    expect(await codeOf(jwt.sign({}, 'a-different-secret', { subject: 'user-A' }))).toBe(SESSION_INVALID);
  });

  it('tags a missing Bearer header', async () => {
    try {
      await requireUser({ headers: {} } as any);
      throw new Error('should have thrown');
    } catch (err) {
      expect((err as { status?: number }).status).toBe(401);
      expect((err as { code?: string }).code).toBe(SESSION_INVALID);
    }
  });

  it('does NOT tag the secret-chat grant, whose 401 is a routine expiry', async () => {
    // The regression this whole mechanism exists for: an expired X-Secret-Token
    // must never sign anyone out of the app. Asserted against the real module.
    const { requireSecretSession } = await import('./secret-session');
    try {
      requireSecretSession({ headers: {} } as any, 'user-A');
      throw new Error('should have thrown');
    } catch (err) {
      expect((err as { status?: number }).status).toBe(401);
      expect((err as { code?: string }).code).toBeUndefined();
    }
  });
});
