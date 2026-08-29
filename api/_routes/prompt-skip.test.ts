import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Skipping the daily prompt. The rules that matter:
 *
 *  - twice a day, no more;
 *  - ONLY while neither of you has answered. Once an answer exists it belongs
 *    to that question, and swapping the question out would leave their words
 *    attached to something they were never asked;
 *  - a skipped question is SPENT, not postponed: the couple's cursor moves past
 *    it, so it cannot resurface later in the lap;
 *  - the guard is one conditional UPDATE, so two taps at once cannot spend a
 *    third skip or slip past an answer that landed a moment ago.
 */

const h = vi.hoisted(() => ({
  calls: [] as { text: string; params: unknown[] }[],
  existing: undefined as { text: string; skips: number | string } | undefined,
  priorSkips: 0 as number | string,
  bumpTo: undefined as { skips: number | string } | undefined,
  answers: [] as { user_id: string }[],
  published: [] as { event: string; data: any }[],
}));

vi.mock('../_lib/auth', () => ({
  requirePairedUser: vi.fn(async () => ({ id: 'user-A', couple_id: 'couple-1', display_name: 'Ana' })),
}));
vi.mock('../_lib/ably', () => ({
  publish: vi.fn(async (_cid: string, event: string, data: unknown) => {
    h.published.push({ event, data });
  }),
}));
vi.mock('../_lib/notify', () => ({ notify: vi.fn(async () => {}) }));
vi.mock('../_lib/envelope', () => ({
  encryptField: vi.fn(async () => null),
  readField: vi.fn(async (_c: string, _ct: unknown, plain: string) => plain),
}));
vi.mock('../_lib/db', () => ({
  one: vi.fn(async (text: string, params: unknown[] = []) => {
    h.calls.push({ text, params });
    if (text.includes('SELECT text, skips')) return h.existing;
    if (text.includes('sum(skips)')) return { n: h.priorSkips };
    if (text.includes('UPDATE couple_prompts SET skips')) return h.bumpTo;
    return undefined;
  }),
  q: vi.fn(async (text: string) => {
    h.calls.push({ text, params: [] });
    if (text.includes('FROM daily_prompt_answers')) return h.answers;
    return [];
  }),
}));

import { MAX_SKIPS_PER_DAY, skipTodaysPrompt, PROMPT_POOL, promptIndexFor } from './prompts';

beforeEach(() => {
  h.calls.length = 0;
  h.published.length = 0;
  h.existing = { text: 'the current question', skips: 0 };
  h.priorSkips = 0;
  h.bumpTo = { skips: 1 };
  h.answers = [];
});

describe('the skip guard', () => {
  it('refuses to skip once an answer exists, and says which wall was hit', async () => {
    h.bumpTo = undefined; // the conditional UPDATE matched nothing
    h.answers = [{ user_id: 'user-B' }];
    const res = await skipTodaysPrompt('couple-1');
    expect(res).toEqual({ ok: false, reason: 'partner-answered' });
  });

  it('reports a spent allowance differently from an answered question', async () => {
    h.bumpTo = undefined;
    h.answers = []; // nobody answered, so the block must be the cap
    const res = await skipTodaysPrompt('couple-1');
    expect(res).toEqual({ ok: false, reason: 'no-skips-left' });
  });

  it('puts the answer check INSIDE the update, not before it', async () => {
    // A check-then-write would let an answer land in the gap and be orphaned.
    await skipTodaysPrompt('couple-1');
    const update = h.calls.find((c) => c.text.includes('UPDATE couple_prompts SET skips'))!;
    expect(update.text).toContain('NOT EXISTS');
    expect(update.text).toContain('daily_prompt_answers');
  });

  it('caps the allowance in the same statement', async () => {
    await skipTodaysPrompt('couple-1');
    const update = h.calls.find((c) => c.text.includes('UPDATE couple_prompts SET skips'))!;
    expect(update.text).toContain('skips < $3');
    expect(update.params).toContain(MAX_SKIPS_PER_DAY);
  });

  it('allows exactly two a day', () => {
    expect(MAX_SKIPS_PER_DAY).toBe(2);
  });
});

describe('what the skip actually deals', () => {
  it('hands back a different question and the remaining allowance', async () => {
    const res = await skipTodaysPrompt('couple-1');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.prompt.text).not.toBe('the current question');
    expect(PROMPT_POOL).toContain(res.prompt.text);
    expect(res.prompt.skips).toBe(1);
    expect(res.prompt.skipsLeft).toBe(1);
  });

  it('reports no allowance left after the second skip', async () => {
    h.bumpTo = { skips: 2 };
    const res = await skipTodaysPrompt('couple-1');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.prompt.skipsLeft).toBe(0);
  });

  it('spends the question rather than postponing it', async () => {
    // Skipping advances the couple's own position in the shared rotation, so
    // the skipped question is behind them, not queued up for next week.
    const date = '2026-09-01';
    const base = promptIndexFor(date, 0);
    const afterOne = promptIndexFor(date, 1);
    const afterTwo = promptIndexFor(date, 2);
    expect(new Set([base, afterOne, afterTwo]).size).toBe(3);
    // And tomorrow, carrying those two skips, still does not re-deal them.
    const tomorrowWithSkips = promptIndexFor('2026-09-02', 2);
    expect([base, afterOne, afterTwo]).not.toContain(tomorrowWithSkips);
  });

  it('survives the int8-as-string wire type on the skip counter', async () => {
    // CockroachDB INT is INT8 and the driver returns it as a string; `"1" + 1`
    // would quietly become "11" and blow past the cap.
    h.bumpTo = { skips: '2' };
    const res = await skipTodaysPrompt('couple-1');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.prompt.skips).toBe(2);
    expect(res.prompt.skipsLeft).toBe(0);
  });

  it('counts only earlier days when working out how far ahead they are', async () => {
    // A skip today must never change which question yesterday asked.
    await skipTodaysPrompt('couple-1');
    const offsetRead = h.calls.find((c) => c.text.includes('sum(skips)'))!;
    expect(offsetRead.text).toContain('prompt_date < $2');
    expect(offsetRead.text).not.toContain('prompt_date <= $2');
  });
});

/**
 * The UI has to be able to say WHY it cannot skip. The first report of this
 * feature was "the skip button is nowhere to be seen" when the rule was working
 * perfectly: the partner had answered, so the control correctly hid itself and
 * said nothing at all, which is indistinguishable from broken.
 */
describe('why skipping is unavailable', () => {
  it('names the reason as "answered" once someone has answered', async () => {
    const { promptStateFor } = await import('./prompts');
    h.answers = [{ user_id: 'user-B' }];
    const state = await promptStateFor('couple-1', 'user-A');
    expect(state.canSkip).toBe(false);
    expect(state.skipBlocked).toBe('answered');
  });

  it('names it "spent" when both skips are gone but nobody has answered', async () => {
    const { promptStateFor } = await import('./prompts');
    h.answers = [];
    h.existing = { text: 'q', skips: 2 };
    const state = await promptStateFor('couple-1', 'user-A');
    expect(state.canSkip).toBe(false);
    expect(state.skipBlocked).toBe('spent');
  });

  it('names no reason at all while skipping is actually available', async () => {
    const { promptStateFor } = await import('./prompts');
    h.answers = [];
    h.existing = { text: 'q', skips: 0 };
    const state = await promptStateFor('couple-1', 'user-A');
    expect(state.canSkip).toBe(true);
    expect(state.skipBlocked).toBeNull();
  });

  it('prefers "answered" over "spent" when both are true', async () => {
    // An answer is the more useful thing to tell someone: the skips would have
    // reset tomorrow anyway, but the answer is why THIS question is staying.
    const { promptStateFor } = await import('./prompts');
    h.answers = [{ user_id: 'user-B' }];
    h.existing = { text: 'q', skips: 2 };
    const state = await promptStateFor('couple-1', 'user-A');
    expect(state.skipBlocked).toBe('answered');
  });
});
