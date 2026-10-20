import { getPool } from '../_lib/db';
import { requireUser } from '../_lib/auth';
import { route } from '../_lib/respond';

/**
 * DELETE /api/auth/account — permanent.
 * Removes the user and everything they authored. If they were the last
 * member of the couple, the couple and all shared data go too.
 */
export default route(['DELETE'], async (req, res) => {
  const user = await requireUser(req);
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    if (user.couple_id) {
      await client.query('DELETE FROM memories WHERE couple_id = $1 AND author_id = $2', [user.couple_id, user.id]);
      await client.query('DELETE FROM love_notes WHERE couple_id = $1 AND author_id = $2', [user.couple_id, user.id]);
      await client.query('DELETE FROM milestones WHERE couple_id = $1 AND author_id = $2', [user.couple_id, user.id]);
    }
    // Weigh-ins and scale photos are health data: they leave with the person,
    // whatever happens to the couple. Guarded so a pre-v30 deploy can still
    // delete an account.
    await client.query('SAVEPOINT duel');
    try {
      await client.query('DELETE FROM duel_entries WHERE user_id = $1', [user.id]);
      await client.query('DELETE FROM duel_players WHERE user_id = $1', [user.id]);
      // A duel cannot go on with one person in it.
      if (user.couple_id) {
        await client.query(
          `UPDATE challenges SET status = 'ended', ended_at = now() WHERE couple_id = $1 AND status != 'ended'`,
          [user.couple_id]
        );
      }
      await client.query('RELEASE SAVEPOINT duel');
    } catch {
      await client.query('ROLLBACK TO SAVEPOINT duel');
    }
    await client.query('DELETE FROM users WHERE id = $1', [user.id]);
    if (user.couple_id) {
      const { rows } = await client.query('SELECT count(*)::int AS n FROM users WHERE couple_id = $1', [user.couple_id]);
      if (rows[0].n === 0) {
        await client.query('DELETE FROM memories WHERE couple_id = $1', [user.couple_id]);
        await client.query('DELETE FROM love_notes WHERE couple_id = $1', [user.couple_id]);
        await client.query('DELETE FROM milestones WHERE couple_id = $1', [user.couple_id]);
        await client.query('DELETE FROM couples WHERE id = $1', [user.couple_id]);
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  res.status(200).json({ ok: true });
});
