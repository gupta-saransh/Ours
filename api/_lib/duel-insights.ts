/**
 * Weight Duel insights: what your OWN log says about the weeks that moved and
 * the ones that stalled. Ported from the WeightDuel prototype's analytics
 * (packages/shared/src/analytics.ts), which was already pure and tested.
 *
 * Shared with the app like duel-math.ts, so it keeps the same no-imports-beyond
 * -siblings rule. Only ever run over ONE person's entries; the route decides
 * whose, and a partner's only when they share their weight.
 *
 * Only COUNTED days carry a weight here (weigh-in + photo), matching the
 * duel's own rule, so an unproven number can never shape an insight either.
 */
import { addDays, daysBetween, HABITS, weekStartOf, type Habit } from './duel-math';

export interface InsightDay {
  date: string;
  /** Null unless the day counted (weight + photo). */
  weightKg: number | null;
  ate: boolean | null;
  moved: boolean | null;
  slept: boolean | null;
  intent: boolean | null;
  mood: number | null;
}

export type Verdict = 'good' | 'small' | 'none' | 'need_more';

export interface HabitRow {
  habit: Habit;
  label: string;
  /** Share of answered days the habit was a yes, 0..1. Null if never answered. */
  hitRate: number | null;
  /** (avg change after skipping - avg change after doing) * 7: kg a week it is worth. Positive = it helps. */
  gapKgPerWeek: number | null;
  verdict: Verdict;
}

export interface WeekRow {
  /** Monday of the week. */
  weekStart: string;
  daysLogged: number;
  /** Habits + good mood achieved over what was possible, 0..1. */
  consistency: number | null;
  /** Last weight this week minus the last weight before it. */
  changeKg: number | null;
}

export interface Insights {
  from: string;
  to: string;
  days: { date: string; weightKg: number | null; score: number | null }[];
  habits: HabitRow[];
  weeks: WeekRow[];
  daysLogged: number;
}

const round = (n: number, dp: number) => Math.round(n * 10 ** dp) / 10 ** dp;
const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Habits ticked yes, plus one for a good mood (4 or 5). 0..5, null if nothing was answered. */
export function dailyScore(e: InsightDay): number | null {
  const habits = [e.ate, e.moved, e.slept, e.intent];
  if (habits.every((h) => h === null) && e.mood === null) return null;
  return habits.filter((h) => h === true).length + (e.mood !== null && e.mood >= 4 ? 1 : 0);
}

/**
 * Does doing this habit line up with the scale moving? Pairs of consecutive
 * weigh-ins 1 to 4 days apart give a daily rate, credited to whatever you
 * answered on the earlier day. Needs at least two pairs each way before it
 * will say anything, or a single lucky week would read as a law of nature.
 */
export function habitEffect(entries: InsightDay[], habit: Habit): HabitRow {
  const sorted = [...entries].sort((a, b) => a.date.localeCompare(b.date));
  const answered = sorted.filter((e) => e[habit] !== null);
  const hitRate = answered.length ? answered.filter((e) => e[habit] === true).length / answered.length : null;
  const label = HABITS.find((h) => h.key === habit)!.label;

  const weighed = sorted.filter((e) => e.weightKg !== null);
  const did: number[] = [];
  const skipped: number[] = [];
  for (let i = 0; i < weighed.length - 1; i++) {
    const a = weighed[i];
    const b = weighed[i + 1];
    const gap = daysBetween(a.date, b.date);
    if (gap < 1 || gap > 4 || a[habit] === null) continue;
    const rate = ((b.weightKg as number) - (a.weightKg as number)) / gap;
    (a[habit] ? did : skipped).push(rate);
  }
  if (did.length < 2 || skipped.length < 2) {
    return { habit, label, hitRate, gapKgPerWeek: null, verdict: 'need_more' };
  }
  const gap = (avg(skipped) - avg(did)) * 7;
  return {
    habit,
    label,
    hitRate,
    gapKgPerWeek: round(gap, 2),
    verdict: gap > 0.15 ? 'good' : gap < -0.15 ? 'none' : 'small',
  };
}

export function weeklyTable(entries: InsightDay[]): WeekRow[] {
  const sorted = [...entries].sort((a, b) => a.date.localeCompare(b.date));
  const byWeek = new Map<string, InsightDay[]>();
  for (const e of sorted) {
    const w = weekStartOf(e.date);
    byWeek.set(w, [...(byWeek.get(w) ?? []), e]);
  }
  const rows: WeekRow[] = [];
  let prevWeight: number | null = null;
  for (const [weekStart, es] of [...byWeek.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const scores = es.map(dailyScore).filter((s): s is number => s !== null);
    const weights = es.filter((e) => e.weightKg !== null);
    const last = weights.length ? (weights[weights.length - 1].weightKg as number) : null;
    rows.push({
      weekStart,
      daysLogged: es.length,
      consistency: scores.length ? round(scores.reduce((a, b) => a + b, 0) / (scores.length * 5), 3) : null,
      changeKg: last !== null && prevWeight !== null ? round(last - prevWeight, 1) : null,
    });
    if (last !== null) prevWeight = last;
  }
  return rows;
}

/** Everything the Insights tab shows, for the window [today - days + 1, today]. */
export function computeInsights(entries: InsightDay[], today: string, days: number): Insights {
  const from = addDays(today, -(days - 1));
  const inRange = entries.filter((e) => e.date >= from && e.date <= today).sort((a, b) => a.date.localeCompare(b.date));
  return {
    from,
    to: today,
    days: inRange.map((e) => ({ date: e.date, weightKg: e.weightKg, score: dailyScore(e) })),
    habits: HABITS.map((h) => habitEffect(inRange, h.key)),
    weeks: weeklyTable(inRange),
    daysLogged: inRange.length,
  };
}
