import 'dotenv/config';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { VercelRequest } from '@vercel/node';
import { one } from './db';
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

export function signToken(userId: string): string {
  return jwt.sign({}, secret(), { subject: userId, expiresIn: '30d' });
}

/**
 * A session token plus the `iat` it was actually minted with.
 *
 * Sign-in stamps `sessions_valid_from` to THIS number rather than to the
 * database's `now()`, which matters more than it looks: the two clocks are
 * different machines, and a database a second ahead would stamp a cutoff later
 * than the token's own iat, revoke the token the very same request just handed
 * out, and lock the account into a sign-in loop it could never escape.
 */
export function signSession(userId: string): { token: string; issuedAt: number } {
  const token = signToken(userId);
  const decoded = jwt.decode(token) as { iat?: number } | null;
  return { token, issuedAt: decoded?.iat ?? Math.floor(Date.now() / 1000) };
}

export interface SessionUser {
  id: string;
  email: string;
  display_name: string;
  couple_id: string | null;
  notifications_enabled: boolean;
}

const USER_COLUMNS = 'id, email, display_name, couple_id, notifications_enabled';

/** Verifies the Bearer token and loads the user fresh (couple_id must never be stale). */
export async function requireUser(req: VercelRequest): Promise<SessionUser> {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) throw new HttpError(401, 'Not signed in', SESSION_INVALID);
  let userId: string;
  let issuedAt: number | undefined; // JWT `iat`, seconds since epoch
  try {
    const payload = jwt.verify(token, secret());
    userId = typeof payload === 'string' ? '' : (payload.sub ?? '');
    issuedAt = typeof payload === 'string' ? undefined : payload.iat;
  } catch {
    throw new HttpError(401, 'Session expired, please sign in again', SESSION_INVALID);
  }

  // Load the two revocation stamps alongside the row. Stateless 30-day JWTs
  // have no other kill switch: `password_changed_at` (v22) ends every session
  // on a password change, `sessions_valid_from` (v29) ends every OTHER session
  // when someone signs in, which is what makes this one device at a time.
  // Each fallback is guarded so a deploy landing before its migration keeps
  // working rather than 401ing everybody on a missing column.
  type Stamps = { password_changed_at?: string | null; sessions_valid_from?: string | null };
  let user: (SessionUser & Stamps) | undefined;
  try {
    user = await one<SessionUser & Stamps>(
      `SELECT ${USER_COLUMNS}, password_changed_at, sessions_valid_from FROM users WHERE id = $1`,
      [userId]
    );
  } catch {
    try {
      user = await one<SessionUser & Stamps>(
        `SELECT ${USER_COLUMNS}, password_changed_at FROM users WHERE id = $1`,
        [userId]
      );
    } catch {
      user = await one<SessionUser>(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [userId]);
    }
  }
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
  // Deliberately its own message: being signed out because you signed in
  // somewhere else is not an error and should not read like one.
  if (revokedBefore(user.sessions_valid_from)) {
    throw new HttpError(401, 'You signed in on another device.', SESSION_INVALID);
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
