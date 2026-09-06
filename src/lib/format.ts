const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_FULL = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const WEEKDAYS_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();

/**
 * Turn a timestamp the API sent us into a Date, on EVERY engine.
 *
 * This exists because of a real bug: chat showed "NaN" for every time and day
 * on the Android build while being perfectly fine on web. The cause is a
 * mismatch nobody sees until a native build exists. Several queries select
 * `created_at::STRING`, and CockroachDB renders a TIMESTAMPTZ as
 *
 *     2026-09-06 15:25:45.295121+00
 *
 * which is NOT the ES Date Time String Format: a space instead of `T`, six
 * fractional digits instead of three, and a two-digit offset instead of `Z` or
 * `+00:00`. V8 (every browser this app has ever run in) parses that anyway out
 * of legacy leniency. **Hermes, the engine the Android build runs on, follows
 * the spec and returns Invalid Date.** Same JSON, same code, opposite result.
 *
 * So normalize before parsing rather than trusting the engine. A value that is
 * already ISO, or a plain `YYYY-MM-DD`, passes straight through untouched.
 * Anything genuinely unreadable still comes back as an Invalid Date, so callers
 * keep whatever guard they already had; the display helpers below turn that
 * into an empty string rather than printing "NaN" at somebody.
 */
export function parseTimestamp(value: string | null | undefined): Date {
  if (!value) return new Date(NaN);
  // `YYYY-MM-DD HH:mm:ss[.ffffff][+HH[:mm] | -HH[:mm] | Z]`
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)?$/.exec(
    value.trim()
  );
  if (!m) return new Date(value);
  const [, day, time, fraction, zone] = m;
  // Milliseconds only: the spec allows exactly three digits, and the extra
  // microseconds Cockroach sends carry no meaning for anything we display.
  const ms = fraction ? `.${(fraction + '000').slice(0, 3)}` : '';
  // `+00` -> `+00:00`, `+0530` -> `+05:30`. An absent zone is left absent, so a
  // naive timestamp keeps meaning local time exactly as it does on web.
  let offset = zone ?? '';
  if (offset && offset !== 'Z') {
    const digits = offset.slice(1).replace(':', '');
    offset = `${offset[0]}${digits.slice(0, 2)}:${digits.slice(2).padEnd(2, '0')}`;
  }
  return new Date(`${day}T${time}${ms}${offset}`);
}

const valid = (d: Date) => Number.isFinite(d.getTime());

export function formatDay(iso: string): string {
  const d = parseTimestamp(iso);
  if (!valid(d)) return '';
  const now = new Date();
  const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/**
 * A chat day-separator label, WhatsApp-style: Today / Yesterday, then the
 * weekday name for the rest of the past week ("Wednesday"), then a dated form
 * for anything older ("Tuesday, 14 July", with the year appended when it is not
 * the current one). `now` is injectable so the rule is unit-testable.
 */
export function formatChatDay(iso: string, now: Date = new Date()): string {
  const d = parseTimestamp(iso);
  if (!valid(d)) return '';
  const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays > 1 && diffDays < 7) return WEEKDAYS_FULL[d.getDay()];
  const dated = `${WEEKDAYS_FULL[d.getDay()]}, ${d.getDate()} ${MONTHS_FULL[d.getMonth()]}`;
  return d.getFullYear() === now.getFullYear() ? dated : `${dated} ${d.getFullYear()}`;
}

/** Whether two timestamps fall on the same local calendar day. */
export function sameLocalDay(a: string, b: string): boolean {
  const da = parseTimestamp(a);
  const db = parseTimestamp(b);
  // Two unreadable values are not "the same day": saying yes would silently
  // merge every broken row under one heading.
  if (!valid(da) || !valid(db)) return false;
  return startOfDay(da) === startOfDay(db);
}

export function formatTime(iso: string): string {
  const d = parseTimestamp(iso);
  if (!valid(d)) return '';
  const h = d.getHours() % 12 || 12;
  const m = d.getMinutes().toString().padStart(2, '0');
  return `${h}:${m} ${d.getHours() >= 12 ? 'pm' : 'am'}`;
}

/** Milestone date as a local Date (dates come back as YYYY-MM-DD or ISO). */
export function milestoneDate(date: string): Date {
  const [y, m, d] = date.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** Anniversaries and birthdays recur yearly; custom dates don't. */
export function nextOccurrence(date: string, kind: string, now = new Date()): Date {
  const base = milestoneDate(date);
  if (kind === 'custom') return base;
  const next = new Date(now.getFullYear(), base.getMonth(), base.getDate());
  if (next.getTime() < new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) {
    next.setFullYear(now.getFullYear() + 1);
  }
  return next;
}

/** Whole days from a date (YYYY-MM-DD or ISO) to today, never negative. */
export function daysSince(date: string, now = new Date()): number {
  const start = milestoneDate(date.slice(0, 10));
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.round((today.getTime() - start.getTime()) / 86_400_000));
}

export interface Countdown {
  past: boolean;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
}

export function countdownTo(target: Date, now = new Date()): Countdown {
  let ms = target.getTime() - now.getTime();
  const past = ms < 0;
  if (past) ms = -ms;
  const days = Math.floor(ms / 86_400_000);
  const hours = Math.floor((ms % 86_400_000) / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1000);
  return { past, days, hours, minutes, seconds };
}
