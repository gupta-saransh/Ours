import { describe, expect, it } from 'vitest';
import {
  bookConsistency,
  buildBookIndex,
  chaptersForMonth,
  isValidDay,
  isValidMonth,
  milestoneOccurrences,
  monthBounds,
  monthsBetween,
  monthOf,
} from './book';

/**
 * The Book's date and consistency maths. See PRD-the-book.md.
 *
 * The rule these tests exist to protect: THE BOOK NEVER BREAKS. A quiet week is
 * a blank page, not a failure, and exactly one blank week is forgiven.
 */

describe('validators', () => {
  it('accepts real days and months', () => {
    expect(isValidDay('2026-09-07')).toBe(true);
    expect(isValidMonth('2026-09')).toBe(true);
  });

  it('rejects anything that could reach a SQL date literal as junk', () => {
    for (const bad of ['2026-9-7', '2026-09-07; DROP', '', null, undefined, 42, '2026-13']) {
      expect(isValidDay(bad)).toBe(false);
    }
    for (const bad of ['2026-13', '2026-00', '2026', '2026-09-01', "2026-09'"]) {
      expect(isValidMonth(bad)).toBe(false);
    }
  });

  it('rejects a day that looks well-formed but is not real', () => {
    expect(isValidDay('2026-02-31')).toBe(false);
  });
});

describe('month helpers', () => {
  it('finds month bounds, leap years included', () => {
    expect(monthBounds('2026-09')).toEqual({ first: '2026-09-01', last: '2026-09-30' });
    expect(monthBounds('2026-02')).toEqual({ first: '2026-02-01', last: '2026-02-28' });
    expect(monthBounds('2028-02').last).toBe('2028-02-29');
  });

  it('walks months across a year boundary', () => {
    expect(monthsBetween('2025-11', '2026-02')).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
    expect(monthsBetween('2026-03', '2026-03')).toEqual(['2026-03']);
  });

  it('reads the month off a day', () => {
    expect(monthOf('2026-09-07')).toBe('2026-09');
  });
});

describe('chaptersForMonth', () => {
  it('covers the whole month in Monday-first weeks', () => {
    const chapters = chaptersForMonth('2026-09');
    const covered = chapters.flatMap((c) => c.days.filter((d) => d.inSection).map((d) => d.date));
    expect(covered[0]).toBe('2026-09-01');
    expect(covered[covered.length - 1]).toBe('2026-09-30');
    expect(covered).toHaveLength(30);
  });

  it('keeps every chapter a full seven days even where it straddles', () => {
    for (const c of chaptersForMonth('2026-09')) {
      expect(c.days).toHaveLength(7);
      expect(c.start).toBe(c.days[0].date);
    }
  });

  it('marks straddling days as outside the section rather than dropping them', () => {
    const first = chaptersForMonth('2026-09').at(0)!;
    // 1 Sept 2026 is a Tuesday, so the chapter opens on 31 August.
    expect(first.days[0]).toEqual({ date: '2026-08-31', inSection: false });
    expect(first.days[1]).toEqual({ date: '2026-09-01', inSection: true });
  });
});

describe('bookConsistency', () => {
  // 2026-09-07 is a Monday, so "this week" starts that day.
  const MONDAY = '2026-09-07';

  it('counts a run of consecutive written weeks', () => {
    const days = ['2026-08-25', '2026-08-31', '2026-09-08'];
    const c = bookConsistency(days, MONDAY);
    expect(c.runWeeks).toBe(3);
    expect(c.weeksWritten).toBe(3);
  });

  it('FORGIVES one blank week: the book never breaks over a single quiet one', () => {
    // Written this week and two weeks ago; last week is blank.
    const days = ['2026-08-25', '2026-09-09'];
    const c = bookConsistency(days, MONDAY);
    expect(c.runWeeks).toBe(2);
    expect(c.forgiving).toBe(true);
  });

  it('stops at two consecutive blank weeks, which is the only thing that breaks it', () => {
    // Written this week; the two weeks before it are both blank.
    const days = ['2026-08-18', '2026-09-09'];
    const c = bookConsistency(days, MONDAY);
    expect(c.runWeeks).toBe(1);
  });

  it('does not treat the CURRENT week as a miss while it is still running', () => {
    // Nothing yet this week, but last week and the one before are written.
    // The run must not collapse just because it is Monday morning.
    const days = ['2026-08-25', '2026-09-01'];
    const c = bookConsistency(days, MONDAY);
    expect(c.runWeeks).toBe(2);
    expect(c.forgiving).toBe(false);
  });

  it('reports this week as seven days with the written ones named', () => {
    const c = bookConsistency(['2026-09-09', '2026-09-12'], MONDAY);
    expect(c.thisWeekStart).toBe('2026-09-07');
    expect(c.thisWeekDays).toEqual([
      '2026-09-07', '2026-09-08', '2026-09-09',
      '2026-09-10', '2026-09-11', '2026-09-12', '2026-09-13',
    ]);
    expect(c.thisWeekWritten).toEqual(['2026-09-09', '2026-09-12']);
  });

  it('counts a week once however many days it holds', () => {
    const c = bookConsistency(['2026-09-08', '2026-09-09', '2026-09-10'], MONDAY);
    expect(c.weeksWritten).toBe(1);
  });

  it('handles an empty book without inventing a run', () => {
    const c = bookConsistency([], MONDAY);
    expect(c).toMatchObject({ weeksWritten: 0, runWeeks: 0, forgiving: false });
    expect(c.thisWeekDays).toHaveLength(7);
  });

  it('never claims to be forgiving when the run has not started', () => {
    // A single old week, long past: nothing to forgive, the run is simply over.
    const c = bookConsistency(['2026-06-01'], MONDAY);
    expect(c.runWeeks).toBe(0);
    expect(c.forgiving).toBe(false);
  });
});

describe('milestoneOccurrences', () => {
  const anniversary = { id: 'a', title: 'Our anniversary', date: '2019-06-12', kind: 'anniversary' };
  const custom = { id: 'c', title: 'We moved in', date: '2026-03-04', kind: 'custom' };

  it('recurs an anniversary once a year inside the range', () => {
    const out = milestoneOccurrences([anniversary], '2025-01-01', '2026-12-31');
    expect(out.map((o) => o.date)).toEqual(['2025-06-12', '2026-06-12']);
  });

  it('keeps a birthday dated decades ago from dragging the book back', () => {
    // The 1995 original is far outside the range and must not appear.
    const old = { id: 'b', title: 'Their birthday', date: '1995-02-10', kind: 'birthday' };
    const out = milestoneOccurrences([old], '2026-01-01', '2026-12-31');
    expect(out).toEqual([{ date: '2026-02-10', id: 'b', title: 'Their birthday', kind: 'birthday' }]);
  });

  it('does not recur a custom milestone', () => {
    const out = milestoneOccurrences([custom], '2025-01-01', '2026-12-31');
    expect(out).toEqual([{ date: '2026-03-04', id: 'c', title: 'We moved in', kind: 'custom' }]);
  });

  it('drops a custom milestone outside the range entirely', () => {
    expect(milestoneOccurrences([custom], '2024-01-01', '2024-12-31')).toEqual([]);
  });

  it('gives 29 February no occurrence in a common year rather than sliding it', () => {
    const leapling = { id: 'l', title: 'Leap day', date: '2024-02-29', kind: 'birthday' };
    const out = milestoneOccurrences([leapling], '2026-01-01', '2028-12-31');
    expect(out.map((o) => o.date)).toEqual(['2028-02-29']);
  });

  it('returns occurrences in date order', () => {
    const out = milestoneOccurrences([custom, anniversary], '2026-01-01', '2026-12-31');
    expect(out.map((o) => o.date)).toEqual(['2026-03-04', '2026-06-12']);
  });
});

describe('buildBookIndex', () => {
  const s = (month: string, writtenDays: number, items = writtenDays) => ({ month, writtenDays, items });

  it('collapses a run of empty months into one quiet line', () => {
    // The real shape found in production: a couple with a long dormant gap.
    const out = buildBookIndex([s('2026-01', 4), s('2026-06', 2)], '2026-09-07');
    expect(out).toEqual([
      { type: 'section', ...s('2026-01', 4) },
      { type: 'quiet', from: '2026-02', to: '2026-05', months: 4 },
      { type: 'section', ...s('2026-06', 2) },
    ]);
  });

  it('does NOT scold about the months since the last page', () => {
    // 2026-07 through 2026-09 are empty and trailing. They are the present,
    // not a gap in the story.
    const out = buildBookIndex([s('2026-06', 2)], '2026-09-07');
    expect(out).toEqual([{ type: 'section', ...s('2026-06', 2) }]);
  });

  it('drops months with no written days', () => {
    const out = buildBookIndex([s('2026-08', 0), s('2026-09', 3)], '2026-09-07');
    expect(out).toEqual([{ type: 'section', ...s('2026-09', 3) }]);
  });

  it('returns nothing at all for a book with no pages', () => {
    expect(buildBookIndex([], '2026-09-07')).toEqual([]);
    expect(buildBookIndex([s('2026-09', 0)], '2026-09-07')).toEqual([]);
  });

  it('runs consecutive sections without inserting a quiet line', () => {
    const out = buildBookIndex([s('2026-08', 1), s('2026-09', 1)], '2026-09-07');
    expect(out.every((e) => e.type === 'section')).toBe(true);
  });
});
