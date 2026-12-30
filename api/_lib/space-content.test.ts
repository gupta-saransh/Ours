import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  JOIN_MOVES,
  JOIN_STAYS,
  PERSON_DELETES,
  SPACE_TABLES,
  deletePerson,
  deleteSpace,
  moveContent,
  planPromptMoves,
  scrubSnapshot,
} from './space-content';

/** Every table in the real schema with its columns, so the lists cannot fall behind it. */
function schemaTables(): Map<string, Set<string>> {
  const sql = readFileSync('db/schema.sql', 'utf8').replace(/--.*$/gm, '');
  const tables = new Map<string, Set<string>>();
  for (const m of sql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\);/g)) {
    tables.set(m[1], new Set([...m[2].matchAll(/^\s+([a-z_0-9]+)\s/gm)].map((c) => c[1])));
  }
  for (const m of sql.matchAll(/ALTER TABLE (\w+) ADD COLUMN IF NOT EXISTS (\w+)/g)) tables.get(m[1])?.add(m[2]);
  return tables;
}

const schema = schemaTables();
const OWNER_COLUMNS = ['author_id', 'sender_id', 'user_id', 'owner_id', 'added_by', 'proposer_id', 'created_by', 'actor_id'];

describe('the lists cover the schema', () => {
  const spaceTables = [...schema].filter(([t, cols]) => t !== 'users' && cols.has('couple_id')).map(([t]) => t);

  it('reads the schema at all', () => {
    expect(spaceTables.length).toBeGreaterThan(15);
  });

  it('deletes every table that belongs to a space', () => {
    expect(spaceTables.filter((t) => !SPACE_TABLES.includes(t))).toEqual([]);
  });

  it('deletes every table that belongs to a person', () => {
    const covered = new Set(PERSON_DELETES.map((d) => d.table));
    const personal = [...schema].filter(([, cols]) => OWNER_COLUMNS.some((c) => cols.has(c))).map(([t]) => t);
    // challenges.created_by: the duel is shared, so it is ended, not deleted.
    expect(personal.filter((t) => !covered.has(t) && t !== 'challenges')).toEqual([]);
  });

  it('has decided, for every space table, whether it moves on a join', () => {
    const decided = new Set([...JOIN_MOVES.map((m) => m.table), ...Object.keys(JOIN_STAYS), 'daily_prompt_answers']);
    expect(spaceTables.filter((t) => !decided.has(t))).toEqual([]);
  });

  it('re-encrypts every encrypted column on a table that moves', () => {
    for (const { table, ct } of JOIN_MOVES) {
      const encrypted = [...schema.get(table)!].filter((c) => c.endsWith('_ct')).sort();
      expect([table, [...(ct ?? [])].sort()]).toEqual([table, encrypted]);
    }
  });
});

describe('planPromptMoves', () => {
  const mine = (date: string, question: string | null) => ({ id: `a-${date}`, date, question });

  it('brings the answer and its question when nobody there answered that day', () => {
    expect(planPromptMoves([mine('2026-01-01', 'Q1')], [])).toEqual({
      moveIds: ['a-2026-01-01'],
      questions: [{ date: '2026-01-01', text: 'Q1' }],
      leftBehind: 0,
    });
  });

  it('pairs two answers to the same question', () => {
    const plan = planPromptMoves([mine('2026-01-01', 'Q1')], [{ date: '2026-01-01', question: 'Q1' }]);
    expect(plan).toEqual({ moveIds: ['a-2026-01-01'], questions: [], leftBehind: 0 });
  });

  it('never puts an answer under a question its author was not asked', () => {
    const plan = planPromptMoves([mine('2026-01-01', 'Q1')], [{ date: '2026-01-01', question: 'Q2' }]);
    expect(plan).toEqual({ moveIds: [], questions: [], leftBehind: 1 });
  });
});

describe('scrubSnapshot', () => {
  it('keeps only photos provably from the partner who stays, and no unattributed notes', () => {
    const snap = { gallery: [{ id: 'gone' }, { id: 'kept' }], notes: ['whose words?'] };
    expect(scrubSnapshot(snap, new Set(['kept']))).toEqual({ gallery: [{ id: 'kept' }], notes: [] });
  });
});

/** Records statements; `answer` supplies rows for the ones that matter. */
function fakeDb(answer: (sql: string) => any[] = () => []) {
  const calls: { sql: string; params: unknown[] }[] = [];
  return {
    calls,
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return { rows: answer(sql) };
    },
  };
}

const ALL = new Set([...schema.keys()]);

describe('deleting', () => {
  it('destroys secret message keys before the messages they open', async () => {
    for (const run of [
      (db: any) => deletePerson(db, ALL, 'u', 'c'),
      (db: any) => deleteSpace(db, ALL, 'c'),
    ]) {
      const db = fakeDb();
      await run(db);
      const at = (t: string) => db.calls.findIndex((c) => c.sql.startsWith(`DELETE FROM ${t} `));
      expect(at('secret_message_keys')).toBeGreaterThanOrEqual(0);
      expect(at('secret_message_keys')).toBeLessThan(at('messages'));
    }
  });

  it('never names a table that has not been migrated yet', async () => {
    const db = fakeDb();
    const old = new Set(['users', 'couples', 'memories']);
    await deletePerson(db, old, 'u', 'c');
    await deleteSpace(db, old, 'c');
    expect(db.calls.some((c) => /duel_|challenges|todos|secret_/.test(c.sql))).toBe(false);
  });
});

describe('moveContent', () => {
  it('re-encrypts moved rows, and one unreadable value does not sink the join', async () => {
    const good = Buffer.from('good');
    const bad = Buffer.from('bad');
    const db = fakeDb((sql) =>
      sql.includes('title_ct') && sql.includes('FROM todos')
        ? [
            { id: 't1', title_ct: good },
            { id: 't2', title_ct: bad },
          ]
        : []
    );
    await moveContent(db, ALL, 'u', 'old', 'new', (b) => {
      if (b === bad) throw new Error('auth failed');
      return Buffer.from('resealed');
    });
    const writes = db.calls.filter((c) => c.sql.startsWith('UPDATE todos SET title_ct'));
    expect(writes.map((w) => w.params)).toEqual([['t1', Buffer.from('resealed')]]);
    expect(db.calls.some((c) => c.sql.startsWith('UPDATE todos SET couple_id'))).toBe(true);
  });
});
