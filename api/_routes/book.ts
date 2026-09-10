import { q } from '../_lib/db';
import { requirePairedUser } from '../_lib/auth';
import { readField } from '../_lib/envelope';
import { route, HttpError } from '../_lib/respond';
import {
  bookConsistency,
  buildBookIndex,
  chaptersForMonth,
  isValidDay,
  isValidMonth,
  milestoneOccurrences,
  monthBounds,
  monthOf,
  type MilestoneSeed,
  type SectionSummary,
} from '../_lib/book';

/**
 * The Book. See PRD-the-book.md.
 *
 *   page = a day, chapter = a week, section = a month.
 *
 * ONE endpoint with three views, because the router only resolves two path
 * segments (`a/b` and `a/:id`), so `book/month/2026-09` could never match.
 *
 *   GET /api/book                    the reading list + consistency
 *   GET /api/book?month=YYYY-MM      one section: its chapters and their days
 *   GET /api/book?day=YYYY-MM-DD     one page
 *
 * WHAT IS DELIBERATELY NOT HERE, and must stay that way:
 *
 *   messages         Chat is excluded outright, by the founder's decision and
 *                    on the evidence: 723 messages, 22 ever hearted. A book
 *                    that collated chat would be two thirds "ok" and "lol".
 *                    Secret chat is therefore structurally unreachable too,
 *                    which is the strongest possible guarantee for it.
 *   wishlist_items   NEVER queried. `secret` rows are gift plans hidden from
 *                    their owner FOREVER, so collating this table would spoil
 *                    surprises. The shared `bucket_items` wishes have no such
 *                    flag and are safe; these two are easy to confuse.
 *   sealed content   A capsule that has not reached its reveal date stays out
 *                    entirely, or the book spoils it.
 *   half-answered    A daily prompt is private until BOTH partners answer. The
 *                    HAVING count(*) = 2 below is what keeps the book from
 *                    leaking a partner's unrevealed answer.
 *
 * Nothing here is stored. A page exists because content exists on that day, so
 * there is no backfill, and the book cannot drift from what the couple made.
 */

/** Days that carry content, with what is on them. Never touches chat or wishlists. */
const CONTENT_DAYS = `
  SELECT COALESCE(memory_date, created_at::DATE)::STRING AS d, 'memory' AS kind
    FROM memories
   WHERE couple_id = $1 AND (sealed_until IS NULL OR sealed_until <= now()::DATE)
  UNION ALL
  SELECT created_at::DATE::STRING, 'note'
    FROM love_notes
   WHERE couple_id = $1 AND (sealed_until IS NULL OR sealed_until <= now()::DATE)
  UNION ALL
  SELECT d::STRING, 'answer' FROM (
    SELECT prompt_date AS d FROM daily_prompt_answers
     WHERE couple_id = $1 GROUP BY prompt_date HAVING count(*) = 2
  ) mutual
  UNION ALL
  SELECT completed_at::DATE::STRING, 'wish'
    FROM bucket_items
   WHERE couple_id = $1 AND done AND completed_at IS NOT NULL
  UNION ALL
  SELECT completed_at::DATE::STRING, 'date'
    FROM date_proposals
   WHERE couple_id = $1 AND completed_at IS NOT NULL`;

const todayUTC = () => new Date().toISOString().slice(0, 10);

/**
 * Every written day for a couple, plus the milestone occurrences that fall
 * inside the book's range.
 *
 * The range matters: milestones recur, and a birthday dated 1995 would drag the
 * book's first page back thirty years and bury the real content under three
 * hundred empty months. The book begins at the couple's first actual content.
 */
export async function writtenDaysFor(coupleId: string): Promise<Map<string, number>> {
  const [rows, milestones] = await Promise.all([
    q<{ d: string; kind: string }>(CONTENT_DAYS, [coupleId]),
    q<MilestoneSeed>(
      `SELECT id::STRING AS id, title, date::STRING AS date, kind FROM milestones WHERE couple_id = $1`,
      [coupleId]
    ).catch(() => [] as MilestoneSeed[]),
  ]);

  const counts = new Map<string, number>();
  for (const r of rows) {
    if (!isValidDay(r.d)) continue;
    counts.set(r.d, (counts.get(r.d) ?? 0) + 1);
  }
  if (counts.size === 0) return counts;

  const first = [...counts.keys()].sort()[0];
  for (const occ of milestoneOccurrences(milestones, first, todayUTC())) {
    counts.set(occ.date, (counts.get(occ.date) ?? 0) + 1);
  }
  return counts;
}

export default route(['GET'], async (req, res) => {
  const user = await requirePairedUser(req);
  const cid = user.couple_id;
  const month = req.query.month;
  const day = req.query.day;

  // ---------------------------------------------------------------- one page
  if (day !== undefined) {
    if (!isValidDay(day)) throw new HttpError(400, 'That is not a day we can open.');
    res.status(200).json(await pageFor(cid, day));
    return;
  }

  // ------------------------------------------------------------- one section
  if (month !== undefined) {
    if (!isValidMonth(month)) throw new HttpError(400, 'That is not a month we can open.');
    res.status(200).json(await sectionFor(cid, month));
    return;
  }

  // ----------------------------------------------------------- reading list
  const counts = await writtenDaysFor(cid);
  const days = [...counts.keys()].sort();
  const sections = new Map<string, SectionSummary>();
  for (const d of days) {
    const m = monthOf(d);
    const s = sections.get(m) ?? { month: m, writtenDays: 0, items: 0 };
    s.writtenDays += 1;
    s.items += counts.get(d) ?? 0;
    sections.set(m, s);
  }

  res.status(200).json({
    firstDay: days[0] ?? null,
    index: buildBookIndex([...sections.values()], todayUTC()),
    consistency: bookConsistency(days, todayUTC()),
  });
});

async function sectionFor(coupleId: string, month: string) {
  const { first, last } = monthBounds(month);
  const counts = await writtenDaysFor(coupleId);

  // One cover per CHAPTER, not per day: at a day each, a busy month would ship
  // roughly half a megabyte of thumbnails. Per week it is at most six, and the
  // section still looks like something rather than a grid of empty boxes.
  // row_number() rather than DISTINCT ON: CockroachDB refuses the latter here
  // ("DISTINCT ON expressions must match initial ORDER BY expressions") even
  // when the expressions look identical. Caught by running this against the
  // real database rather than only against mocks. The window returns at most
  // one row per week regardless.
  const covers = await q<{ d: string; thumb_data: string | null }>(
    `SELECT d, thumb_data FROM (
       SELECT COALESCE(memory_date, created_at::DATE)::STRING AS d,
              thumb_data,
              row_number() OVER (
                PARTITION BY date_trunc('week', COALESCE(memory_date, created_at::DATE))
                ORDER BY COALESCE(memory_date, created_at::DATE) DESC, created_at DESC
              ) AS rn
         FROM memories
        WHERE couple_id = $1
          AND thumb_data IS NOT NULL
          AND (sealed_until IS NULL OR sealed_until <= now()::DATE)
          AND COALESCE(memory_date, created_at::DATE) BETWEEN $2::DATE AND $3::DATE
     ) ranked WHERE rn = 1`,
    [coupleId, first, last]
  ).catch(() => [] as { d: string; thumb_data: string | null }[]);

  const coverByWeekStart = new Map<string, string>();
  for (const c of covers) {
    if (c.thumb_data) coverByWeekStart.set(mondayOfLocal(c.d), c.thumb_data);
  }

  return {
    month,
    chapters: chaptersForMonth(month).map((chapter) => ({
      start: chapter.start,
      cover: coverByWeekStart.get(chapter.start) ?? null,
      days: chapter.days.map((d) => ({
        date: d.date,
        inSection: d.inSection,
        items: counts.get(d.date) ?? 0,
      })),
    })),
  };
}

/** Local copy of the week rule, so the cover map keys match chaptersForMonth. */
function mondayOfLocal(dateStr: string): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}

async function pageFor(coupleId: string, day: string) {
  const [memories, notes, promptRows, wishes, dates, milestones] = await Promise.all([
    q<{ id: string; thumb_data: string | null; note: string; note_ct: Buffer | null; author_id: string; has_photo: boolean }>(
      `SELECT id::STRING AS id, thumb_data, note, note_ct, author_id::STRING AS author_id,
              (photo_data IS NOT NULL) AS has_photo
         FROM memories
        WHERE couple_id = $1 AND COALESCE(memory_date, created_at::DATE) = $2::DATE
          AND (sealed_until IS NULL OR sealed_until <= now()::DATE)
        ORDER BY created_at ASC`,
      [coupleId, day]
    ),
    q<{ id: string; body: string; body_ct: Buffer | null; author_id: string; pinned: boolean }>(
      `SELECT id::STRING AS id, body, body_ct, author_id::STRING AS author_id, pinned
         FROM love_notes
        WHERE couple_id = $1 AND created_at::DATE = $2::DATE
          AND (sealed_until IS NULL OR sealed_until <= now()::DATE)
        ORDER BY created_at ASC`,
      [coupleId, day]
    ),
    // Both answers or nothing: the question is private until it has been
    // revealed to both of them.
    q<{ prompt: string; user_id: string; text: string; text_ct: Buffer | null }>(
      `SELECT COALESCE(cp.text, p.text) AS prompt, a.user_id::STRING AS user_id, a.text, a.text_ct
         FROM daily_prompt_answers a
         JOIN daily_prompts p ON p.prompt_date = a.prompt_date
         LEFT JOIN couple_prompts cp
           ON cp.couple_id = a.couple_id AND cp.prompt_date = a.prompt_date
        WHERE a.couple_id = $1 AND a.prompt_date = $2::DATE
          AND (SELECT count(*) FROM daily_prompt_answers b
                WHERE b.couple_id = a.couple_id AND b.prompt_date = a.prompt_date) = 2
        ORDER BY a.created_at ASC`,
      [coupleId, day]
    ).catch(() => [] as any[]),
    q<{ id: string; title: string }>(
      `SELECT id::STRING AS id, title FROM bucket_items
        WHERE couple_id = $1 AND done AND completed_at::DATE = $2::DATE`,
      [coupleId, day]
    ).catch(() => [] as { id: string; title: string }[]),
    q<{ id: string; title: string; title_ct: Buffer | null; rating: number | null; reflection: string; reflection_ct: Buffer | null }>(
      `SELECT id::STRING AS id, title, title_ct, rating, reflection, reflection_ct
         FROM date_proposals
        WHERE couple_id = $1 AND completed_at::DATE = $2::DATE`,
      [coupleId, day]
    ).catch(() => [] as any[]),
    q<MilestoneSeed>(
      `SELECT id::STRING AS id, title, date::STRING AS date, kind FROM milestones WHERE couple_id = $1`,
      [coupleId]
    ).catch(() => [] as MilestoneSeed[]),
  ]);

  const prompt =
    promptRows.length === 2
      ? {
          text: promptRows[0].prompt,
          answers: await Promise.all(
            promptRows.map(async (r) => ({
              author_id: r.user_id,
              text: (await readField(coupleId, r.text_ct, r.text)) ?? '',
            }))
          ),
        }
      : null;

  return {
    date: day,
    memories: await Promise.all(
      memories.map(async (m) => ({
        id: m.id,
        author_id: m.author_id,
        thumb_data: m.thumb_data,
        has_photo: m.has_photo,
        note: (await readField(coupleId, m.note_ct, m.note)) ?? '',
      }))
    ),
    notes: await Promise.all(
      notes.map(async (n) => ({
        id: n.id,
        author_id: n.author_id,
        pinned: n.pinned,
        body: (await readField(coupleId, n.body_ct, n.body)) ?? '',
      }))
    ),
    prompt,
    wishes,
    dates: await Promise.all(
      dates.map(async (d) => ({
        id: d.id,
        rating: d.rating,
        title: (await readField(coupleId, d.title_ct, d.title)) ?? '',
        reflection: (await readField(coupleId, d.reflection_ct, d.reflection)) ?? '',
      }))
    ),
    // Only the occurrences landing on this exact day.
    milestones: milestoneOccurrences(milestones, day, day),
  };
}
