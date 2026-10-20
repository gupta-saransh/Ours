import type { VercelRequest } from '@vercel/node';
import { one, q } from '../_lib/db';
import { requirePairedUser, type SessionUser } from '../_lib/auth';
import { publish } from '../_lib/ably';
import { notify } from '../_lib/notify';
import { readField } from '../_lib/envelope';
import { route, HttpError } from '../_lib/respond';
import {
  addDays,
  checkTarget,
  fromKg,
  isUnit,
  isValidDate,
  isValidKg,
  journeyPercent,
  localDate,
  MAX_KG,
  MAX_WEEKS,
  MIN_KG,
  MIN_WEEKS,
  weeksBetween,
  type TargetCheck,
  type Unit,
} from '../_lib/duel-math';
import { computeInsights } from '../_lib/duel-insights';
import {
  CHALLENGE_COLUMNS,
  DUEL,
  duelSnapshot,
  latestCountedKg,
  logsFor,
  openChallenge,
  openNumber,
  resultOf,
  sealNumber,
  snapshotFor,
  targetCheckNow,
  utcToday,
  type ChallengeRow,
} from '../_lib/duel-store';

/**
 * Weight Duel, the first of the Challenges.
 *
 *   GET  /api/duel                the whole duel as you may see it (see buildState)
 *   POST /api/duel                start one   { endDate, startKg, targetKg, unit, shareWeight, tz }
 *   POST /api/duel/join           join theirs { startKg, targetKg, unit, shareWeight, tz }
 *   POST /api/duel/settings       { targetKg?, unit?, shareWeight?, endDate? }
 *   POST /api/duel/end            end it early (either of you), or call off one still waiting
 *   GET  /api/duel/insights       ?days=30|90|180&who=me|partner
 *
 * Logging a day lives in duel-entry.ts.
 *
 * All weights cross the wire in KILOS; the unit is only how each person likes
 * them shown. Weights are encrypted at rest, so NO notification here ever
 * contains one: notifications are stored in plaintext.
 *
 * PRIVACY, enforced here and nowhere else: a partner who keeps their weight to
 * themselves (share_weight false, the default) is shown to you as points,
 * habits and the share of their journey. Never a kilo, never their scale photo.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "12 Jan", for notification copy. */
export function prettyDay(date: string): string {
  const [, m, d] = date.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}`;
}

export function readKg(raw: unknown, field: string): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) throw new HttpError(400, `${field} is required`);
  const kg = Math.round(raw * 100) / 100;
  if (!isValidKg(kg)) throw new HttpError(400, `${field} must be between ${MIN_KG} and ${MAX_KG} kg`);
  return kg;
}

export function readTz(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw || raw.length > 64) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: raw });
    return raw;
  } catch {
    return null;
  }
}

function readUnit(raw: unknown): Unit {
  return isUnit(raw) ? raw : 'kg';
}

/**
 * The one target the server refuses: a pace no body can safely keep. Always
 * answered with the two ways out, so the refusal is a nudge, not a wall.
 */
export function assertRealistic(check: TargetCheck, unit: Unit): void {
  if (check.verdict !== 'unrealistic') return;
  const target = check.suggestedTargetKg !== null ? `${fromKg(check.suggestedTargetKg, unit)} ${unit}` : null;
  throw new HttpError(
    422,
    `That is faster than a body can safely go. Give it ${check.suggestedWeeks} weeks${target ? `, or aim for ${target} by your end date` : ''}.`
  );
}

/** "Anisha leads 3 to 2", "It is 2 all", for notification copy. Real names: both partners read it. */
export function tallyText(wins: Record<string, number>, names: Record<string, string>, final: boolean): string {
  const ids = Object.keys(wins);
  if (ids.length < 2) return '';
  const [a, b] = ids.sort((x, y) => wins[y] - wins[x]);
  const wa = wins[a] ?? 0;
  const wb = wins[b] ?? 0;
  const weeks = (n: number) => `${n} ${n === 1 ? 'week' : 'weeks'}`;
  if (wa === wb) return final ? `It finished level, ${weeks(wa)} each.` : `It is ${wa} all.`;
  return final ? `${names[a]} takes it, ${weeks(wa)} to ${wb}.` : `${names[a]} leads ${wa} to ${wb}.`;
}

function subpath(req: VercelRequest): string {
  return (req.url ?? '').split('?')[0].replace(/\/+$/, '').replace(/^\/api\/duel/, '');
}

async function partnerOf(user: SessionUser & { couple_id: string }) {
  return one<{ id: string; display_name: string }>('SELECT id, display_name FROM users WHERE couple_id = $1 AND id != $2', [
    user.couple_id,
    user.id,
  ]);
}

/* ------------------------------------ state ------------------------------------ */

async function myEntries(cid: string, userId: string, dates: string[]) {
  const rows = await q<Record<string, any>>(
    `SELECT id, entry_date::STRING AS entry_date, weight_kg, weight_ct, photo_thumb,
            (photo_data IS NOT NULL) AS proof, ate, moved, slept, intent, mood::INT4 AS mood, note, note_ct
     FROM duel_entries WHERE couple_id = $1 AND user_id = $2 AND entry_date = ANY($3::DATE[])`,
    [cid, userId, dates]
  );
  return Promise.all(rows.map((r) => decodeMine(cid, r)));
}

/** Your own entry, everything included (the note is only ever shown to you). */
export async function decodeMine(cid: string, r: Record<string, any>) {
  return {
    id: r.id,
    date: r.entry_date,
    weightKg: await openNumber(cid, r.weight_ct, r.weight_kg),
    hasPhoto: !!r.proof,
    thumb: r.photo_thumb ?? null,
    ate: r.ate,
    moved: r.moved,
    slept: r.slept,
    intent: r.intent,
    mood: r.mood === null || r.mood === undefined ? null : Number(r.mood),
    note: (await readField(cid, r.note_ct, r.note ?? null)) ?? '',
  };
}

/**
 * The partner's days in the running round. Habits and whether the day counted
 * always; the weight and a thumbnail of the scale only when they share.
 */
async function partnerRoundEntries(cid: string, partnerId: string, from: string, to: string, shared: boolean) {
  const rows = await q<Record<string, any>>(
    `SELECT id, entry_date::STRING AS entry_date, ate, moved, slept, intent,
            (photo_data IS NOT NULL) AS proof
            ${shared ? ', weight_kg, weight_ct, photo_thumb' : ''}
     FROM duel_entries WHERE couple_id = $1 AND user_id = $2 AND entry_date BETWEEN $3 AND $4
     ORDER BY entry_date ASC`,
    [cid, partnerId, from, to]
  );
  return Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      date: r.entry_date,
      hasPhoto: !!r.proof,
      ate: r.ate,
      moved: r.moved,
      slept: r.slept,
      intent: r.intent,
      weightKg: shared ? await openNumber(cid, r.weight_ct, r.weight_kg) : null,
      thumb: shared ? (r.photo_thumb ?? null) : null,
    }))
  );
}

export async function buildState(user: SessionUser & { couple_id: string }) {
  const cid = user.couple_id;
  const today = utcToday();
  const [snap, partner, pastRows] = await Promise.all([
    duelSnapshot(cid, today),
    partnerOf(user),
    q<Record<string, any>>(
      `SELECT id, start_date::STRING AS start_date, end_date::STRING AS end_date, result
       FROM challenges WHERE couple_id = $1 AND kind = $2 AND status = 'ended' AND start_date IS NOT NULL
       ORDER BY ended_at DESC LIMIT 10`,
      [cid, DUEL]
    ),
  ]);

  const past = pastRows.map((r) => ({ id: r.id, startDate: r.start_date, endDate: r.end_date, result: r.result ?? null }));
  const base = {
    today,
    partner: partner ? { userId: partner.id, joined: false } : null,
    past,
  };
  if (!snap) {
    return { ...base, challenge: null, me: null, rounds: [], wins: {}, ties: 0, current: null, entries: null };
  }

  const { challenge, players, logs, score } = snap;
  const me = players.find((p) => p.userId === user.id) ?? null;
  const them = players.find((p) => p.userId !== user.id) ?? null;
  const shared = !!them?.shareWeight;
  const myToday = localDate(me?.tz);
  const endForChecks = challenge.end_date;

  const meView = me
    ? {
        userId: me.userId,
        unit: me.unit,
        startKg: me.startKg,
        targetKg: me.targetKg,
        baselineKg: score?.baselines[me.userId] ?? me.startKg,
        latestKg: latestCountedKg(logs, me.userId),
        shareWeight: me.shareWeight,
        journey: journeyPercent(score?.baselines[me.userId] ?? me.startKg, latestCountedKg(logs, me.userId), me.targetKg),
        paceKg: score?.paces[me.userId] ?? null,
        check: targetCheckNow(me, logs, endForChecks, today),
      }
    : null;

  const themView = them
    ? {
        userId: them.userId,
        joined: true,
        unit: them.unit,
        shareWeight: shared,
        journey: journeyPercent(score?.baselines[them.userId] ?? them.startKg, latestCountedKg(logs, them.userId), them.targetKg),
        ...(shared
          ? {
              startKg: them.startKg,
              targetKg: them.targetKg,
              baselineKg: score?.baselines[them.userId] ?? them.startKg,
              latestKg: latestCountedKg(logs, them.userId),
            }
          : {}),
      }
    : base.partner;

  const targets: Record<string, { baseline: number; target: number }> = {};
  for (const p of players) targets[p.userId] = { baseline: score?.baselines[p.userId] ?? p.startKg, target: p.targetKg };

  const rounds = (score?.rounds ?? []).map((r) => ({
    index: r.index,
    start: r.start,
    end: r.end,
    final: r.final,
    winner: r.winner,
    leader: r.leader,
    players: Object.fromEntries(
      r.players.map((pr) => [
        pr.userId,
        {
          total: pr.total,
          effort: pr.effort,
          progress: pr.progress,
          counted: pr.counted,
          days: pr.days,
          journey: journeyPercent(targets[pr.userId].baseline, pr.avgKg, targets[pr.userId].target),
          // The average itself is a weight: yours always, theirs only if shared.
          avgKg: pr.userId === user.id || shared ? pr.avgKg : null,
        },
      ])
    ),
  }));

  const current = score?.current ?? null;
  const [mine, theirs] = await Promise.all([
    me ? myEntries(cid, user.id, [myToday, addDays(myToday, -1)]) : Promise.resolve([]),
    them && current ? partnerRoundEntries(cid, them.userId, current.start, current.end, shared) : Promise.resolve([]),
  ]);

  return {
    ...base,
    challenge: {
      id: challenge.id,
      status: challenge.status,
      createdBy: challenge.created_by,
      startDate: challenge.start_date,
      endDate: challenge.end_date,
      weeksTotal: challenge.start_date ? Math.ceil(weeksBetween(challenge.start_date, challenge.end_date)) : null,
    },
    me: meView,
    partner: themView,
    rounds,
    wins: score?.wins ?? {},
    ties: score?.ties ?? 0,
    current: current?.index ?? null,
    entries: { myToday, mine, partner: theirs },
  };
}

/* ----------------------------------- handlers ---------------------------------- */

async function start(user: SessionUser & { couple_id: string }, body: Record<string, any>) {
  const cid = user.couple_id;
  const partner = await partnerOf(user);
  if (!partner) throw new HttpError(409, 'A duel needs your partner. Invite them first.');
  const existing = await openChallenge(cid);
  if (existing) {
    throw new HttpError(409, existing.status === 'pending' ? 'A duel is already waiting to start.' : 'You already have a duel running.');
  }

  const today = utcToday();
  if (!isValidDate(body.endDate)) throw new HttpError(400, 'Pick an end date');
  const weeks = weeksBetween(today, body.endDate);
  if (weeks < MIN_WEEKS) throw new HttpError(400, `Give it at least ${MIN_WEEKS} weeks. Real change takes a little while.`);
  if (weeks > MAX_WEEKS) throw new HttpError(400, 'Keep it to a year at most. You can always start another.');

  const unit = readUnit(body.unit);
  const startKg = readKg(body.startKg, 'Your current weight');
  const targetKg = readKg(body.targetKg, 'Your target');
  assertRealistic(checkTarget(startKg, targetKg, weeks), unit);

  let challenge: ChallengeRow | undefined;
  try {
    challenge = await one<ChallengeRow>(
      `INSERT INTO challenges (couple_id, kind, status, created_by, end_date)
       VALUES ($1, $2, 'pending', $3, $4) RETURNING ${CHALLENGE_COLUMNS}`,
      [cid, DUEL, user.id, body.endDate]
    );
  } catch (err) {
    // challenges_one_open: the two of you tapped Start in the same moment.
    if ((err as { code?: string }).code === '23505') throw new HttpError(409, 'A duel is already waiting to start.');
    throw err;
  }
  await insertPlayer(cid, challenge!.id, user.id, { unit, startKg, targetKg, shareWeight: !!body.shareWeight, tz: readTz(body.tz) });

  await publish(cid, 'duel.updated', { by: user.id });
  await notify(cid, user.id, 'duel', `${user.display_name} started a Weight Duel. Set your target to join. ✦`);
}

async function insertPlayer(
  cid: string,
  challengeId: string,
  userId: string,
  p: { unit: Unit; startKg: number; targetKg: number; shareWeight: boolean; tz: string | null }
) {
  const [s, t] = await Promise.all([sealNumber(cid, p.startKg), sealNumber(cid, p.targetKg)]);
  await q(
    `INSERT INTO duel_players (challenge_id, user_id, couple_id, unit, start_kg, start_kg_ct, target_kg, target_kg_ct, share_weight, tz)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [challengeId, userId, cid, p.unit, s.plain, s.ct, t.plain, t.ct, p.shareWeight, p.tz]
  );
}

async function join(user: SessionUser & { couple_id: string }, body: Record<string, any>) {
  const cid = user.couple_id;
  const ch = await openChallenge(cid);
  if (!ch || ch.status !== 'pending') throw new HttpError(409, 'There is no duel waiting for you.');
  if (ch.created_by === user.id) throw new HttpError(409, 'You started this one. It is waiting on your partner.');

  const today = utcToday();
  if (ch.end_date <= addDays(today, 6)) {
    // Waited so long the duel would be over before it began. Close it quietly.
    await q(`UPDATE challenges SET status = 'ended', ended_at = now() WHERE id = $1`, [ch.id]);
    throw new HttpError(409, 'That duel waited too long and its end date is nearly here. Start a fresh one.');
  }

  const unit = readUnit(body.unit);
  const startKg = readKg(body.startKg, 'Your current weight');
  const targetKg = readKg(body.targetKg, 'Your target');
  assertRealistic(checkTarget(startKg, targetKg, weeksBetween(today, ch.end_date)), unit);

  await insertPlayer(cid, ch.id, user.id, { unit, startKg, targetKg, shareWeight: !!body.shareWeight, tz: readTz(body.tz) });
  const started = await one(
    `UPDATE challenges SET status = 'active', start_date = $2 WHERE id = $1 AND status = 'pending' RETURNING id`,
    [ch.id, today]
  );
  if (!started) throw new HttpError(409, 'That duel is no longer waiting.');

  await publish(cid, 'duel.updated', { by: user.id });
  await notify(cid, user.id, 'duel', `${user.display_name} joined your Weight Duel. Round 1 starts today. May the best one win ♥︎`);
}

async function settings(user: SessionUser & { couple_id: string }, body: Record<string, any>) {
  const cid = user.couple_id;
  const ch = await openChallenge(cid);
  if (!ch) throw new HttpError(409, 'There is no duel running.');
  const snap = await snapshotFor(ch);
  const me = snap.players.find((p) => p.userId === user.id);
  if (!me) throw new HttpError(409, 'Join the duel first.');
  const today = utcToday();
  const unit = body.unit === undefined ? me.unit : readUnit(body.unit);

  if (body.endDate !== undefined) {
    if (!isValidDate(body.endDate)) throw new HttpError(400, 'Pick an end date');
    if (body.endDate < addDays(today, 7)) throw new HttpError(400, 'Leave at least a week to go.');
    if (weeksBetween(ch.start_date ?? today, body.endDate) > MAX_WEEKS) {
      throw new HttpError(400, 'Keep it to a year at most. You can always start another.');
    }
    await q('UPDATE challenges SET end_date = $2 WHERE id = $1', [ch.id, body.endDate]);
    ch.end_date = body.endDate;
    // A shared timeline changed: never silently.
    await notify(cid, user.id, 'duel', `${user.display_name} moved the duel's finish line to ${prettyDay(body.endDate)}.`);
  }

  if (body.targetKg !== undefined) {
    const targetKg = readKg(body.targetKg, 'Your target');
    assertRealistic(targetCheckNow({ ...me, targetKg }, snap.logs, ch.end_date, today), unit);
    const t = await sealNumber(cid, targetKg);
    await q('UPDATE duel_players SET target_kg = $3, target_kg_ct = $4 WHERE challenge_id = $1 AND user_id = $2', [
      ch.id,
      user.id,
      t.plain,
      t.ct,
    ]);
  }
  if (body.unit !== undefined || body.shareWeight !== undefined) {
    await q('UPDATE duel_players SET unit = $3, share_weight = $4 WHERE challenge_id = $1 AND user_id = $2', [
      ch.id,
      user.id,
      unit,
      body.shareWeight === undefined ? me.shareWeight : !!body.shareWeight,
    ]);
  }
  await publish(cid, 'duel.updated', { by: user.id });
}

async function end(user: SessionUser & { couple_id: string }) {
  const cid = user.couple_id;
  const ch = await openChallenge(cid);
  if (!ch) throw new HttpError(409, 'There is no duel running.');

  if (ch.status === 'pending') {
    await q(`UPDATE challenges SET status = 'ended', ended_at = now(), ended_by = $2 WHERE id = $1`, [ch.id, user.id]);
    await publish(cid, 'duel.updated', { by: user.id });
    if (ch.created_by !== user.id) {
      await notify(cid, user.id, 'duel', `${user.display_name} passed on the Weight Duel for now.`);
    }
    return;
  }

  // Ending early: today is the last day, and every round so far is settled
  // (scoring as if two days had passed is exactly what isRoundFinal checks).
  const today = utcToday();
  const lastDay = ch.end_date < today ? ch.end_date : today;
  const snap = await snapshotFor({ ...ch, end_date: lastDay }, addDays(lastDay, 2));
  const result = resultOf(snap.score);
  await q(
    `UPDATE challenges SET status = 'ended', ended_at = now(), ended_by = $2, end_date = $3, result = $4 WHERE id = $1`,
    [ch.id, user.id, lastDay, JSON.stringify(result)]
  );

  const people = await q<{ id: string; display_name: string }>('SELECT id, display_name FROM users WHERE couple_id = $1', [cid]);
  const names = Object.fromEntries(people.map((p) => [p.id, p.display_name]));
  await publish(cid, 'duel.updated', { by: user.id });
  await notify(cid, user.id, 'duel', `${user.display_name} ended the Weight Duel. ${tallyText(result.wins, names, true)}`.trim());
}

async function insights(user: SessionUser & { couple_id: string }, req: VercelRequest) {
  const cid = user.couple_id;
  const rawDays = Number(Array.isArray(req.query.days) ? req.query.days[0] : req.query.days);
  const days = [30, 90, 180].includes(rawDays) ? rawDays : 90;
  const who = req.query.who === 'partner' ? 'partner' : 'me';

  const ch = await openChallenge(cid);
  const players = ch ? (await snapshotFor(ch)).players : [];
  let subject = players.find((p) => p.userId === user.id) ?? null;
  let subjectId = user.id;
  if (who === 'partner') {
    const them = players.find((p) => p.userId !== user.id);
    // Habit-vs-weight patterns ARE the weights, so they follow the same switch.
    if (!them || !them.shareWeight) throw new HttpError(403, 'They keep their numbers to themselves.');
    subject = them;
    subjectId = them.userId;
  }

  const today = localDate(subject?.tz);
  const from = addDays(today, -(days - 1));
  const entries = await logsFor(cid, from, today, subjectId);
  const result = computeInsights(
    entries.map((e) => ({
      date: e.entry_date,
      // Only a proven weigh-in may shape an insight, same as it scores.
      weightKg: e.proof ? e.weightKg : null,
      ate: e.ate,
      moved: e.moved,
      slept: e.slept,
      intent: e.intent,
      mood: e.mood,
    })),
    today,
    days
  );
  return { insights: result, unit: subject?.unit ?? 'kg', targetKg: subject?.targetKg ?? null };
}

export default route(['GET', 'POST'], async (req, res) => {
  const user = await requirePairedUser(req);
  const sub = subpath(req);
  const body = (req.body ?? {}) as Record<string, any>;

  if (req.method === 'GET') {
    if (sub === '/insights') {
      res.status(200).json(await insights(user, req));
      return;
    }
    res.status(200).json(await buildState(user));
    return;
  }

  if (sub === '') await start(user, body);
  else if (sub === '/join') await join(user, body);
  else if (sub === '/settings') await settings(user, body);
  else if (sub === '/end') await end(user);
  else throw new HttpError(404, 'Unknown duel action');

  res.status(200).json(await buildState(user));
});
