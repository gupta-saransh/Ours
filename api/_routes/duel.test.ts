import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { scoreDuel, type DayLog } from '../_lib/duel-math';

/**
 * Guards Weight Duel's promises at the route level:
 *   - a partner who keeps their weight private is NEVER sent a kilo, an
 *     average, or their scale photo (not in the view, not in the SQL);
 *   - a day without its scale photo saves but scores nothing and stays quiet;
 *   - the partner's "weighed in" notification never carries the weight
 *     (notifications are stored in plaintext);
 *   - an unrealistic target is refused, with the way out in the message.
 */

const h = vi.hoisted(() => ({
  snap: null as any,
  sql: [] as string[],
  notified: [] as string[],
  photoRow: null as Record<string, unknown> | null,
  partner: { id: 'user-B', display_name: 'Saransh' } as Record<string, unknown> | null,
  partnerRoundRows: [] as Record<string, unknown>[],
}));

vi.mock('../_lib/auth', () => ({
  requirePairedUser: vi.fn(async () => ({ id: 'user-A', couple_id: 'couple-1', display_name: 'Anisha' })),
}));
vi.mock('../_lib/ably', () => ({ publish: vi.fn(async () => {}) }));
vi.mock('../_lib/log', () => ({ log: vi.fn(), flushLogs: vi.fn(async () => {}), errorFields: () => ({}) }));
vi.mock('../_lib/notify', () => ({
  notify: vi.fn(async (_c: string, _a: string, _k: string, text: string) => {
    h.notified.push(text);
  }),
}));
vi.mock('../_lib/envelope', () => ({
  encryptField: vi.fn(async () => null),
  readField: vi.fn(async (_c: string, _ct: unknown, plain: unknown) => plain ?? null),
}));
vi.mock('../_lib/duel-store', async (orig) => {
  const real = await orig<typeof import('../_lib/duel-store')>();
  return {
    ...real,
    duelSnapshot: vi.fn(async () => h.snap),
    snapshotFor: vi.fn(async () => h.snap),
    openChallenge: vi.fn(async () => h.snap?.challenge ?? null),
    playersOf: vi.fn(async () => h.snap?.players ?? []),
    sealNumber: vi.fn(async (_c: string, n: number) => ({ plain: String(n), ct: null })),
  };
});
vi.mock('../_lib/db', () => ({
  one: vi.fn(async (text: string, params: unknown[]) => {
    h.sql.push(text);
    if (text.startsWith('SELECT id, display_name FROM users')) return h.partner;
    if (text.startsWith('SELECT user_id, photo_data')) return h.photoRow;
    if (text.includes('INSERT INTO duel_entries')) {
      return {
        id: 'e1',
        entry_date: params[2],
        weight_kg: params[3],
        weight_ct: null,
        photo_thumb: params[6],
        proof: !!params[5],
        ate: params[7],
        moved: params[8],
        slept: params[9],
        intent: params[10],
        mood: params[11],
        note: params[12],
        note_ct: null,
      };
    }
    return undefined;
  }),
  q: vi.fn(async (text: string) => {
    h.sql.push(text);
    if (text.includes('ate, moved, slept, intent,\n            (photo_data IS NOT NULL) AS proof')) return h.partnerRoundRows;
    return [];
  }),
}));

import duel from './duel';
import duelEntry from './duel-entry';

function makeRes() {
  const res: any = {
    statusCode: 0,
    body: undefined,
    setHeader() {},
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
    end() {
      return this;
    },
  };
  return res;
}

async function call(handler: typeof duel, method: string, url: string, body?: unknown, query: Record<string, unknown> = {}) {
  const res = makeRes();
  await handler({ method, url, body, query, headers: {} } as any, res);
  return res;
}

const day = (date: string, weightKg: number | null, proof: boolean, extra: Partial<DayLog> = {}) => ({
  id: `${date}-${weightKg}`,
  entry_date: date,
  weightKg,
  proof,
  ate: null,
  moved: null,
  slept: null,
  intent: null,
  mood: null,
  ...extra,
});

function snapshot(partnerShares: boolean) {
  const challenge = {
    id: 'ch-1',
    couple_id: 'couple-1',
    status: 'active',
    created_by: 'user-A',
    start_date: '2026-10-19',
    end_date: '2027-01-10',
    last_round_announced: 0,
    created_at: '2026-10-19',
  };
  const players = [
    { userId: 'user-A', unit: 'kg', startKg: 80, targetKg: 74, shareWeight: false, tz: 'UTC', lastRemindedDate: null },
    { userId: 'user-B', unit: 'kg', startKg: 92, targetKg: 85, shareWeight: partnerShares, tz: 'UTC', lastRemindedDate: null },
  ];
  const logs = [
    { ...day('2026-10-19', 80, true, { ate: true }), user_id: 'user-A' },
    { ...day('2026-10-19', 92.4, true, { moved: true }), user_id: 'user-B' },
    { ...day('2026-10-20', 92.1, true), user_id: 'user-B' },
  ];
  const score = scoreDuel({
    startDate: challenge.start_date,
    endDate: challenge.end_date,
    today: '2026-10-21',
    players: players.map((p) => ({
      userId: p.userId,
      startKg: p.startKg,
      targetKg: p.targetKg,
      logs: logs.filter((l) => l.user_id === p.userId).map((l) => ({ ...l, date: l.entry_date })),
    })),
  });
  return { challenge, players, logs, score, today: '2026-10-21' };
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-21T08:00:00Z'));
});
afterAll(() => {
  vi.useRealTimers();
});
beforeEach(() => {
  h.sql.length = 0;
  h.notified.length = 0;
  h.photoRow = null;
  h.partner = { id: 'user-B', display_name: 'Saransh' };
  h.partnerRoundRows = [];
});

describe('what a partner can see', () => {
  it('sends no weight at all for a partner who keeps it private', async () => {
    h.snap = snapshot(false);
    const res = await call(duel, 'GET', '/api/duel');
    expect(res.statusCode).toBe(200);
    const partner = res.body.partner;
    expect(partner.shareWeight).toBe(false);
    expect(partner).not.toHaveProperty('latestKg');
    expect(partner).not.toHaveProperty('targetKg');
    expect(partner).not.toHaveProperty('startKg');
    // ...but the share of their journey is fine to show.
    expect(typeof partner.journey).toBe('number');
    // A week's average is a weight too.
    expect(res.body.rounds[0].players['user-B'].avgKg).toBeNull();
    expect(res.body.rounds[0].players['user-A'].avgKg).toBe(80);
    // And the query for their days never even reads the weight or the photo.
    const partnerQuery = h.sql.find((s) => s.includes('(photo_data IS NOT NULL) AS proof') && s.includes('BETWEEN'));
    expect(partnerQuery).toBeDefined();
    expect(partnerQuery).not.toContain('weight_kg');
    expect(partnerQuery).not.toContain('photo_thumb');
  });

  it('shows the numbers once they choose to share', async () => {
    h.snap = snapshot(true);
    const res = await call(duel, 'GET', '/api/duel');
    expect(res.body.partner.latestKg).toBe(92.1);
    expect(res.body.partner.targetKg).toBe(85);
    expect(res.body.rounds[0].players['user-B'].avgKg).toBeCloseTo(92.25, 2);
  });

  it('refuses their full scale photo unless they share', async () => {
    h.snap = snapshot(false);
    h.photoRow = { user_id: 'user-B', photo_data: 'data:image/jpeg;base64,AAAA' };
    const hidden = await call(duelEntry, 'GET', '/api/duel/e9', undefined, { id: 'e9' });
    expect(hidden.statusCode).toBe(403);

    h.snap = snapshot(true);
    const shown = await call(duelEntry, 'GET', '/api/duel/e9', undefined, { id: 'e9' });
    expect(shown.statusCode).toBe(200);
  });

  it('always gives you your own photo', async () => {
    h.snap = snapshot(false);
    h.photoRow = { user_id: 'user-A', photo_data: 'data:image/jpeg;base64,AAAA' };
    const res = await call(duelEntry, 'GET', '/api/duel/e1', undefined, { id: 'e1' });
    expect(res.statusCode).toBe(200);
    expect(res.body.photo).toContain('data:image/jpeg');
  });
});

describe('logging a day', () => {
  it('saves a day without its photo, but it scores nothing and tells nobody', async () => {
    h.snap = snapshot(false);
    const res = await call(duelEntry, 'PUT', '/api/duel/entry', { date: '2026-10-21', tz: 'UTC', weightKg: 79.8, ate: true });
    expect(res.statusCode).toBe(200);
    expect(res.body.counted).toBe(false);
    expect(res.body.points).toBe(0);
    expect(h.notified).toHaveLength(0);
  });

  it('counts a day with its photo, and the partner hears about it without the number', async () => {
    h.snap = snapshot(false);
    const res = await call(duelEntry, 'PUT', '/api/duel/entry', {
      date: '2026-10-21',
      tz: 'UTC',
      weightKg: 79.8,
      photoData: 'data:image/jpeg;base64,AAAA',
      photoThumb: 'data:image/jpeg;base64,AA',
      ate: true,
    });
    expect(res.body.counted).toBe(true);
    expect(res.body.points).toBe(3);
    expect(h.notified).toHaveLength(1);
    expect(h.notified[0]).toContain('weighed in');
    expect(h.notified[0]).not.toMatch(/\d/);
  });

  it('turns away a day older than yesterday', async () => {
    h.snap = snapshot(false);
    const res = await call(duelEntry, 'PUT', '/api/duel/entry', { date: '2026-10-19', tz: 'UTC', weightKg: 80 });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/today and yesterday/);
  });

  it('refuses anything that is not an image as proof', async () => {
    h.snap = snapshot(false);
    const res = await call(duelEntry, 'PUT', '/api/duel/entry', {
      date: '2026-10-21',
      tz: 'UTC',
      weightKg: 80,
      photoData: 'data:text/html;base64,PHNjcmlwdD4=',
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('starting a duel', () => {
  it('nudges an unrealistic target toward one that fits', async () => {
    h.snap = null;
    const res = await call(duel, 'POST', '/api/duel', { endDate: '2026-12-31', startKg: 80, targetKg: 60, unit: 'kg' });
    expect(res.statusCode).toBe(422);
    expect(res.body.error).toMatch(/Give it \d+ weeks/);
    expect(res.body.error).toMatch(/aim for [\d.]+ kg/);
  });

  it('needs a partner to duel', async () => {
    h.snap = null;
    h.partner = null;
    const res = await call(duel, 'POST', '/api/duel', { endDate: '2027-01-31', startKg: 80, targetKg: 75, unit: 'kg' });
    expect(res.statusCode).toBe(409);
  });

  it('asks for more than a few days', async () => {
    h.snap = null;
    const res = await call(duel, 'POST', '/api/duel', { endDate: '2026-11-01', startKg: 80, targetKg: 79, unit: 'kg' });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/at least 4 weeks/);
  });
});
