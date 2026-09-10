import { addDays, mondayOf } from './streak';

/**
 * The Book: pure date and consistency maths.
 *
 * See PRD-the-book.md for the product reasoning. The structure the user chose:
 *
 *   page    = a day        chapter = a week (Monday start)
 *   section = a month      the book = the whole ongoing record
 *
 * Everything here is derived. The Book has no tables of its own: a page exists
 * because content exists on that day, so there is nothing to backfill and
 * nothing that can drift out of step with what the couple actually made.
 *
 * ONE RULE ABOVE ALL, and it is the reason this is not just a streak: THE BOOK
 * NEVER BREAKS. A quiet week is a blank page, not a failure. A keepsake that
 * tells a couple they failed is worse than no keepsake, and broken-streak shame
 * is the documented reason people abandon streak-shaped products. So the run
 * below forgives a single blank week ("never miss twice") and the wording
 * everywhere is quiet rather than punitive.
 *
 * All days are UTC `YYYY-MM-DD`, matching the existing streak and weekly
 * reflection code. Local-timezone days would need a per-user offset that
 * nothing in the schema records.
 */

export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const MONTH_RE = /^\d{4}-\d{2}$/;

/**
 * These reach date literals in SQL, so they are validated, never trusted.
 *
 * The round-trip is the point, not decoration: V8 happily parses
 * `2026-02-29T00:00:00Z` and silently rolls it to 1 March, so a plain
 * `Date.parse` check calls a nonexistent day valid. Comparing the parsed date
 * back against the input is what actually rejects 29 February in a common year
 * and 31 February in any year.
 */
export function isValidDay(s: unknown): s is string {
  if (typeof s !== 'string' || !DAY_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function isValidMonth(s: unknown): s is string {
  if (typeof s !== 'string' || !MONTH_RE.test(s)) return false;
  const month = Number(s.slice(5, 7));
  return month >= 1 && month <= 12;
}

/** 'YYYY-MM-DD' -> 'YYYY-MM'. */
export function monthOf(day: string): string {
  return day.slice(0, 7);
}

/** First and last day of a month, inclusive. */
export function monthBounds(month: string): { first: string; last: string } {
  const year = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const first = `${month}-01`;
  // Day 0 of the next month is the last day of this one, leap years included.
  const lastDate = new Date(Date.UTC(year, m, 0));
  const last = lastDate.toISOString().slice(0, 10);
  return { first, last };
}

/** Every month from `from` to `to` inclusive, ascending. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const endY = Number(to.slice(0, 4));
  const endM = Number(to.slice(5, 7));
  while (y < endY || (y === endY && m <= endM)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

export interface Chapter {
  /** Monday of this week. */
  start: string;
  /** Seven days, Monday first. Days outside the section are still listed so a
   *  chapter always reads as a full week; `inSection` says which belong here. */
  days: { date: string; inSection: boolean }[];
}

/** The weeks covering a month, Monday first, including the straddling edges. */
export function chaptersForMonth(month: string): Chapter[] {
  const { first, last } = monthBounds(month);
  const out: Chapter[] = [];
  for (let start = mondayOf(first); start <= mondayOf(last); start = addDays(start, 7)) {
    const days = Array.from({ length: 7 }, (_, i) => {
      const date = addDays(start, i);
      return { date, inSection: monthOf(date) === month };
    });
    out.push({ start, days });
  }
  return out;
}

export interface Consistency {
  /** Weeks that have at least one page, all time. A real count, never a score. */
  weeksWritten: number;
  /** The current unbroken run, forgiving one blank week. */
  runWeeks: number;
  /** Monday of the current week. */
  thisWeekStart: string;
  /** The seven dates of the current week, Monday first. */
  thisWeekDays: string[];
  /** Which of those already have a page. */
  thisWeekWritten: string[];
  /** True when a single blank week is currently being forgiven. */
  forgiving: boolean;
}

/**
 * Consistency over the weeks that have pages.
 *
 * The run walks BACKWARDS from the current week and stops at the second
 * consecutive blank week, so exactly one missed week is forgiven. The current
 * week is never counted as a blank while it is still in progress, or the run
 * would appear to collapse every Monday morning and then repair itself, which
 * is precisely the anxious mechanic this design set out to avoid.
 */
export function bookConsistency(writtenDays: string[], today: string): Consistency {
  const weeks = new Set(writtenDays.map(mondayOf));
  const thisWeekStart = mondayOf(today);
  const thisWeekDays = Array.from({ length: 7 }, (_, i) => addDays(thisWeekStart, i));
  const thisWeekWritten = writtenDays.filter((d) => mondayOf(d) === thisWeekStart);

  let runWeeks = 0;
  let forgiving = false;
  if (weeks.size > 0) {
    const earliest = mondayOf(writtenDays.reduce((a, b) => (a < b ? a : b)));
    let blanks = 0;
    for (let w = thisWeekStart; w >= earliest; w = addDays(w, -7)) {
      if (weeks.has(w)) {
        runWeeks += 1;
        blanks = 0;
        continue;
      }
      // An empty week that has not finished yet is not a miss.
      if (w === thisWeekStart) continue;
      blanks += 1;
      if (blanks >= 2) break;
      forgiving = true;
    }
    // A forgiven week only counts as forgiveness if the run actually reaches
    // back past it; otherwise the run simply has not started.
    if (runWeeks === 0) forgiving = false;
  }

  return {
    weeksWritten: weeks.size,
    runWeeks,
    thisWeekStart,
    thisWeekDays,
    thisWeekWritten,
    forgiving,
  };
}

export interface MilestoneSeed {
  id: string;
  title: string;
  date: string;
  kind: string;
}

/**
 * Where a milestone lands in the book.
 *
 * Anniversaries and birthdays RECUR, so a book that only marked the original
 * date would never mention your anniversary again after year one. They are
 * expanded to one occurrence per year within the book's range.
 *
 * The range matters as much as the recurrence: a birthday dated 1995 would
 * otherwise drag the book's first page back thirty years and bury the real
 * content under three hundred empty months. The book begins at the couple's
 * first actual content, and milestones decorate days inside that window only.
 */
export function milestoneOccurrences(
  milestones: MilestoneSeed[],
  from: string,
  to: string
): { date: string; id: string; title: string; kind: string }[] {
  const out: { date: string; id: string; title: string; kind: string }[] = [];
  const fromYear = Number(from.slice(0, 4));
  const toYear = Number(to.slice(0, 4));
  for (const m of milestones) {
    const base = m.date.slice(0, 10);
    if (!isValidDay(base)) continue;
    if (m.kind === 'custom') {
      if (base >= from && base <= to) out.push({ date: base, id: m.id, title: m.title, kind: m.kind });
      continue;
    }
    const monthDay = base.slice(5);
    for (let y = fromYear; y <= toYear; y++) {
      // 29 February in a common year simply has no occurrence, rather than
      // silently sliding to the 28th or the 1st.
      const date = `${y}-${monthDay}`;
      if (!isValidDay(date) || date.slice(5) !== monthDay) continue;
      if (date >= from && date <= to) out.push({ date, id: m.id, title: m.title, kind: m.kind });
    }
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}

export interface SectionSummary {
  month: string;
  /** Days with at least one thing on them. */
  writtenDays: number;
  items: number;
}

export type BookIndexEntry =
  | ({ type: 'section' } & SectionSummary)
  | { type: 'quiet'; from: string; to: string; months: number };

/**
 * The reading list, with quiet stretches collapsed.
 *
 * Found by dry-running this against production: one couple had twelve written
 * days across a 329-day span. Rendered literally that is roughly three hundred
 * blank pages, an empty monument to a dormant relationship, which is the exact
 * opposite of the intended feeling. Runs of empty months collapse to a single
 * line so emptiness stays honest without becoming the whole artifact.
 */
export function buildBookIndex(sections: SectionSummary[], upTo: string): BookIndexEntry[] {
  const written = sections.filter((s) => s.writtenDays > 0);
  if (written.length === 0) return [];
  const byMonth = new Map(written.map((s) => [s.month, s]));
  const out: BookIndexEntry[] = [];
  let quiet: string[] = [];

  const flush = () => {
    if (quiet.length === 0) return;
    out.push({ type: 'quiet', from: quiet[0], to: quiet[quiet.length - 1], months: quiet.length });
    quiet = [];
  };

  for (const month of monthsBetween(written[0].month, monthOf(upTo))) {
    const hit = byMonth.get(month);
    if (hit) {
      flush();
      out.push({ type: 'section', ...hit });
    } else {
      quiet.push(month);
    }
  }
  // A trailing quiet run is deliberately NOT flushed: the months since the last
  // page are the present, not a gap in the story, and naming them "quiet" would
  // be the book scolding someone for not having written yet this month.
  return out;
}
