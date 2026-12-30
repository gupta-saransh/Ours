import type { VercelRequest } from '@vercel/node';
import { isMissingSchema, signSession } from './auth';
import { q } from './db';
import { deviceOf, placeOf } from './device';

/**
 * Signed-in devices (v31). One row per sign-in; the token carries its id, and
 * requireUser refuses a token whose row is gone. See the schema note.
 */

/** Longer than a token lives, so anything older can only be dead. */
const DEAD_AFTER = '100 days';

/**
 * Sign this device in: a row, and the token that names it. On a deploy that is
 * ahead of the migration it falls back to a plain token rather than refusing
 * to let anybody in.
 */
export async function openSession(
  req: VercelRequest,
  userId: string
): Promise<{ token: string; issuedAt: number; sessionId: string | null }> {
  let sessionId: string | null = null;
  try {
    const rows = await q<{ id: string }>(
      'INSERT INTO sessions (user_id, device, place) VALUES ($1, $2, $3) RETURNING id',
      [userId, deviceOf(req), placeOf(req)]
    );
    sessionId = rows[0]?.id ?? null;
    await q(`DELETE FROM sessions WHERE user_id = $1 AND last_seen_at < now() - INTERVAL '${DEAD_AFTER}'`, [userId]);
  } catch (err) {
    if (!isMissingSchema(err)) throw err;
  }
  return { ...signSession(userId, sessionId), sessionId };
}

/** A lost phone must stop buzzing too, not only stop loading. */
async function silence(userId: string, ended: { holds_push: boolean }[]): Promise<void> {
  if (ended.some((s) => s.holds_push)) {
    await q('UPDATE users SET push_token = NULL WHERE id = $1', [userId]);
  }
}

/** End one session. False when it was not yours, or already gone. */
export async function endSession(userId: string, sessionId: string): Promise<boolean> {
  const ended = await q<{ holds_push: boolean }>(
    'DELETE FROM sessions WHERE id = $1 AND user_id = $2 RETURNING holds_push',
    [sessionId, userId]
  );
  await silence(userId, ended);
  return ended.length > 0;
}

/** End every session but this one (null: every single one). Returns how many. */
export async function endOtherSessions(userId: string, keepId: string | null): Promise<number> {
  try {
    const ended = await q<{ holds_push: boolean }>(
      'DELETE FROM sessions WHERE user_id = $1 AND ($2::UUID IS NULL OR id != $2::UUID) RETURNING holds_push',
      [userId, keepId]
    );
    await silence(userId, ended);
    return ended.length;
  } catch (err) {
    if (isMissingSchema(err)) return 0;
    throw err;
  }
}
