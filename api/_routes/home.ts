import { one, q } from '../_lib/db';
import { requirePairedUser } from '../_lib/auth';
import { readField } from '../_lib/envelope';
import { route } from '../_lib/respond';
import { promptStateFor, streakStateFor } from './prompts';
import { computeReflection } from './reflection';
import { gameStateFor } from './game';
import { dueForCountdown, type MilestoneRow } from '../_lib/milestone-countdown';
import { bookConsistency } from '../_lib/book';
import { writtenDaysFor } from './book';
import { duelPillFor } from '../_lib/duel-store';

const RESURFACE_COLUMNS = `id, thumb_data, note, note_ct,
  COALESCE(memory_date, created_at::DATE)::STRING AS memory_date`;

/**
 * One request powers the whole home screen: days-together basis, partner,
 * upcoming milestones, a resurfaced memory (a year ago today, then a month
 * ago today, then a random older one), the bucket list, the latest pinned
 * note, and the unseen-notification count. Everything runs in parallel.
 */
export default route(['GET'], async (req, res) => {
  const user = await requirePairedUser(req);
  const cid = user.couple_id;

  const isSunday = new Date().getUTCDay() === 0;

  const [couple, partner, anniversary, milestones, yearAgo, monthAgo, older, bucket, pinnedNote, seen, prompt, upcomingDate, reflection, streak, bookDays, game, todoWeek, todoWins, duel] =
    await Promise.all([
      one('SELECT id, invite_code, created_at FROM couples WHERE id = $1', [cid]),
      one('SELECT id, display_name FROM users WHERE couple_id = $1 AND id != $2', [cid, user.id]),
      one<{ date: string }>(
        `SELECT date::STRING AS date FROM milestones WHERE couple_id = $1 AND kind = 'anniversary' ORDER BY date ASC LIMIT 1`,
        [cid]
      ),
      // notify_days_before/person_id (v20/v17) power the countdown banner below;
      // catch-guarded so a deploy that lands before either migration degrades to
      // the plain list instead of a 500.
      q(
        `SELECT id, title, date::STRING AS date, kind, person_id, notify_days_before FROM milestones
         WHERE couple_id = $1 ORDER BY date ASC LIMIT 30`,
        [cid]
      ).catch(() =>
        q(`SELECT id, title, date::STRING AS date, kind FROM milestones WHERE couple_id = $1 ORDER BY date ASC LIMIT 30`, [cid])
      ),
      one(
        `SELECT ${RESURFACE_COLUMNS} FROM memories
         WHERE couple_id = $1 AND COALESCE(memory_date, created_at::DATE) = (now() - INTERVAL '1 year')::DATE LIMIT 1`,
        [cid]
      ),
      one(
        `SELECT ${RESURFACE_COLUMNS} FROM memories
         WHERE couple_id = $1 AND COALESCE(memory_date, created_at::DATE) = (now() - INTERVAL '1 month')::DATE LIMIT 1`,
        [cid]
      ),
      one(
        `SELECT ${RESURFACE_COLUMNS} FROM memories
         WHERE couple_id = $1 AND created_at < now() - INTERVAL '14 days' ORDER BY random() LIMIT 1`,
        [cid]
      ),
      q(
        `SELECT id, author_id, title, done, created_at FROM bucket_items
         WHERE couple_id = $1 AND done = false ORDER BY created_at DESC LIMIT 5`,
        [cid]
      ),
      one(
        `SELECT n.id, n.author_id, n.body, n.body_ct, n.created_at, u.display_name AS author_name
         FROM love_notes n JOIN users u ON u.id = n.author_id
         WHERE n.couple_id = $1 AND n.pinned = true ORDER BY n.created_at DESC LIMIT 1`,
        [cid]
      ),
      one<{ notifications_seen_at: string }>('SELECT notifications_seen_at FROM users WHERE id = $1', [user.id]),
      promptStateFor(cid, user.id),
      one(
        `SELECT id, title, title_ct, location, location_ct, proposed_for::STRING AS proposed_for FROM date_proposals
         WHERE couple_id = $1 AND status = 'accepted' AND proposed_for >= now()::DATE
           AND proposed_for < now()::DATE + 30
         ORDER BY proposed_for ASC LIMIT 1`,
        [cid]
      ),
      isSunday ? computeReflection(cid) : Promise.resolve(null),
      streakStateFor(cid),
      writtenDaysFor(cid).catch(() => new Map<string, number>()),
      gameStateFor(cid, user.id),
      // The week's to-do standing, for the Home summary card. Monday-based like
      // the weekly reflection. Catch-guarded: the table is v19 and a deploy that
      // lands before the migration must degrade to "no card", not a 500.
      one<Record<string, number>>(
        `SELECT
           count(*) FILTER (WHERE done AND done_at >= date_trunc('week', now()))::int AS week_done,
           count(*) FILTER (WHERE due_date >= date_trunc('week', now())::DATE
                              AND due_date < date_trunc('week', now())::DATE + 7)::int AS week_total,
           count(*) FILTER (WHERE done = false AND due_date < now()::DATE)::int AS overdue,
           count(*) FILTER (WHERE due_date = now()::DATE)::int AS today_total,
           count(*) FILTER (WHERE due_date = now()::DATE AND done)::int AS today_done,
           count(*) FILTER (WHERE done)::int AS all_done
         FROM todos WHERE couple_id = $1`,
        [cid]
      ).catch(() => null),
      // A few of the week's wins by name, so the card can say what you actually
      // did rather than only how many.
      q<Record<string, any>>(
        `SELECT title, title_ct, done_by FROM todos
         WHERE couple_id = $1 AND done AND done_at >= date_trunc('week', now())
         ORDER BY done_at DESC LIMIT 3`,
        [cid]
      ).catch(() => [] as Record<string, any>[]),
      // Weight Duel's pill beside the streak chip: who is ahead this week, no
      // numbers. Catch-guarded for a deploy that lands before the v30 migration.
      duelPillFor(cid, user.id).catch(() => null),
    ]);

  // `nudges` powers the on-open hearts shower: an unseen nudge from the last
  // two days means your partner was thinking of you while you were away. The
  // nickname (catch-guarded for pre-v11 deploys) resolves the pinned-note author.
  const [unseenRow, myNick] = await Promise.all([
    one<{ n: number; nudges: number }>(
      `SELECT count(*)::int AS n,
              count(*) FILTER (WHERE kind = 'nudge' AND created_at > now() - INTERVAL '48 hours')::int AS nudges
       FROM notifications
       WHERE couple_id = $1 AND actor_id != $2 AND created_at > $3`,
      [cid, user.id, seen?.notifications_seen_at ?? new Date(0).toISOString()]
    ),
    one<{ partner_nickname: string | null }>('SELECT partner_nickname FROM users WHERE id = $1', [user.id]).catch(
      () => null
    ),
  ]);
  const partnerNickname = myNick?.partner_nickname ?? null;

  // The countdown banner: the soonest milestone whose countdown window is
  // open right now. Computed from the SAME milestones list already fetched
  // above (no extra query, keeps Home to one request). Birthdays resolve to
  // the real name of whoever's it is (never a nickname or "your/their": both
  // partners see the same banner, and a nickname is specific to the viewer);
  // anniversaries/custom fall back to the title text.
  const countdownRows = (milestones as (MilestoneRow & { title: string; person_id?: string | null })[]).filter(
    (m) => typeof m.notify_days_before === 'number'
  );
  const dueToday = new Date().toISOString().slice(0, 10);
  const due = dueForCountdown(countdownRows, dueToday).sort((a, b) => a.daysUntil - b.daysUntil)[0] ?? null;
  const countdown = due
    ? (() => {
        const m = countdownRows.find((r) => r.id === due.id)!;
        const who =
          m.kind === 'birthday' && m.person_id
            ? m.person_id === user.id
              ? user.display_name
              : m.person_id === partner?.id
                ? partner.display_name
                : null
            : null;
        return {
          id: m.id,
          daysUntil: due.daysUntil,
          label: who ? `${who}'s birthday` : m.title,
        };
      })()
    : null;

  const picked = yearAgo
    ? { ...yearAgo, tag: 'One year ago today' }
    : monthAgo
      ? { ...monthAgo, tag: 'One month ago today' }
      : older
        ? { ...older, tag: 'From your story' }
        : null;

  // Decrypt the couple-authored free text (envelope.ts) and drop the raw
  // ciphertext columns from the response.
  let resurfaced = null as Record<string, unknown> | null;
  if (picked) {
    const { note_ct, note, ...rest } = picked as Record<string, unknown> & { note_ct?: Buffer | null; note?: string };
    resurfaced = { ...rest, note: (await readField(cid, note_ct, note ?? '')) ?? '' };
  }

  let pinnedNoteOut = null as Record<string, unknown> | null;
  if (pinnedNote) {
    const { body_ct, body, ...rest } = pinnedNote as Record<string, unknown> & { body_ct?: Buffer | null; body?: string };
    // Show the pet name if the pinned note is the partner's and one is set.
    const authorName =
      partnerNickname && partner && (rest as { author_id?: string }).author_id === partner.id
        ? partnerNickname
        : (rest as { author_name?: string }).author_name;
    pinnedNoteOut = { ...rest, author_name: authorName, body: (await readField(cid, body_ct, body ?? '')) ?? '' };
  }

  let upcomingDateOut = null as Record<string, unknown> | null;
  if (upcomingDate) {
    const { title_ct, title, location_ct, location, ...rest } = upcomingDate as Record<string, unknown> & {
      title_ct?: Buffer | null;
      title?: string;
      location_ct?: Buffer | null;
      location?: string | null;
    };
    upcomingDateOut = {
      ...rest,
      title: (await readField(cid, title_ct, title ?? '')) ?? '',
      location: (await readField(cid, location_ct, location ?? null)) ?? location ?? null,
    };
  }

  // Titles are encrypted at rest, so the week's wins decrypt here like every
  // other piece of couple-authored text on this screen.
  const todos = todoWeek
    ? {
        weekDone: todoWeek.week_done ?? 0,
        weekTotal: todoWeek.week_total ?? 0,
        overdue: todoWeek.overdue ?? 0,
        todayTotal: todoWeek.today_total ?? 0,
        todayDone: todoWeek.today_done ?? 0,
        wins: await Promise.all(
          (todoWins ?? []).map(async (w) => ({
            title: (await readField(cid, w.title_ct, w.title)) ?? '',
            done_by: w.done_by,
          }))
        ),
      }
    : null;

  res.status(200).json({
    couple,
    partner: partner ?? null,
    todos,
    countdown,
    daysBasis: anniversary?.date ?? null,
    milestones,
    resurfaced,
    bucket,
    pinnedNote: pinnedNoteOut,
    unseen: unseenRow?.n ?? 0,
    prompt,
    upcomingDate: upcomingDateOut,
    isSunday,
    reflection,
    streak,
    nudged: (unseenRow?.nudges ?? 0) > 0,
    game,
    duel,
    // The Book's consistency, for Home's one progression card. Derived from
    // the same written days the book itself is built from, so the card and the
    // book can never disagree. See PRD-the-book.md and api/_lib/book.ts.
    book: bookConsistency([...bookDays.keys()].sort(), new Date().toISOString().slice(0, 10)),
  });
});
