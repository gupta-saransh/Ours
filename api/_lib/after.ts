type WaitUntil = (promise: Promise<unknown>) => void;

/**
 * Vercel's per-invocation `waitUntil`, if the platform is offering one.
 *
 * Vercel treats a finished response as a finished invocation and may FREEZE the
 * container even while we are still awaiting something. Handing the promise to
 * `waitUntil` keeps the invocation alive until it settles.
 *
 * Read off the request-context global rather than taking a dependency on
 * `@vercel/functions` for one function call. If that contract ever changes we
 * simply fall back to awaiting.
 */
export function platformWaitUntil(): WaitUntil | null {
  try {
    const holder = (globalThis as Record<symbol, unknown>)[Symbol.for('@vercel/request-context')] as
      | { get?: () => { waitUntil?: unknown } | undefined }
      | undefined;
    const fn = holder?.get?.()?.waitUntil;
    return typeof fn === 'function' ? (fn as WaitUntil) : null;
  } catch {
    return null;
  }
}

/**
 * Finish work the person is not waiting for, AFTER the response has been sent.
 * `work` must handle its own errors.
 */
export async function afterResponse(work: Promise<unknown>): Promise<void> {
  const wait = platformWaitUntil();
  if (wait) wait(work);
  else await work;
}
