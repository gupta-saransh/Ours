import { describe, expect, it } from 'vitest';
import {
  checkLogDate,
  checkTarget,
  dayCounts,
  dayPoints,
  fromKg,
  isRoundFinal,
  isValidDate,
  journeyPercent,
  localDate,
  progressPoints,
  roundsFor,
  scoreDuel,
  scoringPaceKg,
  toKg,
  weekStartOf,
  type DayLog,
} from './duel-math';
import { computeInsights, habitEffect, weeklyTable, type InsightDay } from './duel-insights';

const log = (date: string, weightKg: number | null, proof: boolean, habits: Partial<DayLog> = {}): DayLog => ({
  date,
  weightKg,
  proof,
  ate: null,
  moved: null,
  slept: null,
  intent: null,
  ...habits,
});

describe('units', () => {
  it('round-trips a pound reading without drifting', () => {
    expect(fromKg(toKg(180, 'lb'), 'lb')).toBe(180);
    expect(fromKg(toKg(165.4, 'lb'), 'lb')).toBe(165.4);
  });
  it('keeps kilos as typed', () => {
    expect(toKg(72.4, 'kg')).toBe(72.4);
  });
});

describe('days', () => {
  it('rejects a day that does not exist, even though V8 would roll it over', () => {
    expect(isValidDate('2026-02-29')).toBe(false);
    expect(isValidDate('2028-02-29')).toBe(true);
    expect(isValidDate('20-10-2026')).toBe(false);
  });
  it('finds the Monday of a week', () => {
    expect(weekStartOf('2026-10-20')).toBe('2026-10-19'); // Tuesday
    expect(weekStartOf('2026-10-25')).toBe('2026-10-19'); // Sunday belongs to the week before
    expect(weekStartOf('2026-10-19')).toBe('2026-10-19');
  });
  it('lets you log today and yesterday, nothing older, nothing ahead', () => {
    expect(checkLogDate('2026-10-20', '2026-10-20')).toBe('ok');
    expect(checkLogDate('2026-10-19', '2026-10-20')).toBe('ok');
    expect(checkLogDate('2026-10-18', '2026-10-20')).toBe('too_old');
    expect(checkLogDate('2026-10-21', '2026-10-20')).toBe('future');
    expect(checkLogDate('nonsense', '2026-10-20')).toBe('invalid');
  });
  it('reads the day where the person actually is', () => {
    const lateEveningUTC = new Date('2026-10-20T20:00:00Z');
    expect(localDate('Asia/Kolkata', lateEveningUTC)).toBe('2026-10-21');
    expect(localDate('America/New_York', lateEveningUTC)).toBe('2026-10-20');
  });
  it('falls back to UTC for a missing or made-up zone', () => {
    const t = new Date('2026-10-20T20:00:00Z');
    expect(localDate('Not/AZone', t)).toBe('2026-10-20');
    expect(localDate(null, t)).toBe('2026-10-20');
  });
});

describe('checkTarget', () => {
  it('calls 10 kg in a week unrealistic and offers both ways out', () => {
    const c = checkTarget(80, 70, 1);
    expect(c.verdict).toBe('unrealistic');
    // A steady pace for 80 kg is 0.8 kg a week, so 10 kg needs 13 weeks...
    expect(c.suggestedWeeks).toBe(13);
    // ...or, keeping the one week, 0.8 kg is what fits.
    expect(c.suggestedTargetKg).toBe(79.2);
  });
  it('calls a sensible plan steady', () => {
    const c = checkTarget(80, 72, 12); // 0.67 kg a week, 0.83%
    expect(c.verdict).toBe('steady');
    expect(c.suggestedWeeks).toBeNull();
  });
  it('flags a hard but possible plan as ambitious, not unrealistic', () => {
    expect(checkTarget(80, 71, 8).verdict).toBe('ambitious'); // 1.125 kg a week, 1.4%
    expect(checkTarget(80, 70, 8).verdict).toBe('unrealistic'); // 1.25 kg a week is 1.56%
  });
  it('caps the absolute rate for heavier people too', () => {
    // 1.33% a week sounds fine, but it is 2 kg a week.
    expect(checkTarget(150, 130, 10).verdict).toBe('unrealistic');
  });
  it('holds gaining to a slower pace than losing', () => {
    expect(checkTarget(60, 65, 4).verdict).toBe('unrealistic');
    expect(checkTarget(60, 62, 12).verdict).toBe('steady');
  });
  it('treats a target within half a kilo as maintaining', () => {
    expect(checkTarget(80, 80.3, 12).verdict).toBe('maintain');
  });
  it('calls a small goal over a long time gentle', () => {
    expect(checkTarget(100, 99, 12).verdict).toBe('gentle');
  });
});

describe('points for a day', () => {
  it('gives nothing without the scale photo, however good the day was', () => {
    const allYes = { ate: true, moved: true, slept: true, intent: true };
    expect(dayPoints(log('2026-10-20', 80, false, allYes))).toBe(0);
    expect(dayCounts(log('2026-10-20', 80, false, allYes))).toBe(false);
  });
  it('gives nothing for a photo with no weight', () => {
    expect(dayPoints(log('2026-10-20', null, true, { ate: true }))).toBe(0);
  });
  it('gives 2 for the weigh-in and 1 per habit', () => {
    expect(dayPoints(log('2026-10-20', 80, true))).toBe(2);
    expect(dayPoints(log('2026-10-20', 80, true, { ate: true, moved: true, slept: false }))).toBe(4);
    expect(dayPoints(log('2026-10-20', 80, true, { ate: true, moved: true, slept: true, intent: true }))).toBe(6);
  });
});

describe('scoringPaceKg', () => {
  it('never lets a feeble target make progress trivial', () => {
    expect(scoringPaceKg(80, 79, 52)).toBe(0.2); // 0.25% of 80
  });
  it('never lets a crash target make progress impossible', () => {
    expect(scoringPaceKg(80, 60, 4)).toBe(0.8); // 1% of 80
    expect(scoringPaceKg(150, 100, 4)).toBe(1); // and never above 1 kg
  });
  it('uses the plan when it is sensible', () => {
    expect(scoringPaceKg(80, 74, 12)).toBe(0.5);
  });
});

describe('progressPoints', () => {
  const base = { targetKg: 74, paceKg: 0.5, days: 7 };
  it('gives everything for keeping pace, and nothing extra for beating it', () => {
    expect(progressPoints({ ...base, refKg: 80, avgKg: 79.5 })).toBe(10);
    expect(progressPoints({ ...base, refKg: 80, avgKg: 78 })).toBe(10);
  });
  it('gives a share for part of the pace', () => {
    expect(progressPoints({ ...base, refKg: 80, avgKg: 79.75 })).toBe(5);
  });
  it('gives zero, never a negative, for a week going the wrong way', () => {
    expect(progressPoints({ ...base, refKg: 80, avgKg: 80.6 })).toBe(0);
  });
  it('gives everything for reaching or holding the target', () => {
    expect(progressPoints({ ...base, refKg: 74.2, avgKg: 74.3 })).toBe(10);
    expect(progressPoints({ ...base, refKg: null, avgKg: 73.8 })).toBe(10);
  });
  it('expects less of a short round', () => {
    // A 3-day first round expects 3/7 of a week's pace.
    expect(progressPoints({ ...base, days: 3, refKg: 80, avgKg: 79.9 })).toBe(5);
  });
  it('gives nothing with no weigh-in to measure', () => {
    expect(progressPoints({ ...base, refKg: 80, avgKg: null })).toBe(0);
  });
  it('helps someone who needs to gain, too', () => {
    expect(progressPoints({ targetKg: 64, paceKg: 0.3, days: 7, refKg: 60, avgKg: 60.3 })).toBe(10);
    expect(progressPoints({ targetKg: 64, paceKg: 0.3, days: 7, refKg: 60, avgKg: 59.5 })).toBe(0);
  });
});

describe('rounds', () => {
  it('trims the first and last week to the duel', () => {
    // Wednesday 21 Oct to Wednesday 4 Nov.
    expect(roundsFor('2026-10-21', '2026-11-04')).toEqual([
      { index: 1, start: '2026-10-21', end: '2026-10-25' },
      { index: 2, start: '2026-10-26', end: '2026-11-01' },
      { index: 3, start: '2026-11-02', end: '2026-11-04' },
    ]);
  });
  it('returns nothing for an impossible range', () => {
    expect(roundsFor('2026-11-04', '2026-10-21')).toEqual([]);
  });
  it('settles a round on Tuesday, since Sunday can still be logged on Monday', () => {
    const r = { index: 1, start: '2026-10-19', end: '2026-10-25' };
    expect(isRoundFinal(r, '2026-10-26')).toBe(false);
    expect(isRoundFinal(r, '2026-10-27')).toBe(true);
  });
});

describe('scoreDuel', () => {
  const A = 'aaaaaaaa-0000-0000-0000-000000000000';
  const B = 'bbbbbbbb-0000-0000-0000-000000000000';
  const players = [
    {
      userId: A,
      startKg: 81, // typed at setup; the first counted weigh-in (80) replaces it
      targetKg: 74,
      logs: [
        log('2026-10-19', 80, true, { ate: true, moved: true }), // 4
        log('2026-10-20', 79.8, true, { ate: true, moved: true, slept: true, intent: true }), // 6
        log('2026-10-21', 79.6, false, { ate: true, moved: true, slept: true, intent: true }), // no photo: 0
      ],
    },
    {
      userId: B,
      startKg: 70,
      targetKg: 65,
      logs: [
        log('2026-10-19', 70, true), // 2
        log('2026-10-22', 69.9, true, { ate: true }), // 3
      ],
    },
  ];
  const score = scoreDuel({ startDate: '2026-10-19', endDate: '2027-01-10', today: '2026-10-27', players });

  it('takes the baseline from the first counted weigh-in, not the typed one', () => {
    expect(score.baselines[A]).toBe(80);
    expect(score.baselines[B]).toBe(70);
  });
  it('scores effort and progress per round', () => {
    const [a, b] = score.rounds[0].players;
    expect(a.effort).toBe(10);
    expect(a.counted).toBe(2);
    expect(a.total).toBe(12); // 10 effort + 2 progress
    expect(b.effort).toBe(5);
    expect(b.total).toBe(6);
  });
  it('settles the first round and starts counting the second', () => {
    expect(score.rounds[0].final).toBe(true);
    expect(score.rounds[0].winner).toBe(A);
    expect(score.wins).toEqual({ [A]: 1, [B]: 0 });
    expect(score.current?.index).toBe(2);
    expect(score.current?.winner).toBeNull();
    expect(score.current?.leader).toBe('tie');
  });
  it('leaves out rounds that have not started', () => {
    expect(score.rounds).toHaveLength(2);
  });
  it('counts a level round as a tie, not a win', () => {
    const level = scoreDuel({
      startDate: '2026-10-19',
      endDate: '2027-01-10',
      today: '2026-10-28',
      players: [
        { userId: A, startKg: 80, targetKg: 74, logs: [log('2026-10-19', 80, true)] },
        { userId: B, startKg: 70, targetKg: 65, logs: [log('2026-10-19', 70, true)] },
      ],
    });
    expect(level.rounds[0].winner).toBe('tie');
    expect(level.ties).toBe(1);
  });
});

describe('journeyPercent', () => {
  it('shows the share of the road, never the number', () => {
    expect(journeyPercent(80, 77, 74)).toBe(50);
    expect(journeyPercent(80, 81, 74)).toBe(0);
    expect(journeyPercent(80, 70, 74)).toBe(100);
    expect(journeyPercent(80, null, 74)).toBeNull();
  });
});

describe('insights', () => {
  const day = (date: string, weightKg: number | null, ate: boolean | null): InsightDay => ({
    date,
    weightKg,
    ate,
    moved: null,
    slept: null,
    intent: null,
    mood: null,
  });

  it('says nothing about a habit until it has enough pairs', () => {
    const r = habitEffect([day('2026-10-01', 80, true), day('2026-10-02', 79.8, false)], 'ate');
    expect(r.verdict).toBe('need_more');
    expect(r.hitRate).toBe(0.5);
  });
  it('spots a habit that lines up with the scale coming down', () => {
    const entries = [
      day('2026-10-01', 80.0, true),
      day('2026-10-02', 79.8, true),
      day('2026-10-03', 79.6, false),
      day('2026-10-04', 79.7, false),
      day('2026-10-05', 79.8, true),
      day('2026-10-06', 79.6, false),
      day('2026-10-07', 79.7, true),
    ];
    expect(habitEffect(entries, 'ate').verdict).toBe('good');
  });
  it('tracks each week against the one before', () => {
    const rows = weeklyTable([day('2026-10-05', 80, true), day('2026-10-12', 79.4, true)]);
    expect(rows.map((r) => r.changeKg)).toEqual([null, -0.6]);
  });
  it('keeps to the window asked for', () => {
    const r = computeInsights([day('2026-09-01', 80, true), day('2026-10-20', 79, true)], '2026-10-20', 30);
    expect(r.daysLogged).toBe(1);
    expect(r.from).toBe('2026-09-21');
  });
});
