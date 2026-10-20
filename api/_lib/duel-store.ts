import { one, q } from './db';
import { encryptField, readField } from './envelope';
import {
  checkTarget,
  isUnit,
  journeyPercent,
  scoreDuel,
  weeksBetween,
  type DayLog,
  type DuelScore,
  type TargetCheck,
  type Unit,
} from './duel-math';

/**
 * Weight Duel's data access, shared by the duel routes, Home's pill and the
 * reminder cron so all three read a duel the same way.
 *
 * Nothing about a score is stored. Every read rebuilds it from the entries via
 * scoreDuel (pure, tested), like the prompt streak, so it can never drift from
 * what was actually logged. The only persisted outcome is `challenges.result`,
 * frozen once a duel ends, purely so past duels can be listed cheaply.
 */

export const DUEL = 'weight_duel';

export interface ChallengeRow {
  id: string;
  couple_id: string;
  status: 'pending' | 'active' | 'ended';
  created_by: string;
  start_date: string | null;
  end_date: string;
  last_round_announced: number;
  created_at: string;
}

export interface Player {
  userId: string;
  unit: Unit;
  startKg: number;
  targetKg: number;
  shareWeight: boolean;
  tz: string | null;
  lastRemindedDate: string | null;
}

export interface EntryRow {
  id: string;
  user_id: string;
  entry_date: string;
  weightKg: number | null;
  proof: boolean;
  ate: boolean | null;
  moved: boolean | null;
  slept: boolean | null;
  intent: boolean | null;
  mood: number | null;
}

// last_round_announced is INT (= INT8 on CockroachDB), which the pg driver
// returns as a STRING. ::INT4 is the cast that actually changes the wire type.
export const CHALLENGE_COLUMNS = `id, couple_id, status, created_by,
  start_date::STRING AS start_date, end_date::STRING AS end_date,
  last_round_announced::INT4 AS last_round_announced, created_at::STRING AS created_at`;

export const utcToday = () => new Date().toISOString().slice(0, 10);

/* ------------------------------ sealed numbers ----------------------------- */

/**
 * Weights are health data and get the same envelope as every other piece of
 * couple content: ciphertext in `*_ct`, the plaintext column left empty when
 * encryption is on (and holding the number when it is off, so nothing breaks
 * on a deploy without a master key).
 */
export async function sealNumber(coupleId: string, n: number): Promise<{ plain: string; ct: Buffer | null }> {
  const ct = await encryptField(coupleId, String(n));
  return { plain: ct ? '' : String(n), ct };
}

/** The reverse. An empty or unreadable value is null, never 0. */
export async function openNumber(coupleId: string, ct: Buffer | null | undefined, plain: string | null | undefined): Promise<number | null> {
  const s = await readField(coupleId, ct, plain ?? null);
  if (s === null || s === undefined || s.trim() === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/* --------------------------------- reads ----------------------------------- */

export async function openChallenge(coupleId: string): Promise<ChallengeRow | null> {
  const row = await one<ChallengeRow>(
    `SELECT ${CHALLENGE_COLUMNS} FROM challenges
     WHERE couple_id = $1 AND kind = $2 AND status != 'ended'
     ORDER BY created_at DESC LIMIT 1`,
    [coupleId, DUEL]
  );
  return row ?? null;
}

export async function playersOf(coupleId: string, challengeId: string): Promise<Player[]> {
  const rows = await q<Record<string, any>>(
    `SELECT user_id, unit, start_kg, start_kg_ct, target_kg, target_kg_ct, share_weight, tz,
            last_reminded_date::STRING AS last_reminded_date
     FROM duel_players WHERE challenge_id = $1 AND couple_id = $2 ORDER BY joined_at ASC`,
    [challengeId, coupleId]
  );
  return Promise.all(
    rows.map(async (r) => ({
      userId: r.user_id,
      unit: isUnit(r.unit) ? r.unit : 'kg',
      startKg: (await openNumber(coupleId, r.start_kg_ct, r.start_kg)) ?? 0,
      targetKg: (await openNumber(coupleId, r.target_kg_ct, r.target_kg)) ?? 0,
      shareWeight: !!r.share_weight,
      tz: r.tz ?? null,
      lastRemindedDate: r.last_reminded_date ?? null,
    }))
  );
}

/** Every entry for the couple in a window, weights decrypted, photos NOT loaded. */
export async function logsFor(coupleId: string, from: string, to: string, userId?: string): Promise<EntryRow[]> {
  const rows = await q<Record<string, any>>(
    `SELECT id, user_id, entry_date::STRING AS entry_date, weight_kg, weight_ct,
            (photo_data IS NOT NULL) AS proof, ate, moved, slept, intent, mood::INT4 AS mood
     FROM duel_entries
     WHERE couple_id = $1 AND entry_date BETWEEN $2 AND $3 ${userId ? 'AND user_id = $4' : ''}
     ORDER BY entry_date ASC`,
    userId ? [coupleId, from, to, userId] : [coupleId, from, to]
  );
  return Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      user_id: r.user_id,
      entry_date: r.entry_date,
      weightKg: await openNumber(coupleId, r.weight_ct, r.weight_kg),
      proof: !!r.proof,
      ate: r.ate,
      moved: r.moved,
      slept: r.slept,
      intent: r.intent,
      mood: r.mood === null || r.mood === undefined ? null : Number(r.mood),
    }))
  );
}

export function toDayLog(e: EntryRow): DayLog {
  return {
    date: e.entry_date,
    weightKg: e.weightKg,
    proof: e.proof,
    ate: e.ate,
    moved: e.moved,
    slept: e.slept,
    intent: e.intent,
  };
}

/* -------------------------------- snapshot --------------------------------- */

export interface DuelSnapshot {
  challenge: ChallengeRow;
  players: Player[];
  logs: EntryRow[];
  /** Null until both of you have joined. */
  score: DuelScore | null;
  today: string;
}

/** The open duel, scored up to today. Null when the couple has none. */
export async function duelSnapshot(coupleId: string, today = utcToday()): Promise<DuelSnapshot | null> {
  const challenge = await openChallenge(coupleId);
  if (!challenge) return null;
  return snapshotFor(challenge, today);
}

export async function snapshotFor(challenge: ChallengeRow, today = utcToday()): Promise<DuelSnapshot> {
  const players = await playersOf(challenge.couple_id, challenge.id);
  if (challenge.status !== 'active' || !challenge.start_date || players.length < 2) {
    return { challenge, players, logs: [], score: null, today };
  }
  const logs = await logsFor(challenge.couple_id, challenge.start_date, challenge.end_date);
  const score = scoreDuel({
    startDate: challenge.start_date,
    endDate: challenge.end_date,
    today,
    players: players.map((p) => ({
      userId: p.userId,
      startKg: p.startKg,
      targetKg: p.targetKg,
      logs: logs.filter((l) => l.user_id === p.userId).map(toDayLog),
    })),
  });
  return { challenge, players, logs, score, today };
}

/** The last counted weight a person logged in this duel, kg. */
export function latestCountedKg(logs: EntryRow[], userId: string): number | null {
  for (let i = logs.length - 1; i >= 0; i--) {
    const l = logs[i];
    if (l.user_id === userId && l.proof && l.weightKg !== null) return l.weightKg;
  }
  return null;
}

/** How the target looks from where someone stands now, with the time that is left. */
export function targetCheckNow(p: Player, logs: EntryRow[], endDate: string, today: string): TargetCheck {
  const current = latestCountedKg(logs, p.userId) ?? p.startKg;
  return checkTarget(current, p.targetKg, weeksBetween(today, endDate));
}

export function journeyFor(snap: DuelSnapshot, p: Player): number | null {
  const baseline = snap.score?.baselines[p.userId] ?? p.startKg;
  return journeyPercent(baseline, latestCountedKg(snap.logs, p.userId), p.targetKg);
}

/** What a finished duel freezes into `challenges.result`. */
export function resultOf(score: DuelScore | null): { wins: Record<string, number>; ties: number; champion: string | 'tie' | null } {
  if (!score) return { wins: {}, ties: 0, champion: null };
  const ids = Object.keys(score.wins);
  let champion: string | 'tie' | null = null;
  if (ids.length === 2) {
    const [a, b] = ids;
    champion = score.wins[a] === score.wins[b] ? 'tie' : score.wins[a] > score.wins[b] ? a : b;
  }
  return { wins: score.wins, ties: score.ties, champion };
}

/* ---------------------------------- home ----------------------------------- */

export interface DuelPill {
  state: 'waiting-on-partner' | 'waiting-on-you' | 'active';
  round: number | null;
  /** Who is ahead in the running round. */
  leader: 'me' | 'partner' | 'tie' | null;
}

/**
 * The little pill beside the streak chip on Home. Deliberately tiny: who is
 * ahead this week, never a number. Points live inside the duel, not on Home.
 */
export async function duelPillFor(coupleId: string, userId: string): Promise<DuelPill | null> {
  const snap = await duelSnapshot(coupleId);
  if (!snap) return null;
  if (snap.challenge.status === 'pending') {
    return {
      state: snap.challenge.created_by === userId ? 'waiting-on-partner' : 'waiting-on-you',
      round: null,
      leader: null,
    };
  }
  const current = snap.score?.current ?? null;
  const leader = current?.leader ?? null;
  return {
    state: 'active',
    round: current?.index ?? null,
    leader: leader === null ? null : leader === 'tie' ? 'tie' : leader === userId ? 'me' : 'partner',
  };
}
