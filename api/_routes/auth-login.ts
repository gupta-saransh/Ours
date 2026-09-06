import { one, q } from '../_lib/db';
import { verifyPassword, signSession, USER_COLUMNS } from '../_lib/auth';
import { log } from '../_lib/log';
import { route, requireString, HttpError } from '../_lib/respond';

export default route(['POST'], async (req, res) => {
  const email = requireString(req.body?.email, 'Email', 320).toLowerCase();
  const password = requireString(req.body?.password, 'Password', 200);

  const row = await one<{ password_hash: string } & Record<string, unknown>>(
    `SELECT ${USER_COLUMNS}, password_hash FROM users WHERE email = $1`,
    [email]
  );
  if (!row || !verifyPassword(password, row.password_hash)) {
    throw new HttpError(401, 'Email or password is incorrect');
  }
  const { password_hash: _ph, ...user } = row;
  const userId = user.id as string;
  const { token, issuedAt } = signSession(userId);

  // One device at a time: this sign-in ends every session that came before it.
  // Stamped at the new token's own iat, not now(), so a database clock running
  // ahead of the API cannot revoke the token this very response is handing back.
  // Best effort on purpose, and catch-guarded for a deploy that landed before
  // the v29 migration: failing to revoke the old sessions is a far smaller
  // problem than refusing to let somebody sign in at all.
  try {
    await q('UPDATE users SET sessions_valid_from = to_timestamp($2) WHERE id = $1', [userId, issuedAt]);
  } catch {
    log('warn', 'auth.session_revoke_failed', { user_id: userId });
  }

  res.status(200).json({ token, user });
});
