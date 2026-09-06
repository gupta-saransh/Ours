import { describe, expect, it } from 'vitest';
import { formatChatDay, formatDay, formatTime, parseTimestamp, sameLocalDay } from './format';

// Local weekday names, computed the same way the code does, so the assertions
// hold in any timezone the suite runs in.
const WD = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const at = (y: number, m0: number, d: number) => new Date(y, m0, d, 12, 0, 0);

describe('formatChatDay', () => {
  const now = at(2026, 6, 15); // noon, 15 July 2026

  it('labels today and yesterday', () => {
    expect(formatChatDay(at(2026, 6, 15).toISOString(), now)).toBe('Today');
    expect(formatChatDay(at(2026, 6, 14).toISOString(), now)).toBe('Yesterday');
  });

  it('uses the weekday name for the rest of the past week', () => {
    const threeAgo = at(2026, 6, 12);
    expect(formatChatDay(threeAgo.toISOString(), now)).toBe(WD[threeAgo.getDay()]);
  });

  it('uses a dated form for older days in the same year, no year shown', () => {
    const jan5 = at(2026, 0, 5);
    expect(formatChatDay(jan5.toISOString(), now)).toBe(`${WD[jan5.getDay()]}, 5 January`);
  });

  it('appends the year once the day is in a different year', () => {
    const dec20 = at(2025, 11, 20);
    expect(formatChatDay(dec20.toISOString(), now)).toBe(`${WD[dec20.getDay()]}, 20 December 2025`);
  });
});

/**
 * The Android/Hermes NaN bug. Chat showed "NaN" for every time and day on the
 * Android build and was fine on web, because several queries select
 * `created_at::STRING` and CockroachDB renders a TIMESTAMPTZ in a form that is
 * NOT the ES Date Time String Format. V8 parses it out of legacy leniency;
 * Hermes follows the spec and returns Invalid Date.
 *
 * These assertions compare against Date.UTC, never against `new Date(raw)`, or
 * they would just re-assert whatever leniency the engine running the suite
 * happens to have and pass while Android stayed broken.
 */
describe('parseTimestamp', () => {
  // Verified against the real database: this is byte for byte what
  // `SELECT created_at::STRING FROM messages` returns.
  const COCKROACH = '2026-09-06 15:25:45.295121+00';

  it('parses the CockroachDB ::STRING form', () => {
    expect(parseTimestamp(COCKROACH).getTime()).toBe(Date.UTC(2026, 8, 6, 15, 25, 45, 295));
  });

  it('truncates microseconds to milliseconds rather than choking on them', () => {
    expect(parseTimestamp('2026-09-06 15:25:45.2+00').getTime()).toBe(Date.UTC(2026, 8, 6, 15, 25, 45, 200));
    expect(parseTimestamp('2026-09-06 15:25:45.295999+00').getTime()).toBe(Date.UTC(2026, 8, 6, 15, 25, 45, 295));
  });

  it('widens a two-digit offset, and honours a real one', () => {
    expect(parseTimestamp('2026-09-06 15:25:45+00').getTime()).toBe(Date.UTC(2026, 8, 6, 15, 25, 45));
    expect(parseTimestamp('2026-09-06 21:00:00+0530').getTime()).toBe(Date.UTC(2026, 8, 6, 15, 30, 0));
    expect(parseTimestamp('2026-09-06 10:25:45-05:00').getTime()).toBe(Date.UTC(2026, 8, 6, 15, 25, 45));
  });

  it('leaves an already-ISO timestamp exactly as it was', () => {
    const iso = '2026-09-06T15:25:45.295Z';
    expect(parseTimestamp(iso).getTime()).toBe(Date.UTC(2026, 8, 6, 15, 25, 45, 295));
    expect(parseTimestamp(iso).toISOString()).toBe(iso);
  });

  it('leaves a plain YYYY-MM-DD alone, since date columns already parse everywhere', () => {
    expect(parseTimestamp('2026-09-06').getTime()).toBe(Date.UTC(2026, 8, 6));
  });

  it('gives an Invalid Date for junk, so callers keep their own guards', () => {
    for (const bad of ['', null, undefined, 'not a date', '2026-13-45 99:99:99+00']) {
      expect(Number.isNaN(parseTimestamp(bad as any).getTime())).toBe(true);
    }
  });

  it('never lets a display helper print NaN at somebody', () => {
    // What the bug actually looked like on the phone.
    expect(formatTime('nonsense')).toBe('');
    expect(formatDay('nonsense')).toBe('');
    expect(formatChatDay('nonsense')).toBe('');
    expect(sameLocalDay('nonsense', 'nonsense')).toBe(false);
  });

  it('renders a real chat bubble timestamp instead of NaN', () => {
    // Local-clock output, so build the expectation from the same instant.
    const d = new Date(Date.UTC(2026, 8, 6, 15, 25, 45, 295));
    const h = d.getHours() % 12 || 12;
    const expected = `${h}:${String(d.getMinutes()).padStart(2, '0')} ${d.getHours() >= 12 ? 'pm' : 'am'}`;
    expect(formatTime(COCKROACH)).toBe(expected);
    expect(formatTime(COCKROACH)).not.toContain('NaN');
  });

  it('groups two Cockroach timestamps from one day under one day chip', () => {
    expect(sameLocalDay('2026-09-06 15:25:45.295121+00', '2026-09-06 15:40:00.1+00')).toBe(true);
  });
});

describe('sameLocalDay', () => {
  it('is true for two instants on the same calendar day', () => {
    expect(sameLocalDay(at(2026, 6, 15).toISOString(), new Date(2026, 6, 15, 8, 30).toISOString())).toBe(true);
  });
  it('is false across a day boundary', () => {
    expect(sameLocalDay(at(2026, 6, 15).toISOString(), at(2026, 6, 14).toISOString())).toBe(false);
  });
});
