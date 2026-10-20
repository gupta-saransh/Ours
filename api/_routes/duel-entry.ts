import type { VercelRequest } from '@vercel/node';
import { one, q } from '../_lib/db';
import { requirePairedUser } from '../_lib/auth';
import { publish } from '../_lib/ably';
import { notify } from '../_lib/notify';
import { encryptField } from '../_lib/envelope';
import { route, HttpError } from '../_lib/respond';
import { log } from '../_lib/log';
import { addDays, checkLogDate, dayCounts, dayPoints, isRoundFinal, localDate, roundsFor, type DayLog } from '../_lib/duel-math';
import { openChallenge, playersOf, sealNumber, utcToday } from '../_lib/duel-store';
import { decodeMine, readKg, readTz } from './duel';

/**
 * Logging a day of the duel.
 *
 *   PUT    /api/duel/entry            { date, tz, weightKg, photoData?, photoThumb?,
 *                                       ate, moved, slept, intent, mood, note }
 *   DELETE /api/duel/entry?date=      clear that day
 *   GET    /api/duel/:id              the full-size scale photo of one entry
 *
 * THE PHOTO IS THE PROOF. A day saves without one (so habits ticked at night
 * are never lost), but it does not COUNT, and scores nothing, until it has a
 * weight AND its scale photo. That rule lives in duel-math's dayCounts, so this
 * route, the board and the cron can never disagree about it.
 *
 * photoData semantics: omitted keeps the photo already there, null removes it,
 * a string replaces it. The phone has already compressed it (1024px JPEG for
 * the proof, 320px for the thumbnail); the caps below are a backstop.
 *
 * Only today and yesterday, by the logger's own clock. Yesterday stays open for
 * the habits you forgot before midnight, which is also why a week only
 * settles on Tuesday.
 */

const PHOTO_MAX = 600_000; // ~440 KB of JPEG as a data URL
const THUMB_MAX = 80_000;

function validImage(value: unknown, maxLen: number): string {
  if (typeof value !== 'string' || !/^data:image\/(jpeg|png|webp);base64,/.test(value)) {
    throw new HttpError(400, 'The proof needs to be a photo');
  }
  if (value.length > maxLen) throw new HttpError(413, 'That photo is too large. Try again and it will be shrunk first.');
  return value;
}

function tri(v: unknown): boolean | null {
  return v === true ? true : v === false ? false : null;
}

function readMood(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 5) throw new HttpError(400, 'Mood is 1 to 5');
  return v;
}

const DATE_ERRORS: Record<string, string> = {
  invalid: 'That is not a real day',
  future: 'That day has not happened yet',
  too_old: 'Only today and yesterday can be logged',
};

function idParam(req: VercelRequest): string | null {
  const raw = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
  return typeof raw === 'string' && raw !== 'entry' ? raw : null;
}

export default route(['GET', 'PUT', 'POST', 'DELETE'], async (req, res) => {
  const user = await requirePairedUser(req);
  const cid = user.couple_id;

  // ---- GET /api/duel/:id, the full proof photo ----
  if (req.method === 'GET') {
    const id = idParam(req);
    if (!id) throw new HttpError(404, 'Not found');
    const row = await one<{ user_id: string; photo_data: string | null }>(
      'SELECT user_id, photo_data FROM duel_entries WHERE id = $1 AND couple_id = $2',
      [id, cid]
    );
    if (!row || !row.photo_data) throw new HttpError(404, 'Not found');
    if (row.user_id !== user.id) {
      // A scale photo shows the number, so it follows the weight switch.
      const ch = await openChallenge(cid);
      const owner = ch ? (await playersOf(cid, ch.id)).find((p) => p.userId === row.user_id) : null;
      if (!owner?.shareWeight) throw new HttpError(403, 'They keep their numbers to themselves.');
    }
    res.status(200).json({ photo: row.photo_data });
    return;
  }

  const ch = await openChallenge(cid);
  if (!ch || ch.status !== 'active' || !ch.start_date) throw new HttpError(409, 'Start a duel first, then the logging begins.');
  const players = await playersOf(cid, ch.id);
  const me = players.find((p) => p.userId === user.id);
  if (!me) throw new HttpError(409, 'Join the duel first.');

  const body = (req.body ?? {}) as Record<string, any>;
  const tz = readTz(body.tz) ?? me.tz;
  if (tz && tz !== me.tz) {
    await q('UPDATE duel_players SET tz = $3 WHERE challenge_id = $1 AND user_id = $2', [ch.id, user.id, tz]);
  }
  const myToday = localDate(tz);
  const date = req.method === 'DELETE' ? (Array.isArray(req.query.date) ? req.query.date[0] : req.query.date) : body.date;
  const verdict = checkLogDate(date, myToday);
  if (verdict !== 'ok') throw new HttpError(400, DATE_ERRORS[verdict]);
  const day = date as string;

  if (day > ch.end_date) throw new HttpError(409, 'The duel has already finished.');
  // A settled week stays settled: its winner has been announced.
  const round = roundsFor(ch.start_date, ch.end_date).find((r) => day >= r.start && day <= r.end);
  if (round && isRoundFinal(round, utcToday())) throw new HttpError(409, 'That week is already settled.');

  const existing = await one<Record<string, any>>(
    `SELECT id, (photo_data IS NOT NULL) AS proof, photo_data, photo_thumb, weight_kg, weight_ct, ate, moved, slept, intent
     FROM duel_entries WHERE user_id = $1 AND entry_date = $2`,
    [user.id, day]
  );

  if (req.method === 'DELETE') {
    await q('DELETE FROM duel_entries WHERE user_id = $1 AND entry_date = $2 AND couple_id = $3', [user.id, day, cid]);
    await publish(cid, 'duel.updated', { by: user.id, date: day });
    res.status(200).json({ entry: null, counted: false, points: 0 });
    return;
  }

  // ---- save ----
  const weightKg = body.weightKg === null || body.weightKg === undefined || body.weightKg === '' ? null : readKg(body.weightKg, 'Weight');
  let photoData: string | null = existing?.photo_data ?? null;
  let photoThumb: string | null = existing?.photo_thumb ?? null;
  if (body.photoData === null) {
    photoData = null;
    photoThumb = null;
  } else if (body.photoData !== undefined) {
    photoData = validImage(body.photoData, PHOTO_MAX);
    photoThumb = body.photoThumb ? validImage(body.photoThumb, THUMB_MAX) : null;
  }
  const habits = { ate: tri(body.ate), moved: tri(body.moved), slept: tri(body.slept), intent: tri(body.intent) };
  const mood = readMood(body.mood);
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';

  const nothing =
    weightKg === null && !photoData && Object.values(habits).every((h) => h === null) && mood === null && !note;
  if (nothing) {
    if (existing) await q('DELETE FROM duel_entries WHERE id = $1', [existing.id]);
    await publish(cid, 'duel.updated', { by: user.id, date: day });
    res.status(200).json({ entry: null, counted: false, points: 0 });
    return;
  }

  const sealedWeight = weightKg === null ? { plain: null as string | null, ct: null as Buffer | null } : await sealNumber(cid, weightKg);
  const noteCt = note ? await encryptField(cid, note) : null;
  const saved = await one<Record<string, any>>(
    `INSERT INTO duel_entries (couple_id, user_id, entry_date, weight_kg, weight_ct, photo_data, photo_thumb,
                               ate, moved, slept, intent, mood, note, note_ct)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     ON CONFLICT (user_id, entry_date) DO UPDATE SET
       weight_kg = excluded.weight_kg, weight_ct = excluded.weight_ct,
       photo_data = excluded.photo_data, photo_thumb = excluded.photo_thumb,
       ate = excluded.ate, moved = excluded.moved, slept = excluded.slept, intent = excluded.intent,
       mood = excluded.mood, note = excluded.note, note_ct = excluded.note_ct, updated_at = now()
     RETURNING id, entry_date::STRING AS entry_date, weight_kg, weight_ct, photo_thumb,
               (photo_data IS NOT NULL) AS proof, ate, moved, slept, intent, mood::INT4 AS mood, note, note_ct`,
    [
      cid,
      user.id,
      day,
      sealedWeight.plain,
      sealedWeight.ct,
      photoData,
      photoThumb,
      habits.ate,
      habits.moved,
      habits.slept,
      habits.intent,
      mood,
      noteCt ? '' : note,
      noteCt,
    ]
  );

  const dayLog: DayLog = { date: day, weightKg, proof: !!photoData, ...habits };
  const counted = dayCounts(dayLog);
  const wasCounted = !!existing?.proof && (existing.weight_kg || existing.weight_ct);
  await publish(cid, 'duel.updated', { by: user.id, date: day });

  // The partner hears about it once a day: the moment today first counts.
  // Never a weight in the text, notifications are stored in plaintext.
  if (counted && !wasCounted && day === myToday) {
    const partner = players.find((p) => p.userId !== user.id);
    const theyLogged = partner
      ? await one(
          `SELECT 1 FROM duel_entries
           WHERE user_id = $1 AND entry_date = $2 AND photo_data IS NOT NULL
             AND (weight_ct IS NOT NULL OR weight_kg IS NOT NULL)`,
          [partner.userId, localDate(partner.tz)]
        )
      : null;
    await notify(
      cid,
      user.id,
      'duel',
      theyLogged ? `${user.display_name} weighed in too. Neck and neck today ✦` : `${user.display_name} weighed in. Your move ✦`
    );
  }
  log('info', 'duel.entry_saved', { counted, had_photo: !!photoData, is_today: day === myToday, yesterday: day === addDays(myToday, -1) });

  res.status(200).json({ entry: await decodeMine(cid, saved!), counted, points: dayPoints(dayLog) });
});
