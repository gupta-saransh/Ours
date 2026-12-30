import { describe, expect, it, vi } from 'vitest';
import { createOutbox, isRetryable, newMessageId } from './outbox';

const fail = (status: number) => Object.assign(new Error('x'), { status });
const setup = () => {
  const box = createOutbox<string>(async () => {});
  const sent: string[] = [];
  box.onSent((m) => sent.push(m));
  return { box, sent };
};
const item = (id: string, secret = false) => ({ id, secret, message: id });

describe('outbox', () => {
  it('retries a lost connection by itself, and hands over the saved message once', async () => {
    const { box, sent } = setup();
    const post = vi.fn().mockRejectedValueOnce(fail(0)).mockRejectedValueOnce(fail(504)).mockResolvedValue('saved');
    await box.send(item('a'), post);
    expect(post).toHaveBeenCalledTimes(3);
    expect(sent).toEqual(['saved']);
    expect(box.getItems()).toEqual([]);
  });

  it('keeps a message that will not go, marked, instead of losing it', async () => {
    const { box, sent } = setup();
    await box.send(item('a'), () => Promise.reject(fail(0)));
    expect(box.getItems()).toMatchObject([{ id: 'a', state: 'failed' }]);
    expect(sent).toEqual([]);
  });

  it('does not hammer a refusal, like a secret chat that has locked itself', async () => {
    const { box } = setup();
    const post = vi.fn().mockRejectedValue(fail(401));
    await box.send(item('a', true), post);
    expect(post).toHaveBeenCalledTimes(1);
    expect(box.getItems()[0].state).toBe('failed');
  });

  it('goes out when retried by hand', async () => {
    const { box, sent } = setup();
    const post = vi.fn().mockRejectedValueOnce(fail(401)).mockResolvedValue('saved');
    await box.send(item('a'), post);
    await box.retry('a');
    expect(sent).toEqual(['saved']);
  });

  it('retries only the failed ones it is asked about', async () => {
    const { box } = setup();
    const secret = vi.fn().mockRejectedValue(fail(401));
    const plain = vi.fn().mockRejectedValue(fail(400));
    await box.send(item('s', true), secret);
    await box.send(item('p'), plain);
    box.retryFailed((i) => !i.secret);
    await Promise.resolve();
    expect([secret.mock.calls.length, plain.mock.calls.length]).toEqual([1, 2]);
  });

  it('never sends one account’s message after signing out', async () => {
    let wake = () => {};
    const box = createOutbox<string>(() => new Promise<void>((done) => (wake = done)));
    const post = vi.fn().mockRejectedValue(fail(0));
    const running = box.send(item('a'), post);
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    box.clear();
    wake();
    await running;
    expect(post).toHaveBeenCalledTimes(1);
    expect(box.getItems()).toEqual([]);
  });
});

describe('ids and retry rules', () => {
  it('makes a uuid the server accepts, with or without crypto.randomUUID', () => {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(newMessageId()).toMatch(uuid);
    vi.stubGlobal('crypto', undefined);
    expect(newMessageId()).toMatch(uuid);
    vi.unstubAllGlobals();
  });

  it('retries trouble, not refusals', () => {
    expect([0, 408, 409, 429, 500, 504].map((s) => isRetryable(fail(s)))).toEqual(Array(6).fill(true));
    expect([400, 401, 403, 404].map((s) => isRetryable(fail(s)))).toEqual(Array(4).fill(false));
  });
});
