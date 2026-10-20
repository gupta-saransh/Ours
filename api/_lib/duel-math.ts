/**
 * Weight Duel: the pure rules. Units, local days, whether a target is
 * realistic, and how a week is scored.
 *
 * Imported by the API AND by the app (through src/lib/duelMath.ts), so the
 * nudge someone sees while typing a target and the rule the server enforces
 * are the same code and can never disagree. That is also why this file has NO
 * imports at all: it has to bundle for node, Hermes and the browser alike.
 *
 * Ported from the standalone WeightDuel prototype (packages/shared), with the
 * group machinery dropped: a duel is always exactly the two of you.
 *
 * THE SHAPE OF A DUEL
 *   A duel runs from the day the second partner joins to an end date the two of
 *   you chose, and is fought in weekly ROUNDS (Monday to Sunday; the first and
 *   last can be short). Each round has a winner, and the duel is the tally of
 *   rounds won, so one bad week costs you a round, never the whole thing.
 *
 * POINTS (inside a round)
 *   - A day COUNTS only with a weigh-in AND its scale photo. No photo, no
 *     points that day, habits included. The photo is the proof.
 *   - A counted day: 2 for the weigh-in + 1 per habit ticked yes (max 6).
 *   - Progress: up to 10 per round, for moving toward YOUR OWN target at YOUR
 *     OWN pace (see progressPoints). Measured against your own pace rather than
 *     raw kilos, or whoever has more to lose would win every week.
 *   Effort is 42 of the 52 a week can hold, on purpose: day-to-day weight is
 *   mostly water, and a round decided by it would be decided by noise.
 */

export type Unit = 'kg' | 'lb';

export const LB_PER_KG = 2.2046226218;
export const MIN_KG = 25;
export const MAX_KG = 300;

const round = (n: number, dp: number) => Math.round(n * 10 ** dp) / 10 ** dp;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * Kilograms are canonical. Stored to TWO decimals, not one: a pound reading
 * stored at one decimal of a kilo drifts on the way back (180.0 lb -> 81.6 kg
 * -> 179.9 lb), which reads as the app changing your number.
 */
export function toKg(value: number, unit: Unit): number {
  return round(unit === 'kg' ? value : value / LB_PER_KG, 2);
}

/** For display: one decimal in the person's own unit. */
export function fromKg(kg: number, unit: Unit): number {
  return round(unit === 'kg' ? kg : kg * LB_PER_KG, 1);
}

export function isValidKg(kg: number): boolean {
  return Number.isFinite(kg) && kg >= MIN_KG && kg <= MAX_KG;
}

export function isUnit(v: unknown): v is Unit {
  return v === 'kg' || v === 'lb';
}

/* ---------------------------------- days ----------------------------------- */

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar day. Round-trips the parse, since V8 rolls 02-29 into 03-01. */
export function isValidDate(s: unknown): s is string {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Whole days from a to b (b - a). Calendar dates, so DST never matters. */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** The Monday of the week a day falls in. */
export function weekStartOf(date: string): string {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(date, -((dow + 6) % 7));
}

/**
 * Today in a time zone, as YYYY-MM-DD. A weigh-in belongs to the day where
 * the person stood on the scale, not to UTC's idea of the day. Falls back to
 * UTC for a missing or unknown zone. (Server-side only: Hermes' Intl support
 * for arbitrary zones is not something to lean on, and the app already knows
 * its own local day.)
 */
export function localDate(tz: string | null | undefined, now: Date = new Date()): string {
  try {
    if (tz) {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(now);
    }
  } catch {
    // unknown zone: fall through to UTC
  }
  return now.toISOString().slice(0, 10);
}

/**
 * Which days can still be logged. The window is deliberately kind: today, and
 * yesterday too, for the night you weighed in but forgot to tick your habits
 * before midnight. Nothing older, since a proof photo of last Tuesday's scale
 * proves very little.
 */
export function checkLogDate(date: unknown, today: string): 'ok' | 'future' | 'too_old' | 'invalid' {
  if (!isValidDate(date)) return 'invalid';
  if (date > today) return 'future';
  if (daysBetween(date, today) > 1) return 'too_old';
  return 'ok';
}

/* --------------------------------- habits ---------------------------------- */

export type Habit = 'ate' | 'moved' | 'slept' | 'intent';

export const HABITS: { key: Habit; label: string; question: string }[] = [
  { key: 'ate', label: 'Ate healthy', question: 'Did you eat well?' },
  { key: 'moved', label: 'Exercised', question: 'Did you move?' },
  { key: 'slept', label: 'Slept well', question: 'Did you sleep well?' },
  { key: 'intent', label: 'Made good choices', question: 'Were you intentional about your choices?' },
];

/* ------------------------------ target check ------------------------------- */

export const MIN_WEEKS = 4;
export const MAX_WEEKS = 52;

/**
 * Losing: up to 1% of body weight (and no more than 1 kg) a week is the steady
 * pace most guidance lands on; up to 1.5% is ambitious but possible; beyond
 * that is not a plan, it is a crash. Gaining runs at half those rates, since
 * past about half a percent a week the extra is mostly fat.
 */
const LIMITS = {
  lose: { gentle: 0.5, steady: 1.0, ambitious: 1.5, steadyKg: 1.0, ambitiousKg: 1.5 },
  gain: { gentle: 0.25, steady: 0.5, ambitious: 0.75, steadyKg: 0.5, ambitiousKg: 0.75 },
} as const;

export type TargetVerdict = 'maintain' | 'gentle' | 'steady' | 'ambitious' | 'unrealistic';

export interface TargetCheck {
  direction: 'lose' | 'gain' | 'maintain';
  verdict: TargetVerdict;
  /** Kilos per week the plan asks for (always positive). */
  weeklyKg: number;
  /** The same, as a percent of the starting weight. */
  weeklyPct: number;
  /** Only when the plan is unrealistic: how many weeks a steady pace needs. */
  suggestedWeeks: number | null;
  /** Only when the plan is unrealistic: what a steady pace reaches by the end date. */
  suggestedTargetKg: number | null;
}

/** Weeks between two days, fractional (a duel can end mid-week). */
export function weeksBetween(start: string, end: string): number {
  return Math.max(0, daysBetween(start, end)) / 7;
}

/**
 * Is this target something a person can actually do in this many weeks?
 * "Unrealistic" is the one verdict the server refuses to save, and it always
 * comes with two ways out: more time, or a target that fits the time.
 */
export function checkTarget(startKg: number, targetKg: number, weeks: number): TargetCheck {
  const delta = targetKg - startKg;
  if (Math.abs(delta) < 0.5) {
    return { direction: 'maintain', verdict: 'maintain', weeklyKg: 0, weeklyPct: 0, suggestedWeeks: null, suggestedTargetKg: null };
  }
  const direction = delta < 0 ? 'lose' : 'gain';
  const lim = LIMITS[direction];
  const w = Math.max(weeks, 1 / 7); // never divide by zero for a same-day end
  const weeklyKg = Math.abs(delta) / w;
  const weeklyPct = (weeklyKg / startKg) * 100;

  let verdict: TargetVerdict;
  if (weeklyPct > lim.ambitious || weeklyKg > lim.ambitiousKg) verdict = 'unrealistic';
  else if (weeklyPct > lim.steady || weeklyKg > lim.steadyKg) verdict = 'ambitious';
  else if (weeklyPct > lim.gentle) verdict = 'steady';
  else verdict = 'gentle';

  let suggestedWeeks: number | null = null;
  let suggestedTargetKg: number | null = null;
  if (verdict === 'unrealistic') {
    const steadyKgPerWeek = Math.min((lim.steady / 100) * startKg, lim.steadyKg);
    suggestedWeeks = clamp(Math.ceil(Math.abs(delta) / steadyKgPerWeek), MIN_WEEKS, MAX_WEEKS);
    const reachable = steadyKgPerWeek * w;
    suggestedTargetKg = round(direction === 'lose' ? startKg - reachable : startKg + reachable, 1);
  }

  return {
    direction,
    verdict,
    weeklyKg: round(weeklyKg, 2),
    weeklyPct: round(weeklyPct, 2),
    suggestedWeeks,
    suggestedTargetKg,
  };
}

/* --------------------------------- scoring --------------------------------- */

export const POINTS = { weighIn: 2, habit: 1, progressMax: 10 } as const;
/** Within this many kilos of your target, you are "there". */
export const AT_TARGET_KG = 0.5;

export interface DayLog {
  date: string;
  weightKg: number | null;
  /** True when a scale photo is attached. The whole day hangs on this. */
  proof: boolean;
  ate: boolean | null;
  moved: boolean | null;
  slept: boolean | null;
  intent: boolean | null;
}

/** A day counts only with a weight AND the photo proving it. */
export function dayCounts(l: DayLog): boolean {
  return l.proof && l.weightKg !== null && Number.isFinite(l.weightKg);
}

export function dayPoints(l: DayLog): number {
  if (!dayCounts(l)) return 0;
  const habits = [l.ate, l.moved, l.slept, l.intent].filter((h) => h === true).length;
  return POINTS.weighIn + habits * POINTS.habit;
}

/**
 * The weekly pace a person is SCORED against. Their plan, clamped into a sane
 * band, which closes both of the obvious games:
 *   - a feeble target (lose 1 kg in a year) would make full progress points
 *     trivial, so the pace never drops below 0.25% of body weight a week;
 *   - a crash target would make them nearly impossible, so it never rises
 *     above the steady ceiling either.
 */
export function scoringPaceKg(startKg: number, targetKg: number, weeksTotal: number): number {
  const planned = Math.abs(startKg - targetKg) / Math.max(weeksTotal, 1);
  const floor = 0.0025 * startKg;
  const ceiling = Math.min(0.01 * startKg, 1.0);
  return round(clamp(planned, floor, ceiling), 3);
}

/**
 * Up to 10 points for moving toward your target this round.
 *
 *   refKg   where you stood before the round (last round's average)
 *   avgKg   this round's average weigh-in (averages, because single days lie)
 *   days    how long the round is; a 3-day first round expects 3/7 of a week
 *
 * Reaching or holding your target earns it all. Going the wrong way earns
 * zero, never a negative: a bad week already costs you, it does not need to
 * cost you twice. Beating your pace earns nothing extra, so there is no reward
 * for crash dieting.
 */
export function progressPoints(opts: {
  refKg: number | null;
  avgKg: number | null;
  targetKg: number;
  paceKg: number;
  days: number;
}): number {
  const { refKg, avgKg, targetKg, paceKg, days } = opts;
  if (avgKg === null || !Number.isFinite(avgKg)) return 0;
  if (Math.abs(avgKg - targetKg) <= AT_TARGET_KG) return POINTS.progressMax;
  if (refKg === null || !Number.isFinite(refKg)) return 0;
  const direction = Math.sign(refKg - targetKg); // +1 = needs to come down
  if (direction === 0) return 0;
  const moved = (refKg - avgKg) * direction;
  const expected = paceKg * (Math.max(1, days) / 7);
  if (expected <= 0) return 0;
  return Math.round(clamp(moved / expected, 0, 1) * POINTS.progressMax);
}

export interface Round {
  /** 1-based. */
  index: number;
  start: string;
  end: string;
}

/**
 * Every round from the duel's first day to its last: Monday-to-Sunday weeks,
 * trimmed at both ends. Both of you always get the same days in a round, so a
 * short first week is still a fair fight.
 */
export function roundsFor(startDate: string, endDate: string): Round[] {
  const rounds: Round[] = [];
  if (!isValidDate(startDate) || !isValidDate(endDate) || endDate < startDate) return rounds;
  let start = startDate;
  while (start <= endDate && rounds.length < 60) {
    const sunday = addDays(weekStartOf(start), 6);
    const end = sunday < endDate ? sunday : endDate;
    rounds.push({ index: rounds.length + 1, start, end });
    start = addDays(end, 1);
  }
  return rounds;
}

/**
 * A round is settled once nobody can log into it any more. Because yesterday
 * stays open, Sunday can still change on Monday, so the round settles on
 * Tuesday. The end of the duel is the same rule applied to its last day.
 */
export function isRoundFinal(r: Round, today: string): boolean {
  return today >= addDays(r.end, 2);
}

export interface ScoredDay {
  date: string;
  points: number;
  counted: boolean;
}

export interface PlayerRound {
  userId: string;
  days: ScoredDay[];
  effort: number;
  progress: number;
  total: number;
  /** Days that counted (weigh-in + photo). */
  counted: number;
  /** Average counted weight this round, kg. Null when nothing counted. */
  avgKg: number | null;
}

export interface ScoredRound extends Round {
  final: boolean;
  players: PlayerRound[];
  /** Settled rounds only: the winner's id, 'tie', or null while still running. */
  winner: string | 'tie' | null;
  /** Whoever is ahead right now ('tie' when level), for a running round. */
  leader: string | 'tie' | null;
}

export interface DuelPlayerInput {
  userId: string;
  /** Weight entered when they joined; the fallback before any counted weigh-in. */
  startKg: number;
  targetKg: number;
  logs: DayLog[];
}

export interface DuelScore {
  rounds: ScoredRound[];
  /** Rounds won, by user id. */
  wins: Record<string, number>;
  ties: number;
  /** The round today falls in, if the duel is still running. */
  current: ScoredRound | null;
  /** Each player's baseline: their first counted weigh-in, else their start weight. */
  baselines: Record<string, number>;
  paces: Record<string, number>;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

function scorePlayerRound(r: Round, logs: DayLog[], refKg: number | null, targetKg: number, paceKg: number, userId: string): PlayerRound {
  const inRound = logs.filter((l) => l.date >= r.start && l.date <= r.end).sort((a, b) => a.date.localeCompare(b.date));
  const days = inRound.map((l) => ({ date: l.date, points: dayPoints(l), counted: dayCounts(l) }));
  const effort = days.reduce((s, d) => s + d.points, 0);
  const weights = inRound.filter(dayCounts).map((l) => l.weightKg as number);
  const avg = mean(weights);
  const avgKg = avg === null ? null : round(avg, 2);
  const progress = progressPoints({ refKg, avgKg, targetKg, paceKg, days: daysBetween(r.start, r.end) + 1 });
  return { userId, days, effort, progress, total: effort + progress, counted: weights.length, avgKg };
}

function compare(players: PlayerRound[]): string | 'tie' | null {
  if (players.length < 2) return null;
  const [a, b] = players;
  if (a.total === b.total) return 'tie';
  return a.total > b.total ? a.userId : b.userId;
}

/**
 * Score the whole duel up to today. Recomputed from the logs on every read,
 * like the prompt streak, so it can never drift from what was actually logged.
 * Rounds that have not started yet are left out.
 */
export function scoreDuel(opts: {
  startDate: string;
  endDate: string;
  today: string;
  players: DuelPlayerInput[];
}): DuelScore {
  const { startDate, endDate, today, players } = opts;
  const rounds = roundsFor(startDate, endDate).filter((r) => r.start <= today);
  const weeksTotal = Math.max(weeksBetween(startDate, endDate), 1);

  const baselines: Record<string, number> = {};
  const paces: Record<string, number> = {};
  const lastAvg: Record<string, number | null> = {};
  const wins: Record<string, number> = {};
  for (const p of players) {
    const first = p.logs
      .filter((l) => l.date >= startDate && l.date <= endDate && dayCounts(l))
      .sort((a, b) => a.date.localeCompare(b.date))[0];
    baselines[p.userId] = first ? (first.weightKg as number) : p.startKg;
    paces[p.userId] = scoringPaceKg(baselines[p.userId], p.targetKg, weeksTotal);
    // The first round is measured from the baseline itself; every later round
    // from the last round that had a counted weigh-in.
    lastAvg[p.userId] = baselines[p.userId];
    wins[p.userId] = 0;
  }

  let ties = 0;
  let current: ScoredRound | null = null;
  const scored: ScoredRound[] = rounds.map((r) => {
    const ps = players.map((p) => scorePlayerRound(r, p.logs, lastAvg[p.userId], p.targetKg, paces[p.userId], p.userId));
    for (const pr of ps) if (pr.avgKg !== null) lastAvg[pr.userId] = pr.avgKg;
    const final = isRoundFinal(r, today);
    const outcome = compare(ps);
    const out: ScoredRound = { ...r, final, players: ps, winner: final ? outcome : null, leader: outcome };
    if (final && outcome === 'tie') ties += 1;
    else if (final && outcome) wins[outcome] = (wins[outcome] ?? 0) + 1;
    if (today >= r.start && today <= r.end) current = out;
    return out;
  });

  return { rounds: scored, wins, ties, current, baselines, paces };
}

/**
 * How far along the road to your target you are, 0..100. This is what a
 * partner sees when you keep your weight to yourself: never the number, only
 * the share of the journey.
 */
export function journeyPercent(baselineKg: number, currentKg: number | null, targetKg: number): number | null {
  if (currentKg === null || !Number.isFinite(currentKg)) return null;
  const total = baselineKg - targetKg;
  if (Math.abs(total) < 0.01) return 100;
  return Math.round(clamp(((baselineKg - currentKg) / total) * 100, 0, 100));
}
