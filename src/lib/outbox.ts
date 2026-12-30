/**
 * Messages on their way out.
 *
 * A send used to be one request with no time limit: a phone changing networks
 * left it on "Sending…" for as long as the socket took to die, then the words
 * jumped back into the box, even when the server had in fact saved them and only
 * the reply was lost. So now every message has an id chosen HERE, which makes
 * trying again safe (the server recognises it), and one that still cannot go
 * stays in the thread, marked, with a way to retry.
 *
 * Lives outside the chat screen so leaving the screen does not lose a message
 * that is mid-send. Memory only: secret drafts must not reach storage.
 * No React or react-native imports, so it is tested under plain node.
 */

export interface OutboxItem<M> {
  id: string;
  /** Which thread, and therefore which credential, it goes out with. */
  secret: boolean;
  state: 'sending' | 'failed';
  /** What the thread shows meanwhile. */
  message: M;
}

export type Post<M> = () => Promise<M>;

const RETRY_DELAYS_MS = [1_000, 3_000];

/** Worth trying again by itself? Not a refusal: a locked secret chat (401) waits for a person. */
export function isRetryable(err: unknown): boolean {
  const status = (err as { status?: number } | null)?.status;
  return status === undefined || status === 0 || status === 408 || status === 409 || status === 429 || status >= 500;
}

export function newMessageId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  // Hermes has no crypto.randomUUID. This id has to be unique, not secret.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = Math.floor(Math.random() * 16);
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function createOutbox<M>(sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))) {
  let items: OutboxItem<M>[] = []; // newest first, like the thread
  const posts = new Map<string, Post<M>>();
  const watchers = new Set<() => void>();
  const sentListeners = new Set<(sent: M, item: OutboxItem<M>) => void>();

  const set = (next: OutboxItem<M>[]) => {
    items = next;
    watchers.forEach((fn) => fn());
  };
  const mark = (id: string, state: OutboxItem<M>['state']) =>
    set(items.map((i) => (i.id === id ? { ...i, state } : i)));

  async function run(id: string): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const post = posts.get(id);
      if (!post) return; // removed while waiting
      try {
        const sent = await post();
        const item = items.find((i) => i.id === id);
        if (!item) return;
        // Into the thread first, out of here second, so it never blinks out.
        sentListeners.forEach((fn) => fn(sent, item));
        remove(id);
        return;
      } catch (err) {
        if (!isRetryable(err) || attempt >= RETRY_DELAYS_MS.length) {
          mark(id, 'failed');
          return;
        }
        await sleep(RETRY_DELAYS_MS[attempt]);
      }
    }
  }

  function remove(id: string): void {
    posts.delete(id);
    set(items.filter((i) => i.id !== id));
  }

  function retry(id: string): Promise<void> {
    if (items.find((i) => i.id === id)?.state !== 'failed') return Promise.resolve();
    mark(id, 'sending');
    return run(id);
  }

  return {
    getItems: () => items,
    watch(fn: () => void) {
      watchers.add(fn);
      return () => void watchers.delete(fn);
    },
    onSent(fn: (sent: M, item: OutboxItem<M>) => void) {
      sentListeners.add(fn);
      return () => void sentListeners.delete(fn);
    },
    send(item: Omit<OutboxItem<M>, 'state'>, post: Post<M>): Promise<void> {
      posts.set(item.id, post);
      set([{ ...item, state: 'sending' }, ...items]);
      return run(item.id);
    },
    retry,
    /** Everything that gave up, oldest first. For when the app comes back to the front. */
    retryFailed(which: (item: OutboxItem<M>) => boolean): void {
      for (const i of [...items].reverse()) if (i.state === 'failed' && which(i)) void retry(i.id);
    },
    remove,
    /** Signing out: nothing of one account may go out as another. */
    clear(): void {
      posts.clear();
      set([]);
    },
  };
}
