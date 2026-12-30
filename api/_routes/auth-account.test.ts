import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Deleting an account: the last one out takes the space with them, and a
 * partner who stays keeps it. The first half never worked: it compared a
 * CockroachDB count, which the driver returns as the STRING '0', against 0.
 */

const h = vi.hoisted(() => ({ calls: [] as string[], partners: [] as { id: string }[], failOn: null as string | null }));

vi.mock('../_lib/auth', () => ({ requireUser: vi.fn(async () => ({ id: 'me', couple_id: 'space' })) }));
vi.mock('../_lib/db', () => ({
  getPool: () => ({
    connect: async () => ({
      release() {},
      query: async (sql: string) => {
        h.calls.push(sql);
        if (h.failOn && sql.startsWith(h.failOn)) throw new Error('boom');
        if (sql.includes('information_schema')) return { rows: [{ table_name: 'users' }, { table_name: 'messages' }] };
        if (sql.startsWith('SELECT id FROM users')) return { rows: h.partners };
        return { rows: [] };
      },
    }),
  }),
}));

import handler from './auth-account';

async function run() {
  const res: any = {
    statusCode: 0,
    setHeader() {},
    status(c: number) {
      this.statusCode = c;
      return this;
    },
    json() {
      return this;
    },
    end() {
      return this;
    },
  };
  await handler({ method: 'DELETE', headers: {}, query: {}, url: '/api/auth/account' } as any, res);
  return res;
}
const ran = (start: string) => h.calls.some((c) => c.startsWith(start));

describe('DELETE /api/auth/account', () => {
  beforeEach(() => {
    h.calls.length = 0;
    h.partners = [];
    h.failOn = null;
  });

  it('takes the space too when nobody is left in it', async () => {
    expect((await run()).statusCode).toBe(200);
    expect(ran('DELETE FROM messages WHERE couple_id')).toBe(true);
    expect(ran('DELETE FROM couples')).toBe(true);
  });

  it('leaves the space, and the partner’s things, when they stay', async () => {
    h.partners = [{ id: 'them' }];
    await run();
    expect(ran('DELETE FROM messages WHERE sender_id')).toBe(true);
    expect(ran('DELETE FROM messages WHERE couple_id')).toBe(false);
    expect(ran('DELETE FROM couples')).toBe(false);
  });

  it('deletes nothing at all if any step fails', async () => {
    h.failOn = 'DELETE FROM messages';
    expect((await run()).statusCode).toBe(500);
    expect(h.calls.at(-1)).toBe('ROLLBACK');
    expect(ran('COMMIT')).toBe(false);
  });
});
