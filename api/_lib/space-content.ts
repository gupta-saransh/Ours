/**
 * Who owns what, for the two moments that touch EVERYTHING a person made:
 * deleting an account and joining a partner's space.
 *
 * This schema has no foreign keys to content and no cascades, so nothing here
 * happens by itself: a table missing from these lists is a table whose rows
 * silently survive an account deletion, or are silently stranded (and, since
 * the old space's key goes with it, unreadable) when two people pair up. Both
 * really happened, because each route kept its own short list and every feature
 * added after them was forgotten. So the lists live here, once, and
 * space-content.test.ts reads db/schema.sql and fails when a new table is in
 * neither.
 */

/** The slice of a pg client these helpers need. */
export interface Db {
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

/**
 * Tables that exist right now. A deploy can land before `npm run migrate`, and
 * a statement naming a missing table aborts the whole transaction, so steps for
 * absent tables are skipped. Checked up front rather than by swallowing errors,
 * because an account deletion that quietly failed halfway would be a lie.
 */
export async function existingTables(db: Db): Promise<Set<string>> {
  const { rows } = await db.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`
  );
  return new Set(rows.map((r) => r.table_name as string));
}

/* ----------------------------- deleting a space ----------------------------- */

/** Every table holding content that belongs to a space. */
export const SPACE_TABLES = [
  // Keys first: destroying one is what makes a secret message unrecoverable.
  'secret_message_keys',
  'memory_comments',
  'memories',
  'love_notes',
  'messages',
  'todos',
  'milestones',
  'notifications',
  'bucket_items',
  'wishlist_items',
  'date_proposals',
  'date_ideas',
  'daily_prompt_answers',
  'daily_game_answers',
  'couple_prompts',
  'weekly_reflections',
  'duel_entries',
  'duel_players',
  'challenges',
  // Removed feature, but its table (and rows) still exist in production.
  'picture_night_guesses',
];

/** Hearts and reactions carry no couple_id, only the id of what they are on. */
const CHILD_ROWS = [
  { table: 'message_reactions', key: 'message_id', parent: 'messages' },
  { table: 'comment_hearts', key: 'comment_id', parent: 'memory_comments' },
  { table: 'memory_hearts', key: 'memory_id', parent: 'memories' },
  { table: 'note_hearts', key: 'note_id', parent: 'love_notes' },
];

/** Remove a space and everything in it. Its members must already be gone. */
export async function deleteSpace(db: Db, tables: Set<string>, coupleId: string): Promise<void> {
  for (const c of CHILD_ROWS) {
    if (!tables.has(c.table)) continue;
    await db.query(
      `DELETE FROM ${c.table} WHERE ${c.key} IN (SELECT id FROM ${c.parent} WHERE couple_id = $1)`,
      [coupleId]
    );
  }
  for (const table of SPACE_TABLES) {
    if (tables.has(table)) await db.query(`DELETE FROM ${table} WHERE couple_id = $1`, [coupleId]);
  }
  await db.query('DELETE FROM couples WHERE id = $1', [coupleId]);
}

/* ----------------------------- deleting a person ---------------------------- */

/**
 * What to delete when one person leaves, in order: rows found through a parent
 * go before the parent does. Matched on the PERSON and not also the couple, so
 * anything stranded in an older space goes too.
 */
export const PERSON_DELETES: { table: string; where: string }[] = [
  { table: 'secret_message_keys', where: 'message_id IN (SELECT id FROM messages WHERE sender_id = $1)' },
  { table: 'message_reactions', where: 'user_id = $1 OR message_id IN (SELECT id FROM messages WHERE sender_id = $1)' },
  {
    table: 'comment_hearts',
    where: `user_id = $1 OR comment_id IN (
      SELECT id FROM memory_comments
      WHERE author_id = $1 OR memory_id IN (SELECT id FROM memories WHERE author_id = $1))`,
  },
  // Including a partner's comments on a memory that is about to disappear.
  { table: 'memory_comments', where: 'author_id = $1 OR memory_id IN (SELECT id FROM memories WHERE author_id = $1)' },
  { table: 'memory_hearts', where: 'user_id = $1 OR memory_id IN (SELECT id FROM memories WHERE author_id = $1)' },
  { table: 'note_hearts', where: 'user_id = $1 OR note_id IN (SELECT id FROM love_notes WHERE author_id = $1)' },
  { table: 'messages', where: 'sender_id = $1' },
  { table: 'memories', where: 'author_id = $1' },
  { table: 'love_notes', where: 'author_id = $1' },
  { table: 'milestones', where: 'author_id = $1' },
  { table: 'bucket_items', where: 'author_id = $1' },
  { table: 'todos', where: 'author_id = $1' },
  // Their own list goes, and so do the gifts they were planning for someone.
  { table: 'wishlist_items', where: 'owner_id = $1 OR added_by = $1' },
  { table: 'date_proposals', where: 'proposer_id = $1' },
  { table: 'date_ideas', where: 'created_by = $1' },
  { table: 'daily_prompt_answers', where: 'user_id = $1' },
  { table: 'daily_game_answers', where: 'user_id = $1' },
  { table: 'notifications', where: 'actor_id = $1' },
  { table: 'duel_entries', where: 'user_id = $1' },
  { table: 'duel_players', where: 'user_id = $1' },
  { table: 'sessions', where: 'user_id = $1' },
  { table: 'password_reset_codes', where: 'user_id = $1' },
  { table: 'picture_night_guesses', where: 'user_id = $1' },
];

/**
 * Rows that belong to somebody else and merely point at the person leaving.
 *
 * `milestones.person_id` is deliberately NOT here. Readers treat a null there
 * as "whoever wrote it", so blanking it would relabel a partner-written
 * birthday as the partner's own; an id matching nobody falls back to the title.
 */
const PERSON_UPDATES: { table: string; sql: string }[] = [
  { table: 'todos', sql: 'UPDATE todos SET assignee_id = NULL WHERE assignee_id = $1' },
  { table: 'todos', sql: 'UPDATE todos SET done_by = NULL WHERE done_by = $1' },
  { table: 'users', sql: 'UPDATE users SET referred_by = NULL WHERE referred_by = $1' },
];

interface Snapshot {
  gallery?: { id: string }[];
  notes?: string[];
}

/**
 * Strip a saved weekly recap down to what is provably the remaining partner's.
 *
 * A recap freezes PLAINTEXT copies of photos and note excerpts, so it outlives
 * the rows they came from. Photos carry their memory's id and can be matched.
 * Note excerpts carry no author at all, so they go: losing a line from a recap
 * (the partner's own note is still in the Timeline) beats keeping somebody's
 * words after they asked for them to be deleted.
 */
export function scrubSnapshot(snapshot: Snapshot | null, keepMemoryIds: Set<string>): Snapshot | null {
  if (!snapshot) return null;
  return { ...snapshot, gallery: (snapshot.gallery ?? []).filter((g) => keepMemoryIds.has(g.id)), notes: [] };
}

/**
 * Remove everything one person made, and the person. `coupleId` is the space
 * they are leaving behind for their partner, or null when there is no partner
 * (then call deleteSpace, which takes the shared rows as well).
 */
export async function deletePerson(
  db: Db,
  tables: Set<string>,
  userId: string,
  coupleId: string | null
): Promise<void> {
  if (coupleId && tables.has('weekly_reflections')) {
    const { rows: kept } = await db.query('SELECT id FROM memories WHERE couple_id = $1 AND author_id != $2', [
      coupleId,
      userId,
    ]);
    const keep = new Set(kept.map((r) => r.id as string));
    const { rows: recaps } = await db.query(
      'SELECT id, snapshot FROM weekly_reflections WHERE couple_id = $1 AND snapshot IS NOT NULL',
      [coupleId]
    );
    for (const r of recaps) {
      await db.query('UPDATE weekly_reflections SET snapshot = $2 WHERE id = $1', [
        r.id,
        JSON.stringify(scrubSnapshot(r.snapshot, keep)),
      ]);
    }
  }
  for (const { table, where } of PERSON_DELETES) {
    if (tables.has(table)) await db.query(`DELETE FROM ${table} WHERE ${where}`, [userId]);
  }
  for (const { table, sql } of PERSON_UPDATES) {
    if (tables.has(table)) await db.query(sql, [userId]);
  }
  // A duel cannot go on with one person in it.
  if (coupleId && tables.has('challenges')) {
    await db.query(
      `UPDATE challenges SET status = 'ended', ended_at = now() WHERE couple_id = $1 AND status != 'ended'`,
      [coupleId]
    );
  }
  await db.query('DELETE FROM users WHERE id = $1', [userId]);
}

/* ------------------------------ joining a space ----------------------------- */

/**
 * What moves with a person when their solo space merges into a partner's.
 * `ct` lists the columns encrypted under the OLD space's key, which must be
 * re-encrypted under the new one or they can never be read again. A new
 * encrypted column on any of these tables has to be added here.
 */
export const JOIN_MOVES: { table: string; owner: string; ct?: string[]; extra?: string }[] = [
  { table: 'memories', owner: 'author_id', ct: ['note_ct'] },
  { table: 'love_notes', owner: 'author_id', ct: ['body_ct'] },
  { table: 'memory_comments', owner: 'author_id', ct: ['body_ct'] },
  { table: 'milestones', owner: 'author_id' },
  { table: 'bucket_items', owner: 'author_id' },
  { table: 'todos', owner: 'author_id', ct: ['title_ct'] },
  // Their own list only. A gift planned for a previous partner stays behind.
  {
    table: 'wishlist_items',
    owner: 'added_by',
    ct: ['title_ct', 'url_ct', 'notes_ct'],
    extra: 'AND owner_id = $1',
  },
  { table: 'date_proposals', owner: 'proposer_id', ct: ['title_ct', 'location_ct', 'reflection_ct'] },
  { table: 'date_ideas', owner: 'created_by', ct: ['title_ct', 'location_ct'] },
  { table: 'daily_game_answers', owner: 'user_id' },
  { table: 'duel_entries', owner: 'user_id', ct: ['weight_ct', 'note_ct'] },
  { table: 'notifications', owner: 'actor_id' },
  // Handled by movePromptAnswers, which also has to carry the question.
  // (daily_prompt_answers)
  {
    table: 'weekly_reflections',
    owner: 'saved_by',
    // One recap per week per space: where the partner saved that week, theirs stays.
    extra: `AND week_start NOT IN (SELECT week_start FROM weekly_reflections WHERE couple_id = $3)`,
  },
];

/**
 * Tables that deliberately do NOT move, each with its reason, so the schema
 * test can tell "decided" from "forgotten".
 */
export const JOIN_STAYS: Record<string, string> = {
  messages: 'chat is a conversation with one particular person, not something to hand to the next',
  secret_message_keys: 'same as messages',
  couple_prompts: 'only the questions behind moved answers matter; movePromptAnswers brings those',
  challenges: 'a duel is between two people and ends with them',
  duel_players: 'same as challenges',
  picture_night_guesses: 'removed feature',
};

/** Re-encrypts one value from the old space's key to the new one's. */
export type Recrypt = (blob: Buffer) => Buffer;

async function recryptRow(db: Db, table: string, id: string, values: Record<string, Buffer | null>, recrypt: Recrypt) {
  const cols: string[] = [];
  const params: unknown[] = [id];
  for (const [col, blob] of Object.entries(values)) {
    if (!blob) continue;
    try {
      params.push(recrypt(blob));
      cols.push(`${col} = $${params.length}`);
    } catch {
      // Already unreadable under the old key: leave it rather than fail the join.
    }
  }
  if (cols.length) await db.query(`UPDATE ${table} SET ${cols.join(', ')} WHERE id = $1`, params);
}

export interface PromptAnswer {
  id: string;
  date: string;
  /** The question it was actually written for. */
  question: string | null;
}

/**
 * Which prompt answers can move, and which days need the question brought along.
 *
 * Since skipping (v28) a day's question belongs to the COUPLE, so two people
 * who were solo on the same day may have answered different ones. An answer must
 * never end up under a question its author was not asked:
 *  - nobody in the new space answered that day: move it, and its question wins;
 *  - they answered the same question: move it, and the day becomes mutual;
 *  - they answered a different one: it cannot come. There is one question a day.
 */
export function planPromptMoves(
  mine: PromptAnswer[],
  theirs: { date: string; question: string | null }[]
): { moveIds: string[]; questions: { date: string; text: string }[]; leftBehind: number } {
  const answered = new Map(theirs.map((t) => [t.date, t.question]));
  const moveIds: string[] = [];
  const questions: { date: string; text: string }[] = [];
  for (const a of mine) {
    if (answered.has(a.date)) {
      if (answered.get(a.date) === a.question) moveIds.push(a.id);
    } else {
      moveIds.push(a.id);
      if (a.question) questions.push({ date: a.date, text: a.question });
    }
  }
  return { moveIds, questions, leftBehind: mine.length - moveIds.length };
}

async function movePromptAnswers(
  db: Db,
  tables: Set<string>,
  userId: string,
  from: string,
  to: string,
  recrypt: Recrypt | null
): Promise<number> {
  const perCouple = tables.has('couple_prompts');
  const question = perCouple ? 'COALESCE(cp.text, p.text)' : 'p.text';
  const source = `FROM daily_prompt_answers a
    LEFT JOIN daily_prompts p ON p.prompt_date = a.prompt_date
    ${perCouple ? 'LEFT JOIN couple_prompts cp ON cp.couple_id = a.couple_id AND cp.prompt_date = a.prompt_date' : ''}`;

  const { rows: mine } = await db.query(
    `SELECT a.id, a.prompt_date::STRING AS date, a.text_ct, ${question} AS question ${source}
     WHERE a.couple_id = $1 AND a.user_id = $2`,
    [from, userId]
  );
  if (mine.length === 0) return 0;
  const { rows: theirs } = await db.query(
    `SELECT a.prompt_date::STRING AS date, ${question} AS question ${source} WHERE a.couple_id = $1`,
    [to]
  );

  const plan = planPromptMoves(mine, theirs);
  if (perCouple && plan.questions.length) {
    // `skips` stays at its default of 0: it steers which questions this space
    // is dealt next, and somebody else's skips must not shift that.
    await db.query(
      `INSERT INTO couple_prompts (couple_id, prompt_date, text)
       SELECT $1::UUID, q.d::DATE, q.t FROM unnest($2::STRING[], $3::STRING[]) AS q(d, t)
       ON CONFLICT (couple_id, prompt_date) DO UPDATE SET text = excluded.text`,
      [to, plan.questions.map((x) => x.date), plan.questions.map((x) => x.text)]
    );
  }
  if (recrypt) {
    const moving = new Set(plan.moveIds);
    for (const a of mine) {
      if (moving.has(a.id)) await recryptRow(db, 'daily_prompt_answers', a.id, { text_ct: a.text_ct }, recrypt);
    }
  }
  if (plan.moveIds.length) {
    await db.query('UPDATE daily_prompt_answers SET couple_id = $1 WHERE id = ANY($2::UUID[])', [to, plan.moveIds]);
  }
  return plan.leftBehind;
}

/**
 * Move everything a person made in `from` into `to`. `recrypt` is null when
 * encryption is off. Returns how many prompt answers could not come.
 */
export async function moveContent(
  db: Db,
  tables: Set<string>,
  userId: string,
  from: string,
  to: string,
  recrypt: Recrypt | null
): Promise<{ promptAnswersLeft: number }> {
  for (const { table, owner, ct, extra } of JOIN_MOVES) {
    if (!tables.has(table)) continue;
    if (recrypt && ct) {
      const { rows } = await db.query(
        `SELECT id, ${ct.join(', ')} FROM ${table}
         WHERE ${owner} = $1 AND couple_id = $2 AND (${ct.map((c) => `${c} IS NOT NULL`).join(' OR ')}) ${extra ?? ''}`,
        [userId, from]
      );
      for (const { id, ...values } of rows) await recryptRow(db, table, id, values, recrypt);
    }
    await db.query(`UPDATE ${table} SET couple_id = $3 WHERE ${owner} = $1 AND couple_id = $2 ${extra ?? ''}`, [
      userId,
      from,
      to,
    ]);
  }
  const promptAnswersLeft = await movePromptAnswers(db, tables, userId, from, to, recrypt);
  return { promptAnswersLeft };
}
