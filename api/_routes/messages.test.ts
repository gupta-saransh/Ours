import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Guards the pieces added to chat this pass: deleting your own message (and
 * only your own) clears its reactions too, react/unreact upsert vs. delete
 * the single per-user reaction row, the send path skips the push for a
 * recipient the presence check says is already on the chat screen, and the
 * list response attaches each message's reactions.
 */

const h = vi.hoisted(() => ({
  message: {
    sender_id: 'user-A',
    image_data: null as string | null,
    image_thumb: null as string | null,
    audio_data: null as string | null,
  },
  calls: [] as { text: string; params: unknown[] }[],
  publishes: [] as { coupleId: string; event: string; data: unknown }[],
  pushes: [] as { userId: string }[],
  active: false,
  alreadySaved: false,
  qResults: [] as unknown[],
}));

vi.mock('../_lib/auth', () => ({
  requirePairedUser: vi.fn(async () => ({ id: 'user-A', couple_id: 'couple-1', display_name: 'A' })),
}));
vi.mock('../_lib/ably', () => ({
  publish: vi.fn(async (coupleId: string, event: string, data: unknown) => {
    h.publishes.push({ coupleId, event, data });
  }),
  isActiveInChat: vi.fn(async () => h.active),
}));
vi.mock('../_lib/push', () => ({
  sendPush: vi.fn(async (userId: string) => {
    h.pushes.push({ userId });
    return { delivered: true };
  }),
}));
vi.mock('../_lib/notify', () => ({ notify: vi.fn(async () => {}) }));
vi.mock('../_lib/envelope', () => ({
  encryptField: vi.fn(async () => null),
  readField: vi.fn(async (_cid: string, _ct: unknown, plaintext: string) => plaintext),
}));
vi.mock('../_lib/log', () => ({ log: vi.fn(), errorFields: vi.fn(() => ({})), flushLogs: vi.fn(async () => {}) }));
vi.mock('../_lib/transcode', () => ({
  // Real transcoding shells out to ffmpeg; unit tests stand in for it so they
  // stay fast and don't depend on a binary being present. A sentinel input of
  // 'FAIL' exercises the "transcode failed" path.
  transcodeToAac: vi.fn(async (dataUri: string) =>
    dataUri === 'FAIL'
      ? { ok: false, reason: 'transcode-failed' }
      : { ok: true, base64: 'VFJBTlNDT0RFRA==', mime: 'audio/mp4' }
  ),
}));
vi.mock('../_lib/db', () => ({
  one: vi.fn(async (text: string, params: unknown[] = []) => {
    h.calls.push({ text, params });
    if (text.startsWith('SELECT sender_id, image_data, image_thumb, audio_data FROM messages')) return h.message;
    if (text.startsWith('INSERT INTO messages') && h.alreadySaved) return undefined;
    if (text.startsWith('SELECT id, created_at::STRING')) return h.alreadySaved ? { id: params[0], created_at: 'then' } : undefined;
    if (text.startsWith('INSERT INTO messages')) return { id: 'm-new', created_at: '2026-07-19T00:00:00.000Z' };
    return undefined;
  }),
  q: vi.fn(async (text: string) => {
    h.calls.push({ text, params: [] });
    if (text.startsWith('SELECT id FROM users')) return [{ id: 'user-B' }];
    if (text.startsWith('SELECT id, sender_id, body')) return h.qResults;
    if (text.startsWith('SELECT message_id, user_id, emoji')) return h.qResults;
    return [];
  }),
}));

import handler from './messages';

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

describe('DELETE /api/messages/:id', () => {
  beforeEach(() => {
    h.message = { sender_id: 'user-A', image_data: null, image_thumb: null, audio_data: null };
    h.calls.length = 0;
    h.publishes.length = 0;
  });

  it('refuses to delete a message you did not send', async () => {
    h.message = { sender_id: 'user-B', image_data: null, image_thumb: null, audio_data: null };
    const res = makeRes();
    await handler({ method: 'DELETE', url: '/api/messages/m1', query: { id: 'm1' }, headers: {}, body: {} } as any, res);
    expect(res.statusCode).toBe(403);
  });

  it('deletes your own message and its reactions, and publishes message.deleted', async () => {
    const res = makeRes();
    await handler({ method: 'DELETE', url: '/api/messages/m1', query: { id: 'm1' }, headers: {}, body: {} } as any, res);
    expect(res.statusCode).toBe(200);
    expect(h.calls.some((c) => c.text.startsWith('DELETE FROM message_reactions'))).toBe(true);
    expect(h.calls.some((c) => c.text.startsWith('DELETE FROM messages'))).toBe(true);
    expect(h.publishes.some((p) => p.event === 'message.deleted' && (p.data as any).id === 'm1')).toBe(true);
  });
});

describe('POST /api/messages/:id (react/unreact)', () => {
  beforeEach(() => {
    h.message = { sender_id: 'user-A', image_data: null, image_thumb: null, audio_data: null };
    h.calls.length = 0;
    h.publishes.length = 0;
  });

  it('upserts a reaction and publishes it', async () => {
    const res = makeRes();
    await handler(
      { method: 'POST', url: '/api/messages/m1', query: { id: 'm1' }, headers: {}, body: { action: 'react', emoji: '❤️' } } as any,
      res
    );
    expect(res.statusCode).toBe(200);
    const insert = h.calls.find((c) => c.text.startsWith('INSERT INTO message_reactions'));
    expect(insert!.params).toEqual(['m1', 'user-A', '❤️']);
    expect(h.publishes).toContainEqual({
      coupleId: 'couple-1',
      event: 'message.reacted',
      data: { message_id: 'm1', user_id: 'user-A', emoji: '❤️' },
    });
  });

  it('rejects a react with no emoji', async () => {
    const res = makeRes();
    await handler(
      { method: 'POST', url: '/api/messages/m1', query: { id: 'm1' }, headers: {}, body: { action: 'react' } } as any,
      res
    );
    expect(res.statusCode).toBe(400);
  });

  it('unreact deletes the row and publishes a null emoji', async () => {
    const res = makeRes();
    await handler(
      { method: 'POST', url: '/api/messages/m1', query: { id: 'm1' }, headers: {}, body: { action: 'unreact' } } as any,
      res
    );
    expect(res.statusCode).toBe(200);
    const del = h.calls.find((c) => c.text.startsWith('DELETE FROM message_reactions'));
    expect(del!.params).toEqual(['m1', 'user-A']);
    expect(h.publishes).toContainEqual({
      coupleId: 'couple-1',
      event: 'message.reacted',
      data: { message_id: 'm1', user_id: 'user-A', emoji: null },
    });
  });
});

describe('GET /api/messages/:id — full audio fetch', () => {
  beforeEach(() => {
    h.calls.length = 0;
  });

  it('returns the full clip alongside the full image', async () => {
    h.message = { sender_id: 'user-A', image_data: null, image_thumb: null, audio_data: 'data:audio/mp4;base64,ABC' };
    const res = makeRes();
    await handler({ method: 'GET', url: '/api/messages/m1', query: { id: 'm1' }, headers: {}, body: {} } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ image_data: null, audio_data: 'data:audio/mp4;base64,ABC' });
  });
});

describe('POST /api/messages (send) — voice notes', () => {
  beforeEach(() => {
    h.calls.length = 0;
    h.publishes.length = 0;
    h.pushes.length = 0;
    h.active = false;
  });

  it('rejects a message with no text, photo, or audio', async () => {
    const res = makeRes();
    await handler({ method: 'POST', url: '/api/messages', query: {}, headers: {}, body: {} } as any, res);
    expect(res.statusCode).toBe(400);
  });

  it('normalizes the recorded clip through transcodeToAac before storing it', async () => {
    const res = makeRes();
    await handler(
      {
        method: 'POST',
        url: '/api/messages',
        query: {},
        headers: {},
        // The client's own claimed mime (audio/webm here) is irrelevant: the
        // server never trusts it, only what transcodeToAac actually returns.
        body: { audio: { data: 'data:audio/webm;base64,ABC', mime: 'audio/webm', durationMs: 4200, waveform: [0.2, 0.9, 1.4, -1] } },
      } as any,
      res
    );
    expect(res.statusCode).toBe(201);
    const insert = h.calls.find((c) => c.text.startsWith('INSERT INTO messages'));
    // couple_id, sender_id, body, body_ct, image_thumb, image_data, audio_data, audio_mime, audio_duration_ms, audio_waveform, reply_to_id
    expect(insert!.params[6]).toBe('data:audio/mp4;base64,VFJBTlNDT0RFRA==');
    expect(insert!.params[7]).toBe('audio/mp4');
    expect(insert!.params[8]).toBe(4200);
    // Out-of-range waveform values are clamped into 0..1 before storage.
    expect(JSON.parse(insert!.params[9] as string)).toEqual([0.2, 0.9, 1, 0]);
    expect(h.pushes).toEqual([{ userId: 'user-B' }]);
  });

  it('fails loudly (no silent pretend-send) when transcoding fails', async () => {
    const res = makeRes();
    await handler(
      {
        method: 'POST',
        url: '/api/messages',
        query: {},
        headers: {},
        body: { audio: { data: 'FAIL', mime: 'audio/webm', durationMs: 1000, waveform: [] } },
      } as any,
      res
    );
    expect(res.statusCode).toBe(500);
    expect(h.calls.some((c) => c.text.startsWith('INSERT INTO messages'))).toBe(false);
    expect(h.pushes).toEqual([]);
  });
});

describe('POST /api/messages (send) — presence-based push skip', () => {
  beforeEach(() => {
    h.calls.length = 0;
    h.publishes.length = 0;
    h.pushes.length = 0;
    h.active = false;
  });

  it('sends a push when the recipient is not active in chat', async () => {
    h.active = false;
    const res = makeRes();
    await handler(
      { method: 'POST', url: '/api/messages', query: {}, headers: {}, body: { body: 'hi' } } as any,
      res
    );
    expect(res.statusCode).toBe(201);
    expect(h.pushes).toEqual([{ userId: 'user-B' }]);
  });

  it('skips the push when the recipient is already on the chat screen', async () => {
    h.active = true;
    const res = makeRes();
    await handler(
      { method: 'POST', url: '/api/messages', query: {}, headers: {}, body: { body: 'hi' } } as any,
      res
    );
    expect(res.statusCode).toBe(201);
    expect(h.pushes).toEqual([]);
  });
});

describe('GET /api/messages (list) — reactions attached', () => {
  beforeEach(() => {
    h.calls.length = 0;
    h.qResults = [];
  });

  it('attaches each message its own reactions from a single batched query', async () => {
    h.qResults = [
      { id: 'm1', sender_id: 'user-A', body: 'hey', body_ct: null, image_thumb: null, has_image: false, reply_to_id: null, created_at: 't1' },
    ];
    const res = makeRes();
    // First q() call the mock sees is the message list; swap in reactions for the second.
    const dbMock = await import('../_lib/db');
    (dbMock.q as any).mockImplementationOnce(async () => h.qResults);
    (dbMock.q as any).mockImplementationOnce(async () => [{ message_id: 'm1', user_id: 'user-B', emoji: '👍' }]);

    await handler({ method: 'GET', url: '/api/messages', query: {}, headers: {}, body: {} } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.messages[0].reactions).toEqual([{ user_id: 'user-B', emoji: '👍' }]);
  });
});

/**
 * The wall between the two threads (v26). The secret thread has its own route
 * with its own unlock check; what matters here is that NOTHING in the ordinary
 * one can reach a secret row, whatever else changes about it. A missed filter
 * on any of these would put disappearing content into the permanent thread,
 * which is the exact failure this feature cannot have.
 */
describe('secret messages never surface through /api/messages', () => {
  beforeEach(() => {
    h.calls.length = 0;
    h.qResults = [];
  });

  it('excludes them from the list', async () => {
    const res = makeRes();
    await handler({ method: 'GET', url: '/api/messages', query: {}, headers: {}, body: {} } as any, res);
    const list = h.calls.find((c) => c.text.includes('FROM messages') && c.text.includes('ORDER BY created_at DESC'));
    expect(list!.text).toContain('AND NOT secret');
  });

  it('counts the two threads separately, never mixing them', async () => {
    const res = makeRes();
    await handler({ method: 'GET', url: '/api/messages/unread', query: {}, headers: {}, body: {} } as any, res);
    const counts = h.calls.filter((c) => c.text.includes('count(*)'));
    // One count per thread: the ordinary badge excludes secret rows, and the
    // secret badge counts only them. `secretUnread` is deliberately reachable
    // WITHOUT an unlock grant, since the dot is what tells you to go unlock.
    expect(counts.some((c) => c.text.includes('AND NOT secret'))).toBe(true);
    expect(counts.some((c) => c.text.includes('AND secret AND sender_id'))).toBe(true);
    expect(res.body).toHaveProperty('secretUnread');
  });

  it('reports zero secret unread rather than failing on a pre-migration deploy', async () => {
    const dbMock = await import('../_lib/db');
    (dbMock.one as any).mockImplementationOnce(async () => ({ secret_seen_at: 't' }));
    (dbMock.one as any).mockImplementationOnce(async () => {
      const err: any = new Error('column "secret" does not exist');
      err.code = '42703';
      throw err;
    });
    const res = makeRes();
    await handler({ method: 'GET', url: '/api/messages/unread', query: {}, headers: {}, body: {} } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.secretUnread).toBe(0);
  });

  it('excludes them from every single-message operation, to-timeline above all', async () => {
    const res = makeRes();
    await handler(
      { method: 'POST', url: '/api/messages/m1', query: { id: 'm1' }, headers: {}, body: { action: 'to-timeline' } } as any,
      res
    );
    const lookup = h.calls.find((c) => c.text.startsWith('SELECT sender_id, image_data'));
    expect(lookup!.text).toContain('AND NOT secret');
  });

  it('will not let a normal message quote a secret one', async () => {
    const res = makeRes();
    await handler(
      { method: 'POST', url: '/api/messages', query: {}, headers: {}, body: { body: 'hi', replyToId: 'm-secret' } } as any,
      res
    );
    const lookup = h.calls.find((c) => c.text.startsWith('SELECT id FROM messages WHERE id = $1'));
    expect(lookup!.text).toContain('AND NOT secret');
  });

  it('falls back cleanly on a deploy that has not migrated yet', async () => {
    // No `secret` column means no secret messages either, so retrying without
    // the filter is safe. Chat must not 500 in that window.
    const dbMock = await import('../_lib/db');
    (dbMock.q as any).mockImplementationOnce(async () => {
      const err: any = new Error('column "secret" does not exist');
      err.code = '42703';
      throw err;
    });
    const res = makeRes();
    await handler({ method: 'GET', url: '/api/messages', query: {}, headers: {}, body: {} } as any, res);
    expect(res.statusCode).toBe(200);
  });
});

describe('POST /api/messages (send) — a retry after a lost response', () => {
  const id = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
  const send = async (body: object) => {
    h.calls.length = h.publishes.length = h.pushes.length = 0;
    h.active = false;
    const res = makeRes();
    await handler({ method: 'POST', url: '/api/messages', query: {}, headers: {}, body } as any, res);
    return res;
  };

  it('stores the message under the id the app chose', async () => {
    h.alreadySaved = false;
    await send({ body: 'hi', id });
    const insert = h.calls.find((c) => c.text.startsWith('INSERT INTO messages'))!;
    expect(insert.params[11]).toBe(id);
    expect(insert.text).toContain('ON CONFLICT (id) DO NOTHING');
  });

  it('returns the saved message, and does not notify the partner twice', async () => {
    h.alreadySaved = true;
    const res = await send({ body: 'hi', id });
    h.alreadySaved = false;
    expect(res.statusCode).toBe(201);
    expect(res.body.message).toMatchObject({ id, created_at: 'then' });
    expect(h.pushes).toEqual([]);
  });

  it('sends the words without the quote when the quoted message is gone', async () => {
    const res = await send({ body: 'hi', id, replyToId: 'deleted' });
    expect(res.statusCode).toBe(201);
    expect(res.body.message.reply_to_id).toBeNull();
  });
});
