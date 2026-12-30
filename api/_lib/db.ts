import 'dotenv/config';
import { Pool } from 'pg';
import { errorFields, log } from './log';

let pool: Pool | undefined;

/**
 * Vercel freezes a function between requests. The pool's own idle timer freezes
 * with it, so after a quiet spell the pool still trusts connections the
 * database closed long ago. Wall-clock time does not freeze: past this gap,
 * start again with fresh ones.
 */
const STALE_POOL_MS = 30_000;
let lastUsedAt = 0;

export function getPool(): Pool {
  if (pool && Date.now() - lastUsedAt > STALE_POOL_MS) {
    // end() lets any checked-out client finish first.
    pool.end().catch(() => {});
    pool = undefined;
  }
  if (!pool) {
    if (!process.env.DATABASE_URL) {
      throw new Error('DATABASE_URL is not set');
    }
    // Serverless: keep the pool tiny; CockroachDB handles many small pools well.
    // Both timeouts exist so a dead connection fails in seconds instead of
    // leaving the request (and the person's "Sending…") hanging.
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 2,
      keepAlive: true,
      connectionTimeoutMillis: 10_000,
      query_timeout: 25_000,
    });
    // An idle connection dropping emits this, and an 'error' event nobody
    // listens to takes the whole process down, along with whatever request it
    // was serving. The pool has already discarded the connection by now.
    pool.on('error', (err) => log('warn', 'db.idle_connection_lost', errorFields(err)));
  }
  lastUsedAt = Date.now();
  return pool;
}

/** A query's first line is enough to identify it in a log; params never are. */
function sqlShape(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 160);
}

const SLOW_QUERY_MS = 1000;

export async function q<T = any>(text: string, params?: unknown[]): Promise<T[]> {
  const startedAt = Date.now();
  try {
    const { rows } = await getPool().query(text, params);
    const ms = Date.now() - startedAt;
    // Only the slow ones: logging every query would drown the signal.
    if (ms >= SLOW_QUERY_MS) log('warn', 'db.slow_query', { sql: sqlShape(text), duration_ms: ms, rows: rows.length });
    return rows as T[];
  } catch (err) {
    // NEVER log params: they carry note bodies, passwords, and ciphertext.
    log('error', 'db.query_failed', {
      sql: sqlShape(text),
      param_count: params?.length ?? 0,
      duration_ms: Date.now() - startedAt,
      ...errorFields(err),
    });
    throw err;
  }
}

export async function one<T = any>(text: string, params?: unknown[]): Promise<T | undefined> {
  const rows = await q<T>(text, params);
  return rows[0];
}
