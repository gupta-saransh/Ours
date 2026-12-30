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

/**
 * Where this copy of Ribbon is running, for the signed-in devices list: the
 * home-screen app and a browser tab send identical user agents. Set once by
 * auth.tsx, so this module stays free of react-native imports.
 */
let clientKind = 'browser';
export function setClientKind(kind: 'browser' | 'home-screen' | 'android-app' | 'ios-app') {
  clientKind = kind;
}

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
  // `timeoutMs` gives up on a request that is going nowhere; without it a dead
  // connection can hang for minutes.
  opts: { method?: string; body?: unknown; headers?: Record<string, string>; timeoutMs?: number } = {}
): Promise<T> {
  const method = opts.method ?? 'GET';
  const startedAt = Date.now();
  const sentToken = authToken;
  const controller = opts.timeoutMs ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), opts.timeoutMs) : null;
  let res: Response;
  let data: any = null;
  try {
    res = await fetch(apiUrl(path), {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Client': clientKind,
        ...(sentToken ? { Authorization: `Bearer ${sentToken}` } : {}),
        ...(opts.headers ?? {}),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: controller?.signal,
    });
    // Inside the timeout too: the headers can arrive and the body still stall.
    data = await res.json().catch((err) => {
      if (controller?.signal.aborted) throw err;
      return null; // non-JSON response body
    });
  } catch {
    reportFailure(path, method, 0, 'network', Date.now() - startedAt);
    throw new ApiError(0, 'Cannot reach the server. Check your connection.');
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!res.ok) {
    const message = data?.error ?? `Request failed (${res.status})`;
    const code = typeof data?.code === 'string' ? data.code : undefined;
    reportFailure(path, method, res.status, message, Date.now() - startedAt);
    // Three conditions, all load-bearing.
    //  - a token was sent: a wrong password at sign-in is also a 401;
    //  - it is STILL the current token: a slow request made under the old one
    //    must not throw away the session somebody just signed in with;
    //  - the server says it is about the SESSION. The secret-chat grant answers
    //    401 as well, every 15 minutes by design. An older server sends no code,
    //    which means no automatic sign-out rather than a wrong one.
    if (res.status === 401 && sentToken && sentToken === authToken && code === SESSION_INVALID) {
      onUnauthorized?.(message);
    }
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
