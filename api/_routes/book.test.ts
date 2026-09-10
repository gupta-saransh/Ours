import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The Book route. See PRD-the-book.md §5.3 and §9.
 *
 * Most of these are PRIVACY guards, and they are the reason this file exists.
 * The Book is the one surface that sweeps every table for content, so a
 * forgotten filter here does not render slightly wrong, it publishes something
 * private into a permanent keepsake. The three that matter:
 *
 *   - chat is never touched (so secret chat is structurally unreachable)
 *   - wishlist_items is never touched (secret gift plans would spoil surprises)
 *   - a prompt answered by only one partner never appears
 */

const h = vi.hoisted(() => ({
  sql: [] as { text: string; params: unknown[] }[],
  reply: new Map<string, any[]>(),
}));

vi.mock('../_lib/db', () => ({
  q: vi.fn(async (text: string, params: unknown[]) => {
    h.sql.push({ text, params });
    for (const [needle, rows] of h.reply) if (text.includes(needle)) return rows;
    return [];
  }),
  one: vi.fn(async () => undefined),
}));

vi.mock('../_lib/auth', () => ({
  requirePairedUser: vi.fn(async () => ({ id: 'user-A', couple_id: 'couple-1' })),
}));

// Encryption off: readField falls through to the plaintext column, which is
// exactly how the deployed app behaves without a master key.
vi.mock('../_lib/envelope', () => ({
  readField: vi.fn(async (_cid: string, _ct: unknown, plain: string) => plain ?? ''),
}));

vi.mock('../_lib/log', () => ({
  log: vi.fn(),
  logContext: vi.fn(),
  errorFields: vi.fn(() => ({})),
  endpointHost: vi.fn(() => undefined),
  // route() flushes after the response is written; without this every call
  // fails inside the wrapper rather than in the handler.
  flushLogs: vi.fn(async () => {}),
}));

import book from './book';

function call(query: Record<string, string> = {}) {
  const res: any = {
    statusCode: 0,
    body: undefined,
    setHeader: vi.fn(),
    status(c: number) { this.statusCode = c; return this; },
    json(b: unknown) { this.body = b; return this; },
    end() { return this; },
  };
  const req: any = { method: 'GET', url: '/api/book', query, headers: {} };
  return book(req, res).then(() => res);
}

const allSql = () => h.sql.map((s) => s.text).join('\n');

beforeEach(() => {
  h.sql.length = 0;
  h.reply.clear();
});

describe('privacy: what the Book must never read', () => {
  it('never queries the messages table, so chat cannot leak in', async () => {
    h.reply.set('memories', [{ d: '2026-09-01', kind: 'memory' }]);
    await call();
    await call({ month: '2026-09' });
    await call({ day: '2026-09-01' });
    expect(allSql()).not.toMatch(/\bmessages\b/);
  });

  it('never queries wishlist_items, whose secret rows would spoil gifts', async () => {
    h.reply.set('memories', [{ d: '2026-09-01', kind: 'memory' }]);
    await call();
    await call({ month: '2026-09' });
    await call({ day: '2026-09-01' });
    expect(allSql()).not.toContain('wishlist_items');
  });

  it('excludes capsules that have not reached their reveal date', async () => {
    await call({ day: '2026-09-01' });
    const sealed = h.sql.filter((s) => /FROM (memories|love_notes)/.test(s.text));
    expect(sealed.length).toBeGreaterThan(0);
    for (const s of sealed) expect(s.text).toContain('sealed_until');
  });

  it('only shows a prompt once BOTH partners answered', async () => {
    const promptSql = () => h.sql.find((s) => s.text.includes('daily_prompt_answers'))!;
    await call({ day: '2026-09-01' });
    expect(promptSql().text).toContain('= 2');
  });

  it('drops a prompt row pair that is not actually a pair', async () => {
    // One answer present: the page must carry no prompt at all.
    h.reply.set('daily_prompt_answers a', [
      { prompt: 'Q?', user_id: 'user-A', text: 'mine', text_ct: null },
    ]);
    const res = await call({ day: '2026-09-01' });
    expect(res.body.prompt).toBeNull();
  });

  it('shows the prompt when it is a real pair', async () => {
    h.reply.set('daily_prompt_answers a', [
      { prompt: 'Q?', user_id: 'user-A', text: 'mine', text_ct: null },
      { prompt: 'Q?', user_id: 'user-B', text: 'theirs', text_ct: null },
    ]);
    const res = await call({ day: '2026-09-01' });
    expect(res.body.prompt).toEqual({
      text: 'Q?',
      answers: [
        { author_id: 'user-A', text: 'mine' },
        { author_id: 'user-B', text: 'theirs' },
      ],
    });
  });

  it('scopes every query to the caller couple', async () => {
    h.reply.set('memories', [{ d: '2026-09-01', kind: 'memory' }]);
    await call({ month: '2026-09' });
    for (const s of h.sql) expect(s.params[0]).toBe('couple-1');
  });
});

describe('input validation, since these reach SQL date literals', () => {
  // route() turns an HttpError into a real 4xx response, so the observable
  // behaviour is the status code, and crucially that NO query ran.
  const refused = async (query: Record<string, string>) => {
    h.sql.length = 0;
    const res = await call(query);
    expect(res.statusCode).toBe(400);
    expect(h.sql).toHaveLength(0);
  };

  it('refuses a malformed day', async () => {
    await refused({ day: "2026-09-01'; DROP TABLE users --" });
    await refused({ day: '2026-9-1' });
  });

  it('refuses a malformed month', async () => {
    await refused({ month: '2026-13' });
    await refused({ month: '2026' });
  });

  it('refuses a day that does not exist', async () => {
    await refused({ day: '2026-02-30' });
  });
});

describe('the reading list', () => {
  it('groups written days into sections and reports consistency', async () => {
    h.reply.set('UNION ALL', [
      { d: '2026-09-01', kind: 'memory' },
      { d: '2026-09-01', kind: 'note' },
      { d: '2026-09-03', kind: 'answer' },
    ]);
    const res = await call();
    expect(res.body.firstDay).toBe('2026-09-01');
    const section = res.body.index.find((e: any) => e.type === 'section' && e.month === '2026-09');
    expect(section).toMatchObject({ writtenDays: 2, items: 3 });
    expect(res.body.consistency.weeksWritten).toBeGreaterThanOrEqual(1);
  });

  it('returns an empty book rather than failing when there is nothing yet', async () => {
    const res = await call();
    expect(res.body).toMatchObject({ firstDay: null, index: [] });
    expect(res.body.consistency.runWeeks).toBe(0);
  });
});

describe('a section', () => {
  it('returns full seven-day chapters with at most one cover each', async () => {
    h.reply.set('row_number() OVER', [{ d: '2026-09-02', thumb_data: 'data:image/jpeg;base64,AAA' }]);
    const res = await call({ month: '2026-09' });
    expect(res.body.month).toBe('2026-09');
    for (const c of res.body.chapters) expect(c.days).toHaveLength(7);
    const withCover = res.body.chapters.filter((c: any) => c.cover);
    expect(withCover).toHaveLength(1);
    // 2 Sept 2026 is a Wednesday, so its chapter opens on Monday the 31st.
    expect(withCover[0].start).toBe('2026-08-31');
  });

  it('keeps the section view light: it asks for covers per week, not per day', async () => {
    await call({ month: '2026-09' });
    const cover = h.sql.find((s) => s.text.includes('thumb_data'))!;
    expect(cover.text).toContain('row_number() OVER');
    expect(cover.text).toContain("PARTITION BY date_trunc('week'");
  });
});
