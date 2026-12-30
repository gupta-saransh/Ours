import { getPool } from '../_lib/db';
import { requireUser } from '../_lib/auth';
import { route } from '../_lib/respond';
import { deletePerson, deleteSpace, existingTables } from '../_lib/space-content';

/**
 * DELETE /api/auth/account — permanent.
 *
 * Removes the user and everything they made, wherever it lives. A partner who
 * stays keeps the space and their own things; if nobody is left, the space and
 * all of its shared data go too. Which tables that means is decided in
 * _lib/space-content.ts, the one list both this and pairing work from.
 */
export default route(['DELETE'], async (req, res) => {
  const user = await requireUser(req);
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const tables = await existingTables(client);
    // Ask for a row, never a count: CockroachDB's count(*)::int comes back from
    // the driver as the STRING '0', so the `=== 0` that used to sit here was
    // never true and every emptied space was left behind.
    const { rows: partners } = user.couple_id
      ? await client.query('SELECT id FROM users WHERE couple_id = $1 AND id != $2 LIMIT 1', [user.couple_id, user.id])
      : { rows: [] };
    const partnerStays = partners.length > 0;

    await deletePerson(client, tables, user.id, partnerStays ? user.couple_id : null);
    if (user.couple_id && !partnerStays) await deleteSpace(client, tables, user.couple_id);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  res.status(200).json({ ok: true });
});
