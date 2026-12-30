import type { VercelRequest, VercelResponse } from '@vercel/node';

import { flushLogs, log } from './_lib/log';
import authSignup from './_routes/auth-signup';
import authLogin from './_routes/auth-login';
import authMe from './_routes/auth-me';
import authAccount from './_routes/auth-account';
import authProfile from './_routes/auth-profile';
import authChangePassword from './_routes/auth-change-password';
import authForgotPassword from './_routes/auth-forgot-password';
import authResetPassword from './_routes/auth-reset-password';
import authSessions from './_routes/auth-sessions';
import coupleCreate from './_routes/couple-create';
import coupleJoin from './_routes/couple-join';
import coupleGet from './_routes/couple-get';
import memories from './_routes/memories';
import memoryItem from './_routes/memory-item';
import memoryComments from './_routes/memory-comments';
import commentItem from './_routes/comment-item';
import notes from './_routes/notes';
import noteItem from './_routes/note-item';
import milestones from './_routes/milestones';
import milestoneItem from './_routes/milestone-item';
import notifications from './_routes/notifications';
import bucket from './_routes/bucket';
import bucketItem from './_routes/bucket-item';
import home from './_routes/home';
import prompts from './_routes/prompts';
import dates from './_routes/dates';
import dateItem from './_routes/date-item';
import wishlist from './_routes/wishlist';
import wishlistItem from './_routes/wishlist-item';
import reflection from './_routes/reflection';
import pushSubscribe from './_routes/push-subscribe';
import pushVapid from './_routes/push-vapid';
import nudge from './_routes/nudge';
import ablyToken from './_routes/ably-token';
import adminAuth from './_routes/admin-auth';
import adminStats from './_routes/admin-stats';
import messages from './_routes/messages';
import cronReminders from './_routes/cron-reminders';
import clientLogs from './_routes/logs';
import game from './_routes/game';
import referral from './_routes/referral';
import todos from './_routes/todos';
import todoItem from './_routes/todo-item';
import thumbKiss from './_routes/thumb-kiss';
import book from './_routes/book';
import secretChat from './_routes/secret-chat';
import secretCode from './_routes/secret-code';
import duel from './_routes/duel';
import duelEntry from './_routes/duel-entry';

type Handler = (req: VercelRequest, res: VercelResponse) => Promise<void>;

/**
 * The entire API is ONE serverless function (Vercel Hobby caps deployments at
 * 12 functions). vercel.json rewrites /api/* here; the original path arrives
 * untouched on req.url. Handlers live in api/_routes/ — underscore-prefixed
 * folders are never deployed as functions.
 *
 * Adding an endpoint = new module in api/_routes/ + one entry in this table.
 * ':id' as the second segment binds to req.query.id, matching Vercel's own
 * [id].ts convention, so handlers are written exactly as standalone ones.
 */
const routes: Partial<Record<string, Handler>> = {
  'auth/signup': authSignup,
  'auth/login': authLogin,
  'auth/me': authMe,
  'auth/account': authAccount,
  'auth/profile': authProfile,
  'auth/change-password': authChangePassword,
  'auth/forgot-password': authForgotPassword,
  'auth/reset-password': authResetPassword,
  'auth/sessions': authSessions,
  'couple/create': coupleCreate,
  'couple/join': coupleJoin,
  couple: coupleGet,
  memories,
  'memories/:id': memoryItem,
  comments: memoryComments,
  'comments/:id': commentItem,
  notes,
  'notes/:id': noteItem,
  milestones,
  'milestones/:id': milestoneItem,
  notifications,
  bucket,
  'bucket/:id': bucketItem,
  home,
  'prompt/today': prompts,
  'prompt/history': prompts,
  'prompt/skip': prompts,
  dates,
  'dates/:id': dateItem,
  wishlist,
  'wishlist/:id': wishlistItem,
  reflection,
  'reflection/history': reflection,
  'push/subscribe': pushSubscribe,
  'push/vapid-public-key': pushVapid,
  nudge,
  'ably-token': ablyToken,
  'admin/auth': adminAuth,
  'admin/stats': adminStats,
  messages,
  'messages/seen': messages,
  'messages/unread': messages,
  'messages/:id': messages,
  'cron/reminders': cronReminders,
  logs: clientLogs,
  'game/today': game,
  referral,
  todos,
  'todos/:id': todoItem,
  'thumb-kiss': thumbKiss,
  book,
  // Secret chat keeps everything to two path segments on purpose: the router
  // below only resolves `a/b` and `a/:id`, so `secret/chat/:id` would never
  // match. Hyphenated first segment, same shape as messages/messages/:id.
  'secret-chat': secretChat,
  'secret-chat/seen': secretChat,
  'secret-chat/unread': secretChat,
  'secret-chat/settings': secretChat,
  'secret-chat/:id': secretChat,
  'secret-code': secretCode,
  'secret-code/unlock': secretCode,
  // Weight Duel (Explore > Challenges). Exact sub-paths first; `duel/:id` is
  // the full-size proof photo of one entry and only catches what is left.
  duel,
  'duel/join': duel,
  'duel/settings': duel,
  'duel/end': duel,
  'duel/insights': duel,
  'duel/entry': duelEntry,
  'duel/:id': duelEntry,
};

function pathSegments(req: VercelRequest): string[] {
  // Rewrites preserve the original URL; fall back to the ?path= query param
  // that the rewrite appends, in case a platform version changes behavior.
  const pathname = (req.url ?? '').split('?')[0];
  let rel = pathname.replace(/^\/api\/?/, '');
  if (!rel) {
    const raw = req.query.path;
    rel = Array.isArray(raw) ? raw.join('/') : (raw ?? '');
  }
  return rel.split('/').filter(Boolean);
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const segments = pathSegments(req);
  const path = segments.join('/');

  let match = routes[path];
  if (!match && segments.length === 2) {
    match = routes[`${segments[0]}/:id`];
    if (match) req.query.id = segments[1];
  }

  if (!match) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.status(404).json({ error: `No API route for "${path}"` });
    // route() never runs for an unknown path, so log (and ship) it here.
    log('warn', 'http.no_route', { method: req.method, path: `/api/${path}`, status: 404 });
    await flushLogs();
    return;
  }
  await match(req, res);
}
