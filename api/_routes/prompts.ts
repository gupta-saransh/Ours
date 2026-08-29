import { one, q } from '../_lib/db';
import { requirePairedUser } from '../_lib/auth';
import { publish } from '../_lib/ably';
import { notify } from '../_lib/notify';
import { encryptField, readField } from '../_lib/envelope';
import { route, requireString, HttpError } from '../_lib/respond';
import { computeStreak, type StreakState } from '../_lib/streak';
import { rotationIndexes } from '../_lib/daily-rotation';

/**
 * Daily prompt with mutual reveal. One question per day; answers stay private
 * until both partners have submitted, then both surface, forever, in history.
 * The pool is static by design (no AI, no network): deterministic selection
 * by date keeps every couple on the same question each day.
 */
export const PROMPT_POOL: string[] = [
  'What made you smile about them this week?',
  'What is a tiny habit of theirs you secretly love?',
  'Where would you take them tomorrow if money did not matter?',
  'What did you think the first time you saw them?',
  'What song reminds you of them right now?',
  'What is something they taught you without meaning to?',
  'What meal would you cook for them tonight?',
  'When did you last feel proud of them?',
  'What do you want to be doing together in five years?',
  'What is your favorite photo of the two of you, and why?',
  'What is one thing you have never told them you appreciate?',
  'Which of their laughs is your favorite?',
  'What smells like them?',
  'What would a perfect lazy Sunday together look like?',
  'What were you most nervous about early on?',
  'What is the best gift they ever gave you, big or small?',
  'What do they do better than anyone you know?',
  'Which trip together do you replay in your head?',
  'What is something new you want to try together this month?',
  'When do they look most at home?',
  'What did they say that you still think about?',
  'What would you title the movie of your relationship?',
  'What is your favorite ordinary moment with them?',
  'What do you hope never changes about them?',
  'What is one fear they helped shrink?',
  'What food will always be "yours" together?',
  'What is the kindest thing they did for a stranger?',
  'Which of their opinions changed your mind?',
  'What is your favorite thing to watch them do?',
  'When did you last laugh together until it hurt?',
  'What is a promise you want to make them today?',
  'What would you tell them on their worst day?',
  'What is a place you want to show them someday?',
  'What did you learn about love from them?',
  'What is the first thing you notice when they walk in?',
  'What small thing do they do that feels like home?',
  'What would you two do with a whole free day tomorrow?',
  'Which memory of them do you want to keep forever?',
  'What are you looking forward to together this year?',
  'What do you want to thank them for right now?',
  'What is their most underrated quality?',
  'What was your favorite date so far?',
  'What is a skill of theirs that still surprises you?',
  'What nickname of theirs is your favorite, and why?',
  'When did you know this was serious?',
  'What is a hard thing you got through together?',
  'What is your favorite way they say your name?',
  'What tradition do you want to start together?',
  'What is the best advice they ever gave you?',
  'What do you love about the way they see the world?',
  'What would you write on a note left in their pocket?',
  'What is a dream of theirs you want to help happen?',
  'What is your favorite season with them, and why?',
  'What is something silly you only do together?',
  'What do they do when they think nobody is watching?',
  'What is a moment you wish you had photographed?',
  'What would surprise your past self about the two of you?',
  'What is their superpower?',
  'What is your favorite conversation you two ever had?',
  'When do you feel closest to them?',
  'What is one thing you want to do better for them?',
  'What is a smell, sound, or taste that means "us"?',
  'What is the most spontaneous thing you did together?',
  'What are they better at than they believe?',
  'What is your favorite picture they have taken of you?',
  'What would your first date look like if you redid it today?',
  'What is a book, show, or film that feels like your story?',
  'What did their family or friends tell you about them that proved true?',
  'What is one thing about them you never want to take for granted?',
  'What made you feel taken care of recently?',
  'What is the funniest misunderstanding you two ever had?',
  'Which city feels like it belongs to you two?',
  'What do you want more of, together, this month?',
  'What did you almost not do that led you to them?',
  'What is your favorite thing they wear?',
  'What is a compliment you have been meaning to give?',
  'When were you most impressed by them?',
  'What tiny detail about them would you describe to a stranger?',
  'What is your favorite way to be greeted by them?',
  'What is something you want to ask them but have not?',
  'What would you put in a time capsule about this week?',
  'What is the most "them" thing they did lately?',
  'Which habit of yours do you think they secretly loves?',
  'What is a moment you felt truly seen by them?',
  'What is one adventure still on your list together?',
  'What do you admire about how they handle hard days?',
  'What made you choose them, again, this week?',
  'What is your favorite sound in your shared life?',
  'What is a joke only the two of you understand?',
  'What would you cook together on a rainy evening?',
  'What part of your routine together is sacred?',
  'What did you learn about yourself because of them?',
  'What is the gentlest thing they have ever said to you?',
  'What is your favorite photo you have not taken yet?',
  'When did they make an ordinary day feel special?',
  'What do you hope they know without you saying it?',
  'What are you grateful for about this exact chapter of you two?',
  'What is the next little thing you want to celebrate together?',

  // Lighter, sillier, and quicker to answer. The pool above leans earnest, and
  // a run of earnest questions starts to feel like homework; these are the ones
  // you can answer in four words on a Tuesday and still enjoy.
  'If we were a two-person band, what would we be called?',
  'What is the most ridiculous thing we have ever argued about?',
  'Which of us would last longer in a horror film, honestly?',
  'What would our reality show be called?',
  'If they were an animal for one day, which one?',
  'What is their most chaotic habit?',
  'What snack would you steal off their plate without asking?',
  'If we swapped phones for a day, what would surprise you?',
  'Which of us is more likely to cry at an advert?',
  'What is a weirdly specific thing you know they love?',
  'If we won a silly amount of money tomorrow, what is the first daft thing we buy?',
  'Which fictional couple are we most like?',
  'What is the strangest thing in our fridge right now?',
  'What is a food they eat in a way that baffles you?',
  'Which of us is the better liar?',
  'What is the most useless fact you know about them?',
  'If they had a catchphrase, what would it be?',
  'What would be on the menu at our restaurant?',
  'Which of us would get lost first without a map?',
  'What is the pettiest thing you have ever been right about?',
  'What is their signature dance move?',
  'What is the worst film we ever watched together?',
  'What would we name a boat?',
  'What is their most convincing impression?',
  'Which of us hogs the blanket, truthfully?',
  'What is a small thing that makes them irrationally happy?',
  'If they were a season, which one and why?',
  'What is the strangest compliment you have ever given them?',
  'What emoji is most them?',
  'What would our team name be at a pub quiz?',
  'What is the most niche thing they have strong opinions about?',
  'What is a sound they make that you would recognise anywhere?',
  'If we opened a shop, what would it sell?',
  'What is the silliest reason you have ever missed them?',
  'What is their order, without looking at the menu?',
  'Which of us is worse at keeping a surprise?',
  'What is the weirdest thing you find attractive about them?',
  'What would they be famous for in another life?',
  'What is a chore they secretly enjoy?',
  'Which of us would last longer without a phone?',
  'What is the most unnecessary thing we own?',
  'What is a song they will always sing along to, badly?',
  'Which of us apologises to furniture after bumping into it?',
  'What is the last thing you googled because of them?',
  'What is a hill they will die on?',
  'If they were a biscuit, which one?',
  'What is the most dramatic thing they do when they are ill?',
  'What is a trend you both quietly refuse to follow?',
  'What would we be genuinely terrible at as a team?',
  'What is the best nonsense word we have invented?',
  'Which of us gives better directions?',
  'What is something they do that you have started doing too?',
  'What is the smallest thing that has made you both laugh too hard?',
  'If our week were a weather forecast, what would it say?',
  'What is the most "us" thing that happened this week?',
  'What would you put on a badge for them to wear today?',
  'What is a rule we made up that nobody else would understand?',
  'Which of us would win an argument with a sat nav?',
  'What is the worst gift you nearly bought them?',
  'What would our fridge magnet say?',
  'Which of us is more likely to keep the receipt?',
  'What is a film they quote far too often?',
  'What is the oddest thing you two have ever eaten together?',
  'Which of us is louder in the morning?',
  'What is a talent of theirs that is completely useless?',
  'What would you title this week, if it were an episode?',
  'What is the last thing they said that made you laugh out loud?',
];

/**
 * WHY THIS IS A ROTATION AND NOT A HASH. The old version did
 * `hash(date) % pool.length`, which is a draw WITH replacement: over a
 * pool-length run it served about two thirds of the questions and repeated the
 * rest, so people kept meeting questions they had already answered while other
 * questions never came up at all. The rotation walks a fixed shuffled order, so
 * every question appears exactly once before any appears twice.
 *
 * Changing this cannot disturb history: `daily_prompts` stores the text against
 * its date on first read (ON CONFLICT DO NOTHING below), so every day that has
 * already happened keeps the question it actually asked.
 */
const PROMPT_ROTATION_SALT = 'ours-daily-prompt-v1';

export function promptIndexFor(dateStr: string, offset = 0): number {
  const [idx] = rotationIndexes(dateStr, PROMPT_POOL.length, 1, PROMPT_ROTATION_SALT, offset);
  return idx ?? 0;
}

/** At most two skips a day, and only while the question is still unanswered. */
export const MAX_SKIPS_PER_DAY = 2;

/**
 * How far this couple has run ahead of the shared rotation, counting only days
 * BEFORE the one being resolved. Skipping is what advances it, so a skipped
 * question is spent rather than merely postponed.
 *
 * Excluding the current day is what keeps history stable: a skip today can
 * never change which question yesterday asked.
 */
async function skipOffsetBefore(coupleId: string, date: string): Promise<number> {
  const row = await one<{ n: number | string }>(
    `SELECT COALESCE(sum(skips), 0)::INT4 AS n FROM couple_prompts
     WHERE couple_id = $1 AND prompt_date < $2`,
    [coupleId, date]
  ).catch(() => undefined); // pre-v28 deploy: no table yet, nobody has skipped
  return Number(row?.n ?? 0) || 0;
}

export interface TodaysPrompt {
  prompt_date: string;
  text: string;
  /** How many of the day's skips are spent. */
  skips: number;
  skipsLeft: number;
}

/**
 * The question THIS couple is being asked today.
 *
 * Per couple rather than global (it used to be one row per date for everybody)
 * because a skip has to move one couple's question without moving anyone
 * else's. Frozen on first read, exactly like the old global row was, so the
 * pool growing later cannot re-point a day that has already been answered.
 */
export async function todaysPromptFor(coupleId: string): Promise<TodaysPrompt> {
  const today = new Date().toISOString().slice(0, 10);

  const existing = await one<{ text: string; skips: number | string }>(
    `SELECT text, skips::INT4 AS skips FROM couple_prompts WHERE couple_id = $1 AND prompt_date = $2`,
    [coupleId, today]
  ).catch(() => undefined);
  if (existing) {
    const skips = Number(existing.skips) || 0;
    return { prompt_date: today, text: existing.text, skips, skipsLeft: Math.max(0, MAX_SKIPS_PER_DAY - skips) };
  }

  const offset = await skipOffsetBefore(coupleId, today);
  const text = PROMPT_POOL[promptIndexFor(today, offset)];
  // Still write the global row: it is the default question for the day and the
  // fallback that keeps pre-v28 history readable.
  await one(
    `INSERT INTO daily_prompts (prompt_date, text) VALUES ($1, $2) ON CONFLICT (prompt_date) DO NOTHING`,
    [today, PROMPT_POOL[promptIndexFor(today)]]
  ).catch(() => {});
  await one(
    `INSERT INTO couple_prompts (couple_id, prompt_date, text) VALUES ($1, $2, $3)
     ON CONFLICT (couple_id, prompt_date) DO NOTHING`,
    [coupleId, today, text]
  ).catch(() => {});

  // Re-read rather than trust the insert: two devices opening at once both try
  // to seed the row, and whichever landed first is the one that counts.
  const row = await one<{ text: string; skips: number | string }>(
    `SELECT text, skips::INT4 AS skips FROM couple_prompts WHERE couple_id = $1 AND prompt_date = $2`,
    [coupleId, today]
  ).catch(() => undefined);
  const skips = Number(row?.skips ?? 0) || 0;
  return {
    prompt_date: today,
    text: row?.text ?? text,
    skips,
    skipsLeft: Math.max(0, MAX_SKIPS_PER_DAY - skips),
  };
}

/** Kept for callers that only need the shared default (no couple in hand). */
export async function todaysPrompt(): Promise<{ prompt_date: string; text: string }> {
  const today = new Date().toISOString().slice(0, 10);
  const text = PROMPT_POOL[promptIndexFor(today)];
  await one(
    `INSERT INTO daily_prompts (prompt_date, text) VALUES ($1, $2) ON CONFLICT (prompt_date) DO NOTHING`,
    [today, text]
  );
  const row = await one<{ prompt_date: string; text: string }>(
    `SELECT prompt_date::STRING AS prompt_date, text FROM daily_prompts WHERE prompt_date = $1`,
    [today]
  );
  return row!;
}

export type SkipResult =
  | { ok: true; prompt: TodaysPrompt }
  | { ok: false; reason: 'answered' | 'partner-answered' | 'no-skips-left' };

/**
 * Deal a different question for today.
 *
 * ALLOWED ONLY WHILE THE QUESTION IS STILL UNANSWERED BY EITHER OF YOU, which
 * is the whole point: once your person has written an answer, that answer
 * belongs to that question, and swapping it out from under them would leave
 * their words attached to something they were never asked. Your own answer
 * locks it for the same reason.
 *
 * The guard is one conditional UPDATE rather than a check followed by a write,
 * so two taps at once (or both partners at once) cannot spend three skips or
 * slip past an answer that landed a moment ago.
 */
export async function skipTodaysPrompt(coupleId: string): Promise<SkipResult> {
  const today = new Date().toISOString().slice(0, 10);
  await todaysPromptFor(coupleId); // make sure the row exists to update

  const bumped = await one<{ skips: number | string }>(
    `UPDATE couple_prompts SET skips = skips + 1
     WHERE couple_id = $1 AND prompt_date = $2 AND skips < $3
       AND NOT EXISTS (
         SELECT 1 FROM daily_prompt_answers
         WHERE couple_id = $1 AND prompt_date = $2
       )
     RETURNING skips::INT4 AS skips`,
    [coupleId, today, MAX_SKIPS_PER_DAY]
  );

  if (!bumped) {
    // Say WHICH wall they hit: "you have used both skips" and "they have
    // already answered" need different words on screen.
    const answers = await q<{ user_id: string }>(
      `SELECT user_id FROM daily_prompt_answers WHERE couple_id = $1 AND prompt_date = $2`,
      [coupleId, today]
    );
    if (answers.length) return { ok: false, reason: 'partner-answered' };
    return { ok: false, reason: 'no-skips-left' };
  }

  const skips = Number(bumped.skips) || 0;
  const offset = (await skipOffsetBefore(coupleId, today)) + skips;
  const text = PROMPT_POOL[promptIndexFor(today, offset)];
  await one(`UPDATE couple_prompts SET text = $3 WHERE couple_id = $1 AND prompt_date = $2`, [
    coupleId,
    today,
    text,
  ]);
  return {
    ok: true,
    prompt: { prompt_date: today, text, skips, skipsLeft: Math.max(0, MAX_SKIPS_PER_DAY - skips) },
  };
}

// ---------------------------------------------------------------------------
// Streak. A day counts when BOTH partners answered that day's prompt. Rather
// than keep a running counter (which drifted), we recompute the whole streak
// from the mutual-day history every read; the math lives in ../_lib/streak.ts
// and is unit-tested there. Days are UTC. One grace day per Monday-to-Sunday
// week keeps a single slip alive. The couples.* streak columns are now just a
// cache for admin analytics, refreshed on each reveal.

export type { StreakState };

function todayUTC(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Every UTC day on which BOTH partners answered, ascending. The source of truth. */
async function mutualDays(coupleId: string): Promise<string[]> {
  const rows = await q<{ d: string }>(
    `SELECT prompt_date::STRING AS d FROM daily_prompt_answers
     WHERE couple_id = $1
     GROUP BY prompt_date HAVING count(*) >= 2
     ORDER BY prompt_date ASC`,
    [coupleId]
  );
  return rows.map((r) => r.d);
}

/** Read-only streak view, derived from the answer history. */
export async function streakStateFor(coupleId: string): Promise<StreakState> {
  return computeStreak(await mutualDays(coupleId), todayUTC());
}

export interface AnswerDay {
  date: string;
  /** Did I answer that day? */
  mine: boolean;
  /** Did my partner? Both true is what makes the day count. */
  theirs: boolean;
}

/**
 * Who answered on which day, for the streak screen's shared calendar. One row
 * per (day, person) collapsed into a per-day pair. Bounded to a year so the
 * payload stays small; no answer text is read, only the fact that one exists.
 */
export async function answerDaysFor(coupleId: string, userId: string): Promise<AnswerDay[]> {
  const rows = await q<{ d: string; mine: number; theirs: number }>(
    `SELECT prompt_date::STRING AS d,
            count(*) FILTER (WHERE user_id = $2)::INT AS mine,
            count(*) FILTER (WHERE user_id != $2)::INT AS theirs
     FROM daily_prompt_answers
     WHERE couple_id = $1 AND prompt_date > (now() - INTERVAL '1 year')::DATE
     GROUP BY prompt_date
     ORDER BY prompt_date ASC`,
    [coupleId, userId]
  );
  return rows.map((r) => ({ date: r.d, mine: r.mine > 0, theirs: r.theirs > 0 }));
}

/**
 * Recompute after a reveal and refresh the cached counters on the couple row
 * (admin analytics read those columns directly). Returns the fresh state.
 */
export async function advanceStreak(coupleId: string, today: string): Promise<StreakState> {
  const days = await mutualDays(coupleId);
  const state = computeStreak(days, today);
  const last = days.length ? days[days.length - 1] : null;
  await one(
    `UPDATE couples SET current_streak_days = $2, longest_streak_days = $3, last_streak_date = $4
     WHERE id = $1`,
    [coupleId, state.current, state.longest, last]
  );
  return state;
}

interface Answer {
  user_id: string;
  text: string;
  created_at: string;
}

export async function promptStateFor(coupleId: string, userId: string) {
  const prompt = await todaysPromptFor(coupleId);
  const rows = await q<Answer & { text_ct: Buffer | null }>(
    `SELECT user_id, text, text_ct, created_at FROM daily_prompt_answers
     WHERE couple_id = $1 AND prompt_date = $2`,
    [coupleId, prompt.prompt_date]
  );
  const answers = await Promise.all(
    rows.map(async ({ text_ct, ...a }) => ({ ...a, text: (await readField(coupleId, text_ct, a.text)) ?? '' }))
  );
  const mine = answers.find((a) => a.user_id === userId) ?? null;
  const theirs = answers.find((a) => a.user_id !== userId) ?? null;
  const bothAnswered = !!mine && !!theirs;
  return {
    prompt,
    myAnswer: mine ? mine.text : null,
    partnerAnswer: bothAnswered ? theirs!.text : null,
    partnerAnswered: !!theirs,
    bothAnswered,
    /** A different question is only available while nobody has answered yet. */
    canSkip: answers.length === 0 && prompt.skipsLeft > 0,
    skipsLeft: prompt.skipsLeft,
    /**
     * WHY skipping is unavailable, so the UI can say so instead of rendering
     * nothing. A control that silently disappears reads as broken: the first
     * report of this feature was "the skip button is nowhere to be seen", and
     * it was working correctly the whole time, just invisible with no reason
     * given. The server owns the rule, so the server names the reason too
     * rather than leaving the client to re-derive it and drift.
     */
    skipBlocked:
      answers.length === 0 && prompt.skipsLeft > 0
        ? null
        : answers.length > 0
          ? ('answered' as const)
          : ('spent' as const),
  };
}

/** GET/POST /api/prompt/today · GET /api/prompt/history?before=&limit= */
export default route(['GET', 'POST'], async (req, res) => {
  const user = await requirePairedUser(req);
  const isHistory = (req.url ?? '').split('?')[0].endsWith('/history');

  if (isHistory) {
    const before = typeof req.query.before === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.before)
      ? req.query.before
      : '9999-12-31';
    // COALESCE onto the couple's own question first: once skipping exists, the
    // shared `daily_prompts` row is only the day's DEFAULT, and a couple that
    // skipped answered something else. Falling back to it keeps every pre-v28
    // answer (written before couple_prompts existed) resolving as before.
    const rows = await q(
      `SELECT a.prompt_date::STRING AS prompt_date,
              COALESCE(cp.text, p.text) AS prompt, a.user_id, a.text, a.text_ct
       FROM daily_prompt_answers a
       JOIN daily_prompts p ON p.prompt_date = a.prompt_date
       LEFT JOIN couple_prompts cp
         ON cp.couple_id = a.couple_id AND cp.prompt_date = a.prompt_date
       WHERE a.couple_id = $1 AND a.prompt_date < $2
         AND (SELECT count(*) FROM daily_prompt_answers b
              WHERE b.couple_id = a.couple_id AND b.prompt_date = a.prompt_date) = 2
       ORDER BY a.prompt_date DESC, a.created_at ASC
       LIMIT 40`,
      [user.couple_id, before]
    );
    // Group the row pairs into one entry per date, decrypting each answer.
    const byDate = new Map<string, { prompt_date: string; prompt: string; answers: { user_id: string; text: string }[] }>();
    for (const r of rows as any[]) {
      const entry =
        byDate.get(r.prompt_date) ??
        ({ prompt_date: r.prompt_date, prompt: r.prompt, answers: [] } as {
          prompt_date: string;
          prompt: string;
          answers: { user_id: string; text: string }[];
        });
      entry.answers.push({ user_id: r.user_id, text: (await readField(user.couple_id, r.text_ct, r.text)) ?? '' });
      byDate.set(r.prompt_date, entry);
    }
    res.status(200).json({ entries: [...byDate.values()] });
    return;
  }

  if (req.method === 'GET') {
    // ?days=1 adds the per-day answer history the streak screen's calendar
    // needs. Off by default so the prompt card stays a light request.
    const wantDays = req.query.days === '1';
    const [state, streak, days] = await Promise.all([
      promptStateFor(user.couple_id, user.id),
      streakStateFor(user.couple_id),
      wantDays ? answerDaysFor(user.couple_id, user.id) : Promise.resolve(undefined),
    ]);
    res.status(200).json({ ...state, streak, ...(days ? { days } : {}) });
    return;
  }

  // POST /api/prompt/skip: deal a different question for today.
  if ((req.url ?? '').split('?')[0].endsWith('/skip')) {
    const result = await skipTodaysPrompt(user.couple_id);
    if (!result.ok) {
      const message =
        result.reason === 'no-skips-left'
          ? 'You have used both of today’s skips'
          : 'Someone has answered already, so today’s question stays';
      throw new HttpError(409, message);
    }
    // The partner may be looking at the card right now; the question changing
    // under them without warning would be worse than a refetch.
    await publish(user.couple_id, 'prompt.skipped', {
      prompt_date: result.prompt.prompt_date,
      by: user.id,
    });
    res.status(200).json(await promptStateFor(user.couple_id, user.id));
    return;
  }

  // POST: submit today's answer. One submission per person per day.
  const answerText = requireString(req.body?.text, 'Answer', 2000);
  const prompt = await todaysPromptFor(user.couple_id);
  const existing = await one(
    `SELECT id FROM daily_prompt_answers WHERE couple_id = $1 AND user_id = $2 AND prompt_date = $3`,
    [user.couple_id, user.id, prompt.prompt_date]
  );
  if (existing) throw new HttpError(409, 'You already answered today');

  const answerCt = await encryptField(user.couple_id, answerText);
  await one(
    `INSERT INTO daily_prompt_answers (couple_id, user_id, prompt_date, text, text_ct) VALUES ($1, $2, $3, $4, $5)`,
    [user.couple_id, user.id, prompt.prompt_date, answerCt ? '' : answerText, answerCt]
  );

  const count = await one<{ n: number }>(
    `SELECT count(*)::int AS n FROM daily_prompt_answers WHERE couple_id = $1 AND prompt_date = $2`,
    [user.couple_id, prompt.prompt_date]
  );
  let streak: StreakState | null = null;
  if ((count?.n ?? 0) >= 2) {
    streak = await advanceStreak(user.couple_id, prompt.prompt_date);
    await publish(user.couple_id, 'prompt.revealed', { prompt_date: prompt.prompt_date });
    await notify(user.couple_id, user.id, 'prompt', 'You both answered today’s prompt');
  } else {
    await publish(user.couple_id, 'prompt.answered', { prompt_date: prompt.prompt_date, by: user.id });
    await notify(user.couple_id, user.id, 'prompt', 'A new answer is waiting for yours');
  }

  res.status(201).json({
    ...(await promptStateFor(user.couple_id, user.id)),
    streak: streak ?? (await streakStateFor(user.couple_id)),
  });
});
