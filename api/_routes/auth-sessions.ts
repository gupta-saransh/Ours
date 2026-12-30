import { requireUser, sessionOf } from '../_lib/auth';
import { q } from '../_lib/db';
import { log } from '../_lib/log';
import { registerPushToken } from '../_lib/push';
import { route, HttpError } from '../_lib/respond';
import { endOtherSessions, endSession, openSession } from '../_lib/sessions';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Where you are signed in.
 *
 *   GET    /api/auth/sessions               your devices, this one marked
 *   POST   /api/auth/sessions {action}      'new': give this device a session of
 *                                           its own (a token from before v31, or
 *                                           one inherited through the install
 *                                           hand-off); 'end-others'
 *   DELETE /api/auth/sessions?id=<uuid>     sign that device out
 *   DELETE /api/auth/sessions?id=current    sign this one out
 *
 * Only ever your own: a partner's devices are theirs to see.
 */
export default route(['GET', 'POST', 'DELETE'], async (req, res) => {
  const user = await requireUser(req);
  const current = sessionOf(req)?.id ?? null;

  if (req.method === 'GET') {
    const rows = await q<{ id: string; device: string; place: string | null; created_at: string; last_seen_at: string }>(
      `SELECT id, device, place, created_at::STRING AS created_at, last_seen_at::STRING AS last_seen_at
       FROM sessions WHERE user_id = $1 ORDER BY last_seen_at DESC LIMIT 50`,
      [user.id]
    );
    const sessions = rows.map((r) => ({ ...r, current: r.id === current }));
    sessions.sort((a, b) => Number(b.current) - Number(a.current));
    res.status(200).json({ sessions });
    return;
  }

  if (req.method === 'POST') {
    if (req.body?.action === 'new') {
      const { token, sessionId } = await openSession(req, user.id);
      res.status(201).json({ token, sessionId });
      return;
    }
    if (req.body?.action === 'end-others') {
      // Without a session of its own this device could not be told apart from
      // the ones being signed out.
      if (!current) throw new HttpError(409, 'Close and reopen Ribbon, then try again.');
      const ended = await endOtherSessions(user.id, current);
      // Tokens from before v31 have no row to delete; this is what ends those.
      await q('UPDATE users SET sessions_valid_from = now() WHERE id = $1', [user.id]);
      log('info', 'auth.sessions_ended', { user_id: user.id, count: ended });
      res.status(200).json({ ended });
      return;
    }
    throw new HttpError(400, 'Unknown action');
  }

  const id = typeof req.query.id === 'string' ? req.query.id : '';
  if (id === 'current') {
    if (current) await endSession(user.id, current);
    else await registerPushToken(user.id, null);
    res.status(200).json({ ok: true });
    return;
  }
  if (!UUID.test(id)) throw new HttpError(400, 'Which device?');
  if (!(await endSession(user.id, id))) throw new HttpError(404, 'That device is already signed out');
  log('info', 'auth.session_ended', { user_id: user.id });
  res.status(200).json({ ok: true });
});
