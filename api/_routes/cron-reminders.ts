import { q, one } from '../_lib/db';
import { missingVapidVars, sendPush } from '../_lib/push';
import { pickDateReminder } from '../_lib/date-reminders';
import { dueForCountdown, type MilestoneRow } from '../_lib/milestone-countdown';
import { dueCoupleMilestones, type CoupleMilestoneRow } from '../_lib/couple-milestones';
import { hasUnplayedRound, type AnswerRow } from '../_lib/game-rounds';
import { notifyCouple } from '../_lib/notify';
import { addDays, localDate } from '../_lib/duel-math';
import { CHALLENGE_COLUMNS, DUEL, resultOf, snapshotFor, type ChallengeRow } from '../_lib/duel-store';
import { tallyText } from './duel';
import { errorFields, log } from '../_lib/log';
import { route, HttpError } from '../_lib/respond';

/**
 * Scheduled reminders. Called by GitHub Actions (see .github/workflows/), never
 * by the app, and gated by a shared secret in CRON_SECRET (unset = disabled).
 * A PWA cannot schedule its own notifications, so a cron pings this endpoint and
 * we deliver over Web Push.
 *
 *   ?kind=daily  end-of-day nudge: for every couple that added no memory and no
 *                note today, both partners get a gentle "keep one small thing"
 *                push. Run once a day, in the evening of your timezone.
 *   ?kind=dates  upcoming-date reminders: for each accepted, not-yet-happened
 *                date, both partners get a generic push at ~24h, ~6h, and ~1h
 *                before (one per threshold, tracked by flags). Run hourly.
 *   ?kind=prompt morning nudge: anyone who has not answered today's question
 *                yet gets a push pointing at it. Run once a day, in the
 *                morning of your timezone.
 *   ?kind=game   This-or-That nudge: anyone whose couple has a round of the
 *                daily game open that THEY have not played yet gets a push.
 *                Run twice a day (afternoon and evening); the second round
 *                opens a few hours after the first is settled, so the two runs
 *                naturally cover one round each without ever nudging someone
 *                about a question they already answered.
 *   ?kind=milestone countdown reminders: for every milestone whose countdown
 *                window is open (see api/_lib/milestone-countdown.ts,
 *                notify_days_before, 0 = off, 7 by default), both partners get
 *                a push once a day ("N days to {label}", or "Today is..." on
 *                the day itself), tracked by last_reminded_date so a retried
 *                or re-run cron never double-sends the same day. Run once a
 *                day. Milestone titles are plaintext (not encrypted), so the
 *                push body can safely name the day; a birthday resolves to the
 *                actual name of whoever's it is rather than the raw title.
 *                This kind ALSO fires the two couple-level reminders (v22, pure
 *                math in api/_lib/couple-milestones.ts): the monthly anniversary
 *                ("N months together today", off the earliest anniversary
 *                milestone) and the 50-day app tenure ("50 days with Ribbon", off
 *                couples.created_at). Unlike the countdown push, these two write
 *                a bell row too (via notifyCouple), deduped by a stamp on the
 *                couple so a re-run never double-sends.
 *   ?kind=duel   Weight Duel evening nudge: anyone in a running duel whose day
 *                has not counted yet (weigh-in + scale photo, by their own
 *                clock). Once a day, deduped by duel_players.last_reminded_date.
 *   ?kind=duel-results  Weight Duel morning results: announces the newest
 *                settled week to both partners (bell + push), and ends a duel
 *                whose last week has settled, freezing its result.
 *
 * Writes no notification rows (a self-reminder should not crowd the bell) and
 * never reads couple content. Date reminders are intentionally generic (no
 * title) since the title is encrypted at rest.
 *
 * DEBUGGING: the response body is a full report (who was considered, who was
 * skipped and why, what was delivered), and the workflow prints it, so a green
 * Actions run that sent nothing tells you *why* right there in the job log. The
 * same report is logged as `cron.summary` for Axiom.
 */

/** Count occurrences of each skip/failure reason for the report. */
function tally(reasons: (string | undefined)[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const reason of reasons) {
    const key = reason ?? 'unknown';
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

export default route(['POST', 'GET'], async (req, res) => {
  const kind = typeof req.query.kind === 'string' ? req.query.kind : 'daily';
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    log('error', 'cron.not_configured', { kind, hint: 'CRON_SECRET is not set on the server' });
    throw new HttpError(503, 'Reminders are not configured');
  }
  const auth = req.headers.authorization ?? '';
  const provided = auth.startsWith('Bearer ')
    ? auth.slice(7)
    : typeof req.query.key === 'string'
      ? req.query.key
      : '';
  if (provided !== secret) {
    // Almost always the repo secret and the Vercel env var drifting apart.
    log('warn', 'cron.unauthorized', { kind, had_bearer: auth.startsWith('Bearer '), presented_length: provided.length });
    throw new HttpError(401, 'Not authorized');
  }

  const startedAt = Date.now();
  // A missing VAPID key set means nothing can ever be delivered; say so loudly
  // rather than reporting a cheerful "sent: 0".
  const missingVapid = missingVapidVars();

  // ---- Secret-chat shredder (v26) ----
  // The backstop, not the main mechanism: secret-chat.ts shreds on every touch
  // of the thread, which is what makes a 1-minute timer possible at all (no
  // cron is that prompt, and GitHub Actions least of all). This exists for
  // couples who stop opening the app, so nothing outlives its timer just
  // because nobody came back.
  //
  // Keys before rows, always: a run that dies halfway leaves messages dead
  // rather than alive. Sends nothing and touches no user, so it reports counts
  // instead of the usual sent/skipped shape.
  if (kind === 'shred') {
    const expired = `SELECT id FROM messages
       WHERE secret AND expires_at IS NOT NULL AND expires_at <= now()`;
    const keys = await q<{ message_id: string }>(
      `DELETE FROM secret_message_keys WHERE message_id IN (${expired}) RETURNING message_id`
    );
    const rows = await q<{ id: string }>(
      `DELETE FROM messages
       WHERE secret AND expires_at IS NOT NULL AND expires_at <= now() RETURNING id`
    );
    // Orphans: a key whose message vanished some other way (a mutual delete
    // that failed after the row went). Harmless but pointless to keep, and a
    // key with no ciphertext is exactly the thing we never want lying around.
    const orphans = await q<{ message_id: string }>(
      `DELETE FROM secret_message_keys
       WHERE message_id NOT IN (SELECT id FROM messages WHERE secret) RETURNING message_id`
    );
    const report = {
      kind,
      keys_destroyed: keys.length,
      messages_removed: rows.length,
      orphan_keys_removed: orphans.length,
      duration_ms: Date.now() - startedAt,
    };
    log('info', 'cron.summary', report);
    res.status(200).json(report);
    return;
  }

  if (kind === 'daily') {
    // Every paired user, with the facts that decide whether they get a nudge, so
    // the report can explain each skip instead of just counting the survivors.
    const users = await q<{
      id: string;
      notifications_enabled: boolean;
      has_subscription: boolean;
      active_today: boolean;
    }>(
      `SELECT u.id,
              u.notifications_enabled,
              (u.push_token IS NOT NULL) AS has_subscription,
              (EXISTS (
                 SELECT 1 FROM memories m
                 WHERE m.couple_id = u.couple_id AND m.created_at >= date_trunc('day', now())
               ) OR EXISTS (
                 SELECT 1 FROM love_notes n
                 WHERE n.couple_id = u.couple_id AND n.created_at >= date_trunc('day', now())
               )) AS active_today
       FROM users u
       WHERE u.couple_id IS NOT NULL`
    );

    const skipped: string[] = [];
    const failed: (string | undefined)[] = [];
    let sent = 0;

    for (const u of users) {
      if (!u.notifications_enabled) {
        skipped.push('notifications-off');
        continue;
      }
      if (!u.has_subscription) {
        skipped.push('no-subscription');
        continue;
      }
      if (u.active_today) {
        skipped.push('already-wrote-today');
        continue;
      }
      const result = await sendPush(
        u.id,
        {
          title: 'Ribbon',
          body: 'Pssst...don’t forget to log a cute memory or a little note for your favourite person!♥',
          url: '/timeline',
        },
        'cron:daily'
      );
      if (result.delivered) sent += 1;
      else failed.push(result.reason);
    }

    const report = {
      kind,
      users: users.length,
      eligible: users.length - skipped.length,
      sent,
      skipped: tally(skipped),
      failed: tally(failed),
      missing_vapid_env: missingVapid,
      duration_ms: Date.now() - startedAt,
    };
    log(sent === 0 && report.eligible > 0 ? 'warn' : 'info', 'cron.summary', report);
    res.status(200).json(report);
    return;
  }

  if (kind === 'prompt') {
    // Every paired user who has not answered today's (UTC) prompt yet, with the
    // facts that decide each skip, so the report explains itself like daily's.
    const users = await q<{
      id: string;
      notifications_enabled: boolean;
      has_subscription: boolean;
      answered_today: boolean;
    }>(
      `SELECT u.id,
              u.notifications_enabled,
              (u.push_token IS NOT NULL) AS has_subscription,
              EXISTS (
                SELECT 1 FROM daily_prompt_answers a
                WHERE a.user_id = u.id AND a.prompt_date = current_date
              ) AS answered_today
       FROM users u
       WHERE u.couple_id IS NOT NULL`
    );

    const skipped: string[] = [];
    const failed: (string | undefined)[] = [];
    let sent = 0;

    for (const u of users) {
      if (!u.notifications_enabled) {
        skipped.push('notifications-off');
        continue;
      }
      if (!u.has_subscription) {
        skipped.push('no-subscription');
        continue;
      }
      if (u.answered_today) {
        skipped.push('already-answered');
        continue;
      }
      const result = await sendPush(
        u.id,
        {
          title: 'Ribbon',
          body: 'A fresh question is waiting for you both. Answer yours to see theirs. ♥',
          url: '/prompts',
        },
        'cron:prompt'
      );
      if (result.delivered) sent += 1;
      else failed.push(result.reason);
    }

    const report = {
      kind,
      users: users.length,
      eligible: users.length - skipped.length,
      sent,
      skipped: tally(skipped),
      failed: tally(failed),
      missing_vapid_env: missingVapid,
      duration_ms: Date.now() - startedAt,
    };
    log(sent === 0 && report.eligible > 0 ? 'warn' : 'info', 'cron.summary', report);
    res.status(200).json(report);
    return;
  }

  if (kind === 'game') {
    // Two runs a day cover the day's two questions. Whether a person actually
    // has something to play is decided by hasUnplayedRound (pure, shared with
    // the game route), so a run that lands between rounds nudges nobody rather
    // than nagging people about a question they already answered.
    const gameDate = new Date().toISOString().slice(0, 10);

    const users = await q<{
      id: string;
      couple_id: string;
      notifications_enabled: boolean;
      has_subscription: boolean;
      members: number;
    }>(
      `SELECT u.id, u.couple_id, u.notifications_enabled,
              (u.push_token IS NOT NULL) AS has_subscription,
              (SELECT count(*) FROM users m WHERE m.couple_id = u.couple_id) AS members
       FROM users u
       WHERE u.couple_id IS NOT NULL`
    );

    // One query for every answer of the day, grouped in JS. Never one query per
    // couple (see the admin dashboard's N+1 lesson in CLAUDE.md).
    const answers = await q<AnswerRow & { couple_id: string }>(
      `SELECT couple_id, user_id, pick, guess, pick2, guess2, created_at::STRING AS created_at
       FROM daily_game_answers WHERE game_date = $1`,
      [gameDate]
    ).catch(() => [] as (AnswerRow & { couple_id: string })[]); // pre-v16/v18 deploy

    const byCouple = new Map<string, AnswerRow[]>();
    for (const a of answers) {
      const list = byCouple.get(a.couple_id) ?? [];
      list.push(a);
      byCouple.set(a.couple_id, list);
    }

    const skipped: string[] = [];
    const failed: (string | undefined)[] = [];
    let sent = 0;

    for (const u of users) {
      if (!u.notifications_enabled) {
        skipped.push('notifications-off');
        continue;
      }
      if (!u.has_subscription) {
        skipped.push('no-subscription');
        continue;
      }
      // The game only pays off when both of you play, so never invite someone
      // to play it alone.
      if (Number(u.members) < 2) {
        skipped.push('solo-space');
        continue;
      }
      if (!hasUnplayedRound(byCouple.get(u.couple_id) ?? [], u.id)) {
        skipped.push('nothing-open');
        continue;
      }
      const result = await sendPush(
        u.id,
        {
          title: 'Ribbon',
          body: 'This or That is waiting. Two taps, then see how well you know each other. ♥',
          url: '/',
        },
        'cron:game'
      );
      if (result.delivered) sent += 1;
      else failed.push(result.reason);
    }

    const report = {
      kind,
      users: users.length,
      eligible: users.length - skipped.length,
      sent,
      skipped: tally(skipped),
      failed: tally(failed),
      missing_vapid_env: missingVapid,
      duration_ms: Date.now() - startedAt,
    };
    log(sent === 0 && report.eligible > 0 ? 'warn' : 'info', 'cron.summary', report);
    res.status(200).json(report);
    return;
  }

  if (kind === 'dates') {
    // Accepted, not-yet-logged dates with a date set. Combine the date with the
    // time (default 19:00 if none) into a UTC instant and measure hours away.
    const rows = await q<{
      id: string;
      couple_id: string;
      hours_until: number;
      reminded_24: boolean;
      reminded_6: boolean;
      reminded_1: boolean;
    }>(
      `SELECT id, couple_id,
              EXTRACT(EPOCH FROM (
                (proposed_for::TIMESTAMP + (COALESCE(NULLIF(proposed_time, ''), '19:00') || ':00')::INTERVAL)::TIMESTAMPTZ - now()
              )) / 3600.0 AS hours_until,
              reminded_24, reminded_6, reminded_1
       FROM date_proposals
       WHERE status = 'accepted' AND completed_at IS NULL AND proposed_for IS NOT NULL
         AND proposed_for >= (now() - INTERVAL '2 days')::DATE
         AND proposed_for <= (now() + INTERVAL '2 days')::DATE`
    );

    const failed: (string | undefined)[] = [];
    let due = 0;
    let sent = 0;
    let recipients = 0;

    for (const r of rows) {
      const hoursUntil = Number(r.hours_until);
      const decision = pickDateReminder(hoursUntil, {
        reminded_24: r.reminded_24,
        reminded_6: r.reminded_6,
        reminded_1: r.reminded_1,
      });
      // Per-date detail: the id and hours are enough to replay a missed window.
      log('info', 'cron.date_checked', {
        date_id: r.id,
        couple_id: r.couple_id,
        hours_until: Math.round(hoursUntil * 100) / 100,
        threshold_sent: decision ? 'yes' : 'no',
        reminded_24: r.reminded_24,
        reminded_6: r.reminded_6,
        reminded_1: r.reminded_1,
      });
      if (!decision) continue;
      due += 1;

      const partners = await q<{ id: string }>(
        `SELECT id FROM users WHERE couple_id = $1 AND notifications_enabled = true AND push_token IS NOT NULL`,
        [r.couple_id]
      );
      recipients += partners.length;
      for (const p of partners) {
        const out = await sendPush(p.id, { title: 'Ribbon', body: decision.body, url: '/dates' }, 'cron:dates');
        if (out.delivered) sent += 1;
        else failed.push(out.reason);
      }
      await q('UPDATE date_proposals SET reminded_24 = $2, reminded_6 = $3, reminded_1 = $4 WHERE id = $1', [
        r.id,
        decision.flags.reminded_24,
        decision.flags.reminded_6,
        decision.flags.reminded_1,
      ]);
    }

    const report = {
      kind,
      dates_in_window: rows.length,
      due,
      recipients,
      sent,
      failed: tally(failed),
      missing_vapid_env: missingVapid,
      duration_ms: Date.now() - startedAt,
    };
    log(sent === 0 && recipients > 0 ? 'warn' : 'info', 'cron.summary', report);
    res.status(200).json(report);
    return;
  }

  if (kind === 'milestone') {
    const today = new Date().toISOString().slice(0, 10);
    const rows = await q<MilestoneRow & { couple_id: string; title: string; person_name: string | null }>(
      `SELECT m.id, m.couple_id, m.title, m.date::STRING AS date, m.kind, m.person_id,
              m.notify_days_before, m.last_reminded_date::STRING AS last_reminded_date,
              u.display_name AS person_name
       FROM milestones m
       LEFT JOIN users u ON u.id = m.person_id
       WHERE m.notify_days_before > 0`
    );
    const due = dueForCountdown(rows, today);
    const byId = new Map(rows.map((r) => [r.id, r]));

    const failed: (string | undefined)[] = [];
    let sent = 0;
    let recipients = 0;

    for (const d of due) {
      const m = byId.get(d.id)!;
      const label = m.kind === 'birthday' && m.person_name ? `${m.person_name}'s birthday` : m.title;
      const body = d.daysUntil === 0 ? `Today is ${label}! ♥` : `${d.daysUntil} ${d.daysUntil === 1 ? 'day' : 'days'} to ${label}. ♥`;

      const partners = await q<{ id: string }>(
        `SELECT id FROM users WHERE couple_id = $1 AND notifications_enabled = true AND push_token IS NOT NULL`,
        [m.couple_id]
      );
      recipients += partners.length;
      for (const p of partners) {
        const out = await sendPush(p.id, { title: 'Ribbon', body, url: '/milestones' }, 'cron:milestone');
        if (out.delivered) sent += 1;
        else failed.push(out.reason);
      }
      await one('UPDATE milestones SET last_reminded_date = $2 WHERE id = $1 RETURNING id', [m.id, today]);
    }

    // Couple-level milestones (v22): the monthly anniversary and the 50-day app
    // tenure. Unlike the countdown reminders above, these DO write a bell row
    // (via notifyCouple's system actor, so both partners see it AND get a push).
    // One grouped query per shape, deduped by a stamp on the couple. Guarded so
    // a deploy running ahead of `npm run migrate` renders zero, not a 500.
    let coupleMonthly = 0;
    let coupleTenure = 0;
    try {
      const coupleRows = await q<CoupleMilestoneRow>(
        `SELECT c.id AS couple_id,
                c.created_at::DATE::STRING AS created_at,
                (SELECT m2.date::STRING FROM milestones m2
                   WHERE m2.couple_id = c.id AND m2.kind = 'anniversary'
                   ORDER BY m2.date ASC LIMIT 1) AS anniversary,
                c.last_monthly_anniversary_sent::STRING AS last_monthly_anniversary_sent,
                COALESCE(c.last_fifty_day_notified, 0) AS last_fifty_day_notified
           FROM couples c
          WHERE EXISTS (SELECT 1 FROM users u WHERE u.couple_id = c.id)`
      );
      for (const d of dueCoupleMilestones(coupleRows, today)) {
        if (d.monthly !== null) {
          await notifyCouple(d.couple_id, 'milestone', `${d.monthly} months together today. Here is to you two ♥`);
          await one('UPDATE couples SET last_monthly_anniversary_sent = $2 WHERE id = $1 RETURNING id', [d.couple_id, today]);
          coupleMonthly += 1;
        }
        if (d.tenure !== null) {
          await notifyCouple(d.couple_id, 'milestone', `${d.tenure} days with Ribbon. Thank you for making a little home here ♥`);
          await one('UPDATE couples SET last_fifty_day_notified = $2 WHERE id = $1 RETURNING id', [d.couple_id, d.tenure]);
          coupleTenure += 1;
        }
      }
    } catch (err) {
      log('warn', 'cron.couple_milestones_skipped', errorFields(err));
    }

    const report = {
      kind,
      milestones_checked: rows.length,
      due: due.length,
      recipients,
      sent,
      couple_monthly_sent: coupleMonthly,
      couple_tenure_sent: coupleTenure,
      failed: tally(failed),
      missing_vapid_env: missingVapid,
      duration_ms: Date.now() - startedAt,
    };
    log(sent === 0 && recipients > 0 ? 'warn' : 'info', 'cron.summary', report);
    res.status(200).json(report);
    return;
  }

  if (kind === 'duel') {
    // Evening nudge for Weight Duel: anyone in a running duel whose TODAY (by
    // their own clock) has not counted yet. A self-reminder, so no bell row,
    // like every other reminder here. last_reminded_date stops a re-run from
    // sending twice in a day.
    const players = await q<{
      user_id: string;
      challenge_id: string;
      tz: string | null;
      last_reminded_date: string | null;
      start_date: string;
      end_date: string;
      notifications_enabled: boolean;
      has_subscription: boolean;
    }>(
      `SELECT p.user_id, p.challenge_id, p.tz, p.last_reminded_date::STRING AS last_reminded_date,
              c.start_date::STRING AS start_date, c.end_date::STRING AS end_date,
              u.notifications_enabled, (u.push_token IS NOT NULL) AS has_subscription
       FROM duel_players p
       JOIN challenges c ON c.id = p.challenge_id
       JOIN users u ON u.id = p.user_id
       WHERE c.kind = $1 AND c.status = 'active'`,
      [DUEL]
    ).catch(() => []); // pre-v30 deploy

    // One query for the days that already count, never one per person.
    const counted = new Set(
      (
        await q<{ user_id: string; entry_date: string }>(
          `SELECT user_id, entry_date::STRING AS entry_date FROM duel_entries
           WHERE user_id = ANY($1::UUID[]) AND entry_date >= current_date - 1
             AND photo_data IS NOT NULL AND (weight_ct IS NOT NULL OR weight_kg IS NOT NULL)`,
          [players.map((p) => p.user_id)]
        ).catch(() => [])
      ).map((r) => `${r.user_id}|${r.entry_date}`)
    );

    const skipped: string[] = [];
    const failed: (string | undefined)[] = [];
    let sent = 0;
    for (const p of players) {
      const today = localDate(p.tz);
      if (today < p.start_date || today > p.end_date) {
        skipped.push('outside-duel');
        continue;
      }
      if (!p.notifications_enabled) {
        skipped.push('notifications-off');
        continue;
      }
      if (!p.has_subscription) {
        skipped.push('no-subscription');
        continue;
      }
      if (counted.has(`${p.user_id}|${today}`)) {
        skipped.push('already-weighed-in');
        continue;
      }
      if (p.last_reminded_date === today) {
        skipped.push('already-reminded');
        continue;
      }
      const result = await sendPush(
        p.user_id,
        { title: 'Ribbon', body: 'Today’s weigh-in is still open. Snap the scale and today’s points are yours ✦', url: '/duel' },
        'cron:duel'
      );
      await q('UPDATE duel_players SET last_reminded_date = $3 WHERE challenge_id = $1 AND user_id = $2', [
        p.challenge_id,
        p.user_id,
        today,
      ]);
      if (result.delivered) sent += 1;
      else failed.push(result.reason);
    }

    const report = {
      kind,
      users: players.length,
      eligible: players.length - skipped.length,
      sent,
      skipped: tally(skipped),
      failed: tally(failed),
      missing_vapid_env: missingVapid,
      duration_ms: Date.now() - startedAt,
    };
    log(sent === 0 && report.eligible > 0 ? 'warn' : 'info', 'cron.summary', report);
    res.status(200).json(report);
    return;
  }

  if (kind === 'duel-results') {
    // Morning results for Weight Duel. A week settles on Tuesday (Sunday can
    // still be logged on Monday), so this announces the newest settled round
    // that has not been announced yet, to both of you, in the bell and as a
    // push. When the last round settles, the duel ends and its result freezes.
    // Only the NEWEST settled round is announced, so a run that was missed for
    // a fortnight sends one message, not a backlog.
    const today = new Date().toISOString().slice(0, 10);
    const open = await q<ChallengeRow>(
      `SELECT ${CHALLENGE_COLUMNS} FROM challenges WHERE kind = $1 AND status != 'ended'`,
      [DUEL]
    ).catch(() => [] as ChallengeRow[]);

    let announced = 0;
    let finished = 0;
    let expired = 0;
    for (const ch of open) {
      if (ch.status === 'pending') {
        // Never joined, and now it would be over before it began.
        if (ch.end_date <= today) {
          await q(`UPDATE challenges SET status = 'ended', ended_at = now() WHERE id = $1`, [ch.id]);
          expired += 1;
        }
        continue;
      }
      const snap = await snapshotFor(ch, today);
      if (!snap.score) continue;
      const people = await q<{ id: string; display_name: string }>('SELECT id, display_name FROM users WHERE couple_id = $1', [
        ch.couple_id,
      ]);
      const names = Object.fromEntries(people.map((p) => [p.id, p.display_name]));
      const settled = snap.score.rounds.filter((r) => r.final);
      const latest = settled[settled.length - 1];
      const over = today >= addDays(ch.end_date, 2);

      const lines: string[] = [];
      if (latest && latest.index > ch.last_round_announced) {
        const [a, b] = [...latest.players].sort((x, y) => y.total - x.total);
        // Once the duel is over every round has settled, so `latest` is the last one.
        const label = over ? 'The final week' : `Week ${latest.index}`;
        lines.push(
          latest.winner === 'tie'
            ? `${label} ended level, ${a.total} each.`
            : `${label} goes to ${names[a.userId] ?? 'one of you'}, ${a.total} to ${b.total}.`
        );
        await q('UPDATE challenges SET last_round_announced = $2 WHERE id = $1', [ch.id, latest.index]);
        announced += 1;
      }
      if (over) {
        const result = resultOf(snap.score);
        lines.push(`The Weight Duel is over. ${tallyText(result.wins, names, true)} ♥︎`);
        await q(`UPDATE challenges SET status = 'ended', ended_at = now(), result = $2 WHERE id = $1`, [
          ch.id,
          JSON.stringify(result),
        ]);
        finished += 1;
      } else if (lines.length) {
        lines.push(tallyText(snap.score.wins, names, false));
      }
      if (lines.length) await notifyCouple(ch.couple_id, 'duel', lines.filter(Boolean).join(' '));
    }

    const report = {
      kind,
      duels: open.length,
      rounds_announced: announced,
      duels_finished: finished,
      pending_expired: expired,
      missing_vapid_env: missingVapid,
      duration_ms: Date.now() - startedAt,
    };
    log('info', 'cron.summary', report);
    res.status(200).json(report);
    return;
  }

  throw new HttpError(400, `Unknown reminder kind "${kind}"`);
});
