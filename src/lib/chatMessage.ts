import type { ReactionRow } from './chatReactions';

/** One message as the chat screen holds it. */
export interface ChatMessage {
  id: string;
  sender_id: string;
  body: string;
  image_thumb?: string | null;
  has_image?: boolean;
  has_audio?: boolean;
  audio_mime?: string | null;
  audio_duration_ms?: number | null;
  audio_waveform?: number[] | null;
  reply_to_id?: string | null;
  reactions?: ReactionRow[];
  created_at: string;
  pending?: boolean;
  /** Could not be sent; still here so it can be tried again. */
  failed?: boolean;
  // Secret thread only. `expires_at` null means kept (or the timer was off when
  // it was sent); `system_text` marks a contentless timer notice, which renders
  // as a centred chip rather than a bubble.
  expires_at?: string | null;
  ttl_seconds?: number | null;
  kept_by?: string | null;
  /** Null until your person has actually opened the thread; their read is what starts the clock. */
  timer_started_at?: string | null;
  system_text?: string | null;
}
