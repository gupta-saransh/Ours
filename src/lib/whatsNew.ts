/**
 * "What's new": a lightweight changelog card shown once, the first time the
 * app opens after an update ships something user-facing. Web only, same "web
 * only, native skips" rule as the story-chapter ceremony key in
 * app/(tabs)/index.tsx, since native is not deployed and this only needs a
 * simple flag read on mount (no bundle-eval-time constraint like theme
 * presets, so no special handling beyond that).
 *
 * Deliberately shows only the LATEST entry, never a backlog: the point is a
 * quick "here is what changed", not homework.
 */

export interface WhatsNewEntry {
  /** Stable id; also the "have you seen this" marker written to storage. */
  id: string;
  title: string;
  bullets: string[];
}

// Newest first. Add an entry here whenever something user-facing ships.
export const WHATS_NEW: WhatsNewEntry[] = [
  {
    id: '2026-12-30-devices',
    title: 'Stay signed in',
    bullets: [
      'You can be signed in on more than one device now, so opening Ribbon somewhere else no longer signs you out here.',
      'Settings has a new Signed-in devices page. If you see one you do not know, sign it out from there and change your password.',
      'A message that cannot be sent now stays in your chat with a Try again, instead of jumping back into the box.',
    ],
  },
  {
    id: '2026-10-20-weight-duel',
    title: 'Challenges: Weight Duel',
    bullets: [
      'Tap Challenges on Home (or find it in Explore) and challenge your person to a Weight Duel. You each pick your own target and how long it runs.',
      'Weigh in each day with a photo of the scale and tick your habits. Every week is a round, and whoever wins the most weeks takes it.',
      'Your weight stays yours unless you choose to share it. Thumb Kiss has moved to Explore.',
    ],
  },
  {
    id: '2026-08-29-ribbon',
    title: 'We are Ribbon now',
    bullets: [
      'Same app, new name and a new mark: a bow, because a ribbon is the thing that ties two ends together.',
      'Find us at theribbonapp.com. Everything you have kept is exactly where you left it.',
      'Do not fancy today’s question? You can now ask for a different one, twice a day, as long as neither of you has answered yet.',
    ],
  },
  {
    id: '2026-08-20-fresh-questions',
    title: 'Fresh questions',
    bullets: [
      'Your daily question and This or That were repeating themselves. They now work through every question before any comes back.',
      'Loads of new ones too, and sillier: expect "If they were a biscuit, which one?" and "Toilet roll over or under".',
      'That is 165 days of questions and about two months of either/ors before you see a single repeat.',
    ],
  },
  {
    id: '2026-08-17-secret-chat',
    title: 'Secret chat',
    bullets: [
      'Tap Secret in the top corner of your chat, pick four digits, and it is yours. Your person picks their own.',
      'Everything in there fades once it has been read, 24 hours by default, and you can change that whenever. Tap a message and keep it if you want it to stay.',
      'Either of you can clear anything in there, for both of you. Once it goes, it is gone for good, for us too.',
    ],
  },
  {
    id: '2026-07-26-explore',
    title: 'A tidier home',
    bullets: [
      'To-dos, Dates and Wishes now live together under Plans, as three tabs at the top.',
      'The new Explore tab gathers everything else: your prompt, your streak, recaps and milestones.',
    ],
  },
  {
    id: '2026-07-26-thumb-kiss',
    title: 'Thumb Kiss',
    bullets: [
      "Open Thumb Kiss from Home. Hold the seal together at the same time and you'll feel it.",
      "No timing to get right, just both hold at once, whenever you're both free.",
      'How often you agree on This or That is now a little bar instead of a plain line.',
    ],
  },
  {
    id: '2026-07-26-voice-notes',
    title: 'Send a voice note',
    bullets: [
      'Tap the mic in chat to record a voice note. It sends with a little waveform you can tap to play back.',
      "You'll now see when your person is typing or recording, right above the message box.",
      "Forgot your password? There's a way back in now, no need to ask us for help.",
    ],
  },
  {
    id: '2026-07-19-chat-and-game',
    title: 'A tidier chat, a quicker game',
    bullets: [
      'Chat now keeps one steady column: photos line up with your words, and long messages wrap without breaking words in half.',
      'The second This or That question opens three hours after you both play, instead of waiting half a day.',
      'Your daily question arrives at 9:30 in the morning, and the end-of-day nudge at 9:30 at night.',
    ],
  },
  {
    id: '2026-07-19-countdown',
    title: 'Countdown banners',
    bullets: [
      'Birthdays and anniversaries now count down on Home, starting however many days before you choose (set it per milestone).',
      'A shared to-do list lives in its own tab: add tasks for either of you, tick them off together.',
      'Notes and Memories now live together in one Timeline, sorted by the day each moment happened.',
    ],
  },
];

const STORAGE_KEY = 'ours.whats-new-seen';

export function latestEntry(): WhatsNewEntry | null {
  return WHATS_NEW[0] ?? null;
}

export function hasSeenLatest(): boolean {
  const entry = latestEntry();
  if (!entry) return true;
  try {
    if (typeof localStorage === 'undefined') return true; // native: never shown, never blocks
    return localStorage.getItem(STORAGE_KEY) === entry.id;
  } catch {
    return true;
  }
}

export function markLatestSeen(): void {
  const entry = latestEntry();
  if (!entry) return;
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, entry.id);
  } catch {}
}
