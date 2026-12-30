import 'dotenv/config';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { VercelRequest } from '@vercel/node';
import { one, q } from './db';
import { deviceOf, placeOf } from './device';
import { HttpError, logContext } from './respond';

const SCRYPT_KEYLEN = 64;

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const candidate = scryptSync(password, salt, SCRYPT_KEYLEN);
  return timingSafeEqual(candidate, Buffer.from(hash, 'hex'));
}

function secret(): string {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('JWT_SECRET is not set');
  return s;
}

/**
 * The tag on every 401 that means "this SESSION is over, sign in again".
 *
 * Only `requireUser` sets it, and that is the whole point: the client signs
 * people out when it sees this code, so a 401 from any OTHER credential (the
 * 15-minute secret-chat grant, the admin password) must never carry it, or a
 * routine grant expiry would sign someone out of the entire app.
 */
export const SESSION_INVALID = 'session_invalid';

/**
 * Tokens last 90 days and are renewed on the way (auth-me.ts) once a week old,
 * so anyone who opens Ribbon now and then is never signed out by the calendar.
 */
const TOKEN_LIFE = '90d';
const RENEW_AFTER_SECONDS = 7 * 24 * 60 * 60;

/** `sessionId` is the row in `sessions` this token belongs to; without one it is a pre-v31 token. */
export function signToken(userId: string, sessionId?: string | null): string {
  return jwt.sign(sessionId ? { sid: sessionId } : {}, secret(), { subject: userId, expiresIn: TOKEN_LIFE });
}

/**
 * A session token plus the `iat` it was actually minted with.
 *
 * Any cutoff that must NOT catch this token is stamped at THIS number rather
 * than at the database's `now()`: the two clocks are different machines, and a
 * database a second ahead would revoke the token the same request just minted.
 */
export function signSession(userId: string, sessionId?: string | null): { token: string; issuedAt: number } {
  const token = signToken(userId, sessionId);
  const decoded = jwt.decode(token) as { iat?: number } | null;
  return { token, issuedAt: decoded?.iat ?? Math.floor(Date.now() / 1000) };
}

/** What requireUser learned about the token, for the few routes that manage sessions. */
const sessions = new WeakMap<object, { id: string | null; issuedAt?: number }>();
export function sessionOf(req: VercelRequest): { id: string | null; issuedAt?: number } | undefined {
  return sessions.get(req);
}

/** A fresh token for the same session, once the current one is a week old. */
export function renewedToken(req: VercelRequest, userId: string): string | undefined {
  const s = sessionOf(req);
  if (!s?.id || !s.issuedAt) return undefined;
  return Date.now() / 1000 - s.issuedAt > RENEW_AFTER_SECONDS ? signToken(userId, s.id) : undefined;
}

/**
 * "That table or column does not exist yet": a deploy that landed before its
 * migration. Only THIS may be waved through. Falling back on any database error
 * meant one dropped connection skipped the revocation checks.
 */
export function isMissingSchema(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === '42P01' || code === '42703';
}

export interface SessionUser {
  id: string;
  email: string;
  display_name: string;
  couple_id: string | null;
  notifications_enabled: boolean;
}

const USER_COLUMNS = 'id, email, display_name, couple_id, notifications_enabled';

type Stamps = { password_changed_at?: string | null; sessions_valid_from?: string | null };

async function loadUser(userId: string): Promise<(SessionUser & Stamps) | undefined> {
  // Each step back is one migration older (v29, v22, before).
  for (const extra of [', password_changed_at, sessions_valid_from', ', password_changed_at']) {
    try {
      return await one<SessionUser & Stamps>(`SELECT ${USER_COLUMNS}${extra} FROM users WHERE id = $1`, [userId]);
    } catch (err) {
      if (!isMissingSchema(err)) throw err;
    }
  }
  return one<SessionUser>(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [userId]);
}

/** `stale` paces the "last active" write to once every ten minutes. */
function loadSession(id: string, userId: string): Promise<{ stale: boolean } | undefined> {
  return one<{ stale: boolean }>(
    `SELECT last_seen_at < now() - INTERVAL '10 minutes' AS stale FROM sessions WHERE id = $1 AND user_id = $2`,
    [id, userId]
  );
}

/** Verifies the Bearer token and loads the user fresh (couple_id must never be stale). */
export async function requireUser(req: VercelRequest): Promise<SessionUser> {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) throw new HttpError(401, 'Not signed in', SESSION_INVALID);
  let userId: string;
  let issuedAt: number | undefined; // JWT `iat`, seconds since epoch
  let sid: string | null = null;
  try {
    const payload = jwt.verify(token, secret());
    // A secret-chat grant is signed with the same key; it is not a session.
    if (typeof payload === 'string' || payload.secret) throw new Error('not a session token');
    userId = payload.sub ?? '';
    issuedAt = payload.iat;
    sid = typeof payload.sid === 'string' ? payload.sid : null;
  } catch {
    throw new HttpError(401, 'Session expired, please sign in again', SESSION_INVALID);
  }

  // Two ways a still-unexpired token can be over: its session row was deleted
  // (signed out from another device), or it predates a cutoff on the user row.
  const [user, session] = await Promise.all([loadUser(userId), sid ? loadSession(sid, userId) : null]);
  if (!user) throw new HttpError(401, 'Account no longer exists', SESSION_INVALID);

  // A NULL stamp never revokes (every pre-change session survives). Compare in
  // whole seconds: `iat` has second granularity, so a token minted in the same
  // request right after the change (its iat >= the change second) is NOT killed,
  // while an older token (iat < the change second) is.
  const revokedBefore = (stamp: string | null | undefined): boolean => {
    if (!stamp || issuedAt === undefined) return false;
    return Math.floor(new Date(stamp).getTime() / 1000) > issuedAt;
  };
  if (revokedBefore(user.password_changed_at)) {
    throw new HttpError(401, 'Your password changed. Please sign in again.', SESSION_INVALID);
  }
  // Its own wording: this is somebody's choice in Settings, not an error. The
  // stamp only speaks for tokens from before sessions had rows of their own.
  if (sid ? !session : revokedBefore(user.sessions_valid_from)) {
    throw new HttpError(401, 'You were signed out from another device.', SESSION_INVALID);
  }
  sessions.set(req, { id: sid, issuedAt });
  if (session?.stale) {
    await q('UPDATE sessions SET last_seen_at = now(), device = $2, place = $3 WHERE id = $1', [
      sid,
      deviceOf(req),
      placeOf(req),
    ]).catch(() => {});
  }

  // Internal-only; never let either ride along into a response that echoes the user.
  delete user.password_changed_at;
  delete user.sessions_valid_from;

  // Every subsequent log line for this request carries who it was for.
  logContext(req, { user_id: user.id, couple_id: user.couple_id ?? undefined });
  return user;
}

/**
 * Pairing is optional: everyone gets a space. Accounts created before spaces
 * were automatic get one lazily here, so no request ever fails for lack of one.
 */
export async function requirePairedUser(req: VercelRequest): Promise<SessionUser & { couple_id: string }> {
  const user = await requireUser(req);
  if (!user.couple_id) {
    const { createCoupleForUser } = await import('./invite');
    const couple = await createCoupleForUser(user.id);
    user.couple_id = couple.id;
  }
  return user as SessionUser & { couple_id: string };
}

export { USER_COLUMNS };
