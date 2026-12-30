import { one } from '../_lib/db';
import { verifyPassword, USER_COLUMNS } from '../_lib/auth';
import { openSession } from '../_lib/sessions';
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
  // Its own session, beside any others: signing in here no longer signs you out
  // elsewhere. Settings > Signed-in devices is where the others are ended.
  const { token } = await openSession(req, user.id as string);

  res.status(200).json({ token, user });
});
