import { errorFields, log } from './log';

/**
 * Transactional email, via Resend's REST API.
 *
 * Shaped like push.ts on purpose: one send function that NEVER throws, always
 * returns a machine-readable outcome, and logs every attempt with a `reason`
 * you can search for when someone says "the reset email never arrived". We call
 * the HTTP API with global fetch rather than pulling in the `resend` npm
 * package, the same way we use `web-push` for push but avoided a dependency for
 * one call elsewhere.
 *
 * SENDING DOMAIN: Resend refuses to send from a domain you have not verified.
 * DEFAULT_FROM is now an address on the app's own verified domain, so real
 * users receive mail from Ribbon rather than a sandbox sender. RESEND_FROM
 * still overrides it if you ever need a different address.
 *
 * RECEIVING ADDRESS: RESEND_TEST_RECIPIENT, if set, redirects EVERY send to
 * that one address regardless of the caller's `to`. It exists because Resend's
 * sandbox sender only delivers to the address on your own Resend account, so
 * testing against any signed-up account still lands somewhere you can read it.
 *
 * IT MUST BE UNSET ONCE A DOMAIN IS VERIFIED, and unsetting it is a Vercel env
 * change, not a code change: verifying the domain does NOT switch it off, so
 * while it lingers every reset code keeps arriving in your own inbox and no
 * real user ever gets theirs. Every send logs `redirected` so this is visible
 * in the logs rather than something you have to remember.
 */

const RESEND_ENDPOINT = 'https://api.resend.com/emails';

/** Sender on the app's own verified domain. Override with RESEND_FROM. */
const DEFAULT_FROM = 'Ribbon <info@theribbonapp.com>';

export type EmailReason =
  | 'not-configured' // RESEND_API_KEY is unset
  | 'send-failed'; // Resend turned the request away

export interface EmailResult {
  delivered: boolean;
  reason?: EmailReason;
}

export function emailConfigured(): boolean {
  return !!process.env.RESEND_API_KEY;
}

/** The address emails are sent from (verified-domain address, or the test sender). */
function fromAddress(): string {
  return process.env.RESEND_FROM?.trim() || DEFAULT_FROM;
}

/** The sandbox-mode override: redirects delivery to your own Resend account. */
function toAddress(to: string): string {
  return process.env.RESEND_TEST_RECIPIENT?.trim() || to;
}

/**
 * Send one email. `source` names the caller (e.g. 'password-reset') so a log
 * search can answer "did the reset mail go out". Never throws.
 */
export async function sendEmail(
  to: string,
  subject: string,
  text: string,
  source = 'unknown'
): Promise<EmailResult> {
  const done = (result: EmailResult, extra: Record<string, unknown> = {}): EmailResult => {
    log(result.delivered ? 'info' : 'error', 'email.send', {
      source,
      delivered: result.delivered,
      reason: result.reason,
      // Never the recipient address or the body: the address identifies a
      // person and the body can carry a code. The domain is enough to trace.
      to_domain: to.split('@')[1],
      // A boolean, never the override address: this is the one field that
      // answers "why did my code land in someone else's inbox" without
      // anyone having to remember RESEND_TEST_RECIPIENT is still set.
      redirected: toAddress(to) !== to,
      ...extra,
    });
    return result;
  };

  const key = process.env.RESEND_API_KEY?.trim();
  if (!key) {
    // Loud, not silent: a missing key means resets are quietly broken.
    return done({ delivered: false, reason: 'not-configured' });
  }

  try {
    const res = await fetch(RESEND_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from: fromAddress(), to: toAddress(to), subject, text }),
    });
    if (!res.ok) {
      // Resend's own explanation (unverified domain, bad key, rate limit).
      const body = await res.text().catch(() => '');
      return done({ delivered: false, reason: 'send-failed' }, {
        http_status: res.status,
        provider_body: body.slice(0, 300),
      });
    }
    return done({ delivered: true });
  } catch (err) {
    return done({ delivered: false, reason: 'send-failed' }, errorFields(err));
  }
}
