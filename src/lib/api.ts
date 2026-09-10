const BASE = process.env.EXPO_PUBLIC_API_URL || '';

export class ApiError extends Error {
  status: number;
  /** The server's machine-readable tag, when it sent one. See SESSION_INVALID. */
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * The one server code that means this session is over. Mirrors
 * SESSION_INVALID in api/_lib/auth.ts; keep the two strings in step.
 */
export const SESSION_INVALID = 'session_invalid';

let authToken: string | null = null;
export function setAuthToken(token: string | null) {
  authToken = token;
}
export function getAuthToken() {
  return authToken;
}
export function apiUrl(path: string) {
  return `${BASE}${path}`;
}

/**
 * What to do when the server stops accepting this session mid-use.
 *
 * Sessions are stateless 30-day JWTs that the server can revoke out from under
 * a running app: a password change, or (v29) signing in on another device,
 * since it is one device at a time now. Without this the revoked device just
 * threw a 401 from every screen it touched and sat there looking broken until
 * something happened to reload it. AuthProvider registers the real handler; a
 * callback rather than an import because auth.tsx already imports this module.
 */
let onUnauthorized: ((message: string) => void) | null = null;
export function setUnauthorizedHandler(fn: ((message: string) => void) | null) {
  onUnauthorized = fn;
}

export async function api<T = any>(
  path: string,
  // `headers` exists for the secret-chat unlock grant (X-Secret-Token), which is
  // a separate, short-lived credential from the session Bearer and is
  // deliberately never held in this module: see src/lib/secretChat.ts.
  opts: { method?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<T> {
  const method = opts.method ?? 'GET';
  const startedAt = Date.now();
  let res: Response;
  try {
    res = await fetch(apiUrl(path), {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        ...(opts.headers ?? {}),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  } catch {
    reportFailure(path, method, 0, 'network', Date.now() - startedAt);
    throw new ApiError(0, 'Cannot reach the server. Check your connection.');
  }
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    // non-JSON response body
  }
  if (!res.ok) {
    const message = data?.error ?? `Request failed (${res.status})`;
    const code = typeof data?.code === 'string' ? data.code : undefined;
    reportFailure(path, method, res.status, message, Date.now() - startedAt);
    // TWO conditions, and both are load-bearing.
    //
    //  : signing in with the wrong password is also a 401, and that
    //               must not read as a revoked session.
    //       : the server tags only the 401s that are actually about the
    //               SESSION. The secret-chat unlock grant answers 401 too, and
    //               it expires every 15 minutes by design, so without this
    //               check a grant quietly timing out signed people out of the
    //               whole app. An older server sends no code, which means no
    //               automatic sign-out rather than a wrong one: the safe way
    //               round.
    if (res.status === 401 && authToken && code === SESSION_INVALID) onUnauthorized?.(message);
    throw new ApiError(res.status, message, code);
  }
  return data as T;
}

/**
 * Report a failed call to the client logger. Lazily imported so this module
 * stays dependency-free (src/lib/log.ts imports from here), and never for the
 * log endpoint itself, which would loop.
 */
function reportFailure(path: string, method: string, status: number, message: string, ms: number): void {
  if (path.startsWith('/api/logs')) return;
  import('./log')
    .then(({ logClientError }) => {
      logClientError('client.api_failed', {
        path,
        method,
        status,
        // Server error copy, not user content.
        message: String(message).slice(0, 200),
        duration_ms: ms,
      });
    })
    .catch(() => {});
}
