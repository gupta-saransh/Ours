import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  Animated,
  AppState,
  FlatList,
  KeyboardAvoidingView,
  Linking,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import * as FileSystem from 'expo-file-system';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import {
  ChevronLeft,
  ImagePlus,
  ImageDown,
  Lock,
  Mic,
  Pause,
  Pin,
  PinOff,
  Play,
  Plus,
  Reply,
  Send,
  Timer,
  Trash2,
  X,
} from 'lucide-react-native';
import { api, ApiError } from '@/lib/api';
import {
  codeStatus as fetchCodeStatus,
  formatRemaining,
  isUnlocked,
  lock as lockSecret,
  onLockChange,
  remainingMs,
  secretApi,
  setCode as saveCode,
  tickIntervalMs,
  unlock as unlockSecret,
} from '@/lib/secretChat';
import { useAuth } from '@/lib/auth';
import { useChatPresence, useCoupleEvent, usePartnerPresence } from '@/lib/realtime';
import { useToast } from '@/lib/toast';
import { successHaptic, tapHaptic } from '@/lib/haptics';
import { Avatar } from '@/components/Avatar';
import { Empty, PrimaryButton, SecondaryButton } from '@/components/kit';
import { Sheet } from '@/components/Sheet';
import { ReactionPicker } from '@/components/ReactionPicker';
import { applyReaction, groupReactions, nextReactionAction, QUICK_REACTIONS } from '@/lib/chatReactions';
import { BUBBLE_TEXT_WRAP, bubbleImageSize, bubbleMaxWidth, bubbleQuoteWidth, bubbleVoiceWidth } from '@/lib/bubbleLayout';
import { colors, font, radius, sp, text } from '@/theme';
import { formatChatDay, formatTime, parseTimestamp, sameLocalDay } from '@/lib/format';
import { formatClipDuration, WAVEFORM_BARS } from '@/lib/audioWaveform';
import { useVoiceRecorder } from '@/lib/useVoiceRecorder';
import type { ChatMessage as Message } from '@/lib/chatMessage';
import { outbox } from '@/lib/chatOutbox';
import { newMessageId } from '@/lib/outbox';
import { CodeInput } from '@/components/CodeInput';

interface TtlOption {
  seconds: number;
  label: string;
}

/** How far a bubble must be dragged right before releasing it triggers a reply. */
const SWIPE_TRIGGER = 44;
const SWIPE_MAX = 64;

/** The thread's centred content column (the list, reply bar, and composer all share it). */
const LIST_MAX_WIDTH = 680;

// Bubbles now open on a plain tap rather than a long-press, but a slightly
// dragged tap or a double-tap can still read as a text-selection gesture on
// iOS/Android Safari & Chrome, triggering the browser's own text-selection UI
// (blue highlight + a native Copy/Look Up/Translate callout) on top of
// everything. That native callout was the original "screen turns blue" bug.
// -webkit-touch-callout suppresses the callout itself; userSelect suppresses
// the highlight. Native (iOS/Android app, not a browser) ignores these.
const noSelect =
  Platform.OS === 'web'
    ? ({ userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none' } as any)
    : null;

// Matches http(s) links and bare www. ones; trailing punctuation is not part
// of the link ("check https://a.co/x!" should not include the bang).
const URL_RE = /((?:https?:\/\/|www\.)[^\s]+)/gi;

function trimUrl(raw: string): { url: string; trailing: string } {
  const m = raw.match(/[.,;:!?)\]]+$/);
  const trailing = m ? m[0] : '';
  return { url: raw.slice(0, raw.length - trailing.length), trailing };
}

/**
 * Message text with URLs rendered as tappable links. Long tokens still wrap
 * (see bubbleText's web word-break), so a pasted URL flows onto new lines
 * instead of pushing the bubble off screen.
 */
function LinkedText({ body, style, linkColor }: { body: string; style: any; linkColor: string }) {
  const parts = body.split(URL_RE);
  if (parts.length === 1) return <Text style={style}>{body}</Text>;
  return (
    <Text style={style}>
      {parts.map((part, i) => {
        // A fresh non-global test: .test() on a /g/ regex is stateful.
        if (!/^(?:https?:\/\/|www\.)/i.test(part)) return <Text key={i}>{part}</Text>;
        const { url, trailing } = trimUrl(part);
        const href = url.startsWith('www.') ? `https://${url}` : url;
        return (
          <Text key={i}>
            <Text
              style={{ color: linkColor, textDecorationLine: 'underline' }}
              onPress={() => Linking.openURL(href).catch(() => {})}
              suppressHighlighting
            >
              {url}
            </Text>
            {trailing}
          </Text>
        );
      })}
    </Text>
  );
}

/** What a reply-quote or reply-bar preview shows when there is no caption text. */
function previewText(m: Pick<Message, 'body' | 'has_image' | 'has_audio'>): string {
  if (m.body) return m.body;
  if (m.has_audio) return 'Voice note';
  if (m.has_image) return 'Photo';
  return '';
}

/**
 * A recorded clip's `uri` is a local file:// (native) or blob: (web) URI;
 * the server wants base64, the same shape as a memory photo. Native reads the
 * file directly; web re-fetches the blob URL and lets FileReader do the
 * base64 encoding (it already produces a ready-to-use `data:mime;base64,...`
 * string, so no manual prefixing is needed there).
 */
async function readAsDataUri(uri: string, mime: string): Promise<string> {
  if (Platform.OS === 'web') {
    const blob = await fetch(uri).then((r) => r.blob());
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }
  const base64 = await FileSystem.readAsStringAsync(uri, { encoding: 'base64' as FileSystem.EncodingType });
  return `data:${mime};base64,${base64}`;
}

export default function Chat() {
  const { status, user, partner } = useAuth();
  const router = useRouter();
  const toast = useToast();
  // ONE width budget for the whole thread. Every bubble caps at the same pixel
  // width and every photo fills exactly that width, so the column has a single
  // straight edge instead of sizing itself per message.
  const { width } = useWindowDimensions();
  const maxBubble = bubbleMaxWidth(Math.min(width, LIST_MAX_WIDTH) - sp.base * 2);
  const imageSize = bubbleImageSize(maxBubble);
  // `msgs` is newest-first to feed an inverted list (newest at the bottom).
  const [msgs, setMsgs] = useState<Message[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [partnerSeen, setPartnerSeen] = useState<string | null>(null);
  const [addedIds, setAddedIds] = useState<Set<string>>(new Set());
  const [viewer, setViewer] = useState<{ id: string; thumb: string | null; secret: boolean; unsent: boolean } | null>(null);
  // The message being quoted by the next send (long-press a bubble to set it).
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  // Long-press opens this: React / Reply / Delete for one message.
  const [actionsFor, setActionsFor] = useState<Message | null>(null);
  // React (from the menu, or tapping an existing pill someone else started) opens this.
  const [reactFor, setReactFor] = useState<Message | null>(null);
  // Tapping a quoted reply scrolls to the original and briefly highlights it.
  const listRef = useRef<FlatList<Message>>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);

  /* ---- Secret thread -------------------------------------------------- */
  // One screen, two threads. `secret` says which one is on show; every request
  // below picks its endpoint and its credential from it, so there is exactly
  // one composer, one list and one set of gestures to maintain rather than a
  // near-copy of this file.
  const [secret, setSecret] = useState(false);
  const [unlocked, setUnlocked] = useState(isUnlocked());
  const [askCode, setAskCode] = useState<null | 'unlock' | 'set'>(null);
  const [ttl, setTtl] = useState<{ seconds: number; label: string; options: TtlOption[] } | null>(null);
  const [showTimer, setShowTimer] = useState(false);
  const [secretUnread, setSecretUnread] = useState(0);
  // Re-render tick for the countdowns. Paced by how much time the most urgent
  // message has left, so a thread of 7-day timers is not repainting every second.
  const [, setNowTick] = useState(0);

  // The grant expiring (or any 401) re-locks the thread from underneath us.
  useEffect(() => onLockChange(setUnlocked), []);
  useEffect(() => {
    if (secret && !unlocked) setSecret(false);
  }, [secret, unlocked]);

  const secretShown = secret && unlocked;
  const shownRef = useRef(secretShown);
  shownRef.current = secretShown;

  // One draft per thread. They used to share one, so when the secret chat locked
  // itself after fifteen minutes, whatever was half-typed there was left sitting
  // in the ordinary message box.
  const [drafts, setDrafts] = useState({ normal: '', secret: '' });
  const input = secretShown ? drafts.secret : drafts.normal;
  const setInput = (t: string) => setDrafts((d) => (secretShown ? { ...d, secret: t } : { ...d, normal: t }));
  // Likewise the quote: it belongs to the thread it was picked in.
  useEffect(() => setReplyTo(null), [secretShown]);

  // The thread as shown: what is saved, with whatever is still on its way (or
  // stuck) on top. See src/lib/outbox.ts.
  const waiting = useSyncExternalStore(outbox.watch, outbox.getItems, outbox.getItems);
  const items = useMemo<Message[]>(() => {
    const saved = new Set(msgs.map((m) => m.id));
    return [
      ...waiting
        .filter((w) => w.secret === secretShown && !saved.has(w.id))
        .map((w) => ({ ...w.message, pending: w.state === 'sending', failed: w.state === 'failed' })),
      ...msgs,
    ];
  }, [waiting, msgs, secretShown]);
  useEffect(
    () =>
      outbox.onSent((sent, item) => {
        successHaptic();
        if (item.secret !== shownRef.current) return; // the other thread; it loads when opened
        setMsgs((prev) => (prev.some((m) => m.id === sent.id) ? prev : [sent, ...prev]));
      }),
    []
  );

  const call = useCallback(
    <T,>(path: string, opts?: { method?: string; body?: unknown }): Promise<T> =>
      secretShown ? secretApi<T>(`/api/secret-chat${path}`, opts) : api<T>(`/api/messages${path}`, opts),
    [secretShown]
  );

  const jumpToMessage = useCallback(
    (id: string) => {
      const idx = items.findIndex((m) => m.id === id);
      // Not loaded (paginated out of the window): no jump rather than a wrong one.
      if (idx < 0) return;
      listRef.current?.scrollToIndex({ index: idx, viewPosition: 0.35, animated: true });
      setHighlightId(id);
      setTimeout(() => setHighlightId((cur) => (cur === id ? null : cur)), 1600);
    },
    [items]
  );

  // Am I actually looking at this screen right now? Combines "this route is
  // mounted" with "the tab/app is foregrounded", so backgrounding the app
  // while on /chat correctly leaves presence (and re-entering foregrounds it
  // again) instead of pinning "in chat" for as long as the screen stays
  // mounted in the background.
  const [foregrounded, setForegrounded] = useState(true);
  useEffect(() => {
    if (Platform.OS === 'web') {
      const onVis = () => setForegrounded(document.visibilityState === 'visible');
      onVis();
      document.addEventListener('visibilitychange', onVis);
      return () => document.removeEventListener('visibilitychange', onVis);
    }
    const sub = AppState.addEventListener('change', (state) => setForegrounded(state === 'active'));
    return () => sub.remove();
  }, []);
  // Coming back to the app (or unlocking) is the moment a stuck message is most
  // likely to go through, so try before they have to ask.
  useEffect(() => {
    if (foregrounded) outbox.retryFailed((i) => !i.secret || isUnlocked());
  }, [foregrounded, secretShown]);
  const updateMyActivity = useChatPresence(foregrounded, { screen: 'chat' });
  const partnerPresence = usePartnerPresence();
  const partnerActivity =
    partnerPresence?.screen === 'chat' ? (partnerPresence.activity as 'typing' | 'recording' | null) : null;

  // Tells the partner "typing…" live, WITHOUT ever writing to the database
  // (Ably presence only; it clears itself the moment this side goes quiet or
  // leaves). Marks typing on the first keystroke of a burst, then clears
  // itself after a pause, the same debounce shape every chat app uses.
  const typingTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notifyTyping = useCallback(() => {
    updateMyActivity({ activity: 'typing' });
    if (typingTimeout.current) clearTimeout(typingTimeout.current);
    typingTimeout.current = setTimeout(() => updateMyActivity({ activity: null }), 3000);
  }, [updateMyActivity]);
  const clearTyping = useCallback(() => {
    if (typingTimeout.current) clearTimeout(typingTimeout.current);
    typingTimeout.current = null;
    updateMyActivity({ activity: null });
  }, [updateMyActivity]);
  useEffect(() => () => clearTyping(), [clearTyping]);

  const markSeen = useCallback(() => {
    call<{ started?: { id: string; expires_at: string }[] }>('/seen', { method: 'POST' })
      .then((d) => {
        // Reading is what starts your partner's messages counting down, so the
        // countdowns have to appear the moment you open the thread. Without
        // this they stayed blank until the next reload and the whole feature
        // looked like it was doing nothing.
        if (!d?.started?.length) return;
        const byId = new Map(d.started.map((s) => [s.id, s.expires_at]));
        setMsgs((prev) =>
          prev.map((m) => (byId.has(m.id) ? { ...m, expires_at: byId.get(m.id)! } : m))
        );
      })
      .catch(() => {});
  }, [call]);

  const load = useCallback(async () => {
    const data = await call<{
      messages: Message[];
      hasMore: boolean;
      partnerSeenAt: string | null;
      ttlSeconds?: number;
      ttlLabel?: string;
      ttlOptions?: TtlOption[];
    }>('');
    // The thread was switched while this was loading: these are not its messages.
    if (shownRef.current !== secretShown) return;
    // Anything the server already has was sent, even if we never heard back.
    for (const w of outbox.getItems()) if (data.messages.some((m) => m.id === w.id)) outbox.remove(w.id);
    setMsgs(data.messages.slice().reverse());
    setHasMore(data.hasMore);
    setPartnerSeen(data.partnerSeenAt);
    // The timer options come from the server so there is one source of truth
    // for what durations exist, rather than a copy kept in sync by hand.
    if (data.ttlOptions) {
      setTtl({ seconds: data.ttlSeconds ?? 0, label: data.ttlLabel ?? '', options: data.ttlOptions });
    }
    setLoaded(true);
    markSeen();
  }, [call, markSeen, secretShown]);

  // Keyed on the partner's id: every session refresh hands us a new object, and
  // that used to blank and reload the whole thread, mid-send included.
  const partnerId = partner?.id;
  useEffect(() => {
    if (status === 'signedIn' && partnerId) {
      setLoaded(false);
      setMsgs([]);
      load().catch(() => setLoaded(true));
    }
  }, [status, partnerId, load]);

  // The unread mark on the Secret toggle. Read from the ORDINARY unread
  // endpoint, which returns the secret count without needing an unlock grant:
  // the dot's whole job is to tell you there is something worth unlocking FOR,
  // so it cannot itself require having unlocked. Its own cursor server-side, so
  // reading the normal thread never clears it.
  const refreshSecretUnread = useCallback(() => {
    api<{ secretUnread?: number }>('/api/messages/unread')
      // Number(): a count can arrive as a string from the int8 wire type (see
      // unreadCount in the route), and `"3" + 1` would quietly become "31".
      .then((d) => setSecretUnread(Number(d.secretUnread ?? 0) || 0))
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (secretShown) setSecretUnread(0);
    else refreshSecretUnread();
  }, [secretShown, refreshSecretUnread]);

  // Countdown repaint, paced by the most urgent message on screen.
  useEffect(() => {
    if (!secretShown) return;
    const soonest = msgs.reduce<number | null>((min, m) => {
      const left = remainingMs(m.expires_at);
      return left === null ? min : min === null ? left : Math.min(min, left);
    }, null);
    const every = tickIntervalMs(soonest);
    if (every === null) return;
    const handle = setInterval(() => {
      setNowTick((n) => n + 1);
      // Drop anything that has run out, without waiting for a round trip. The
      // server refuses to serve it either way; this just keeps the screen
      // honest the instant the timer hits zero.
      setMsgs((prev) => prev.filter((m) => remainingMs(m.expires_at) !== 0));
    }, every);
    return () => clearInterval(handle);
  }, [secretShown, msgs]);

  // Live delivery. Ignore our own echo (we add ours optimistically) and dedupe
  // by id defensively.
  useCoupleEvent('message.created', (m: Message) => {
    if (!m?.id || m.sender_id === user?.id) return;
    if (secretShown) return; // not this thread
    setMsgs((prev) => (prev.some((x) => x.id === m.id) ? prev : [m, ...prev]));
    markSeen();
  });

  // Secret events carry NO content (see api/_routes/secret-chat.ts): a partner
  // who has not unlocked is still subscribed to this channel, so the body must
  // not ride the wire. Unlocked and looking at it? Refetch. Otherwise just move
  // the unread mark, which says nothing.
  useCoupleEvent('secret.message.created', (d: { id?: string; sender_id?: string }) => {
    if (!d?.id || d.sender_id === user?.id) return;
    if (secretShown) load().catch(() => {});
    else setSecretUnread((n) => n + 1);
  });
  useCoupleEvent('secret.message.deleted', (d: { id?: string }) => {
    if (!d?.id || !secretShown) return;
    setMsgs((prev) => prev.filter((m) => m.id !== d.id));
    setActionsFor((cur) => (cur?.id === d.id ? null : cur));
    setReplyTo((cur) => (cur?.id === d.id ? null : cur));
  });
  useCoupleEvent('secret.message.kept', (d: { id?: string }) => {
    if (!d?.id || !secretShown) return;
    load().catch(() => {});
  });
  useCoupleEvent('secret.ttl.changed', () => {
    if (secretShown) load().catch(() => {});
  });
  // Your person opened the secret thread, which is what STARTS the timers on
  // everything you sent them. The event carries the new deadlines so the
  // countdowns switch on live, without a refetch.
  useCoupleEvent(
    'secret.chat.seen',
    (d: { by?: string; at?: string; started?: { id: string; expires_at: string }[] }) => {
      if (!secretShown || !d?.by || d.by !== partner?.id) return;
      if (d.at) setPartnerSeen(d.at);
      if (d.started?.length) {
        const byId = new Map(d.started.map((s) => [s.id, s.expires_at]));
        setMsgs((prev) =>
          prev.map((m) =>
            byId.has(m.id) ? { ...m, expires_at: byId.get(m.id)!, timer_started_at: d.at ?? null } : m
          )
        );
      }
    }
  );
  // The partner opened the thread: light up our "Seen" receipt.
  useCoupleEvent('chat.seen', (d: { by?: string; at?: string }) => {
    if (!secretShown && d?.by && d.by === partner?.id && d.at) setPartnerSeen(d.at);
  });
  // A reaction was set or cleared, by either of us (own echo just re-applies
  // the same state, which is harmless). id-only over the wire, settled here.
  useCoupleEvent('message.reacted', (d: { message_id?: string; user_id?: string; emoji?: string | null }) => {
    if (!d?.message_id || !d.user_id || secretShown) return;
    setMsgs((prev) => prev.map((m) => (m.id === d.message_id ? applyReaction(m, d.user_id!, d.emoji ?? null) : m)));
  });
  useCoupleEvent('message.deleted', (d: { id?: string }) => {
    if (!d?.id || secretShown) return;
    setMsgs((prev) => prev.filter((m) => m.id !== d.id));
    setActionsFor((cur) => (cur?.id === d.id ? null : cur));
    setReplyTo((cur) => (cur?.id === d.id ? null : cur));
  });

  const loadMore = async () => {
    if (loadingMore || !hasMore || msgs.length === 0) return;
    setLoadingMore(true);
    const oldest = msgs[msgs.length - 1].created_at;
    try {
      const data = await call<{ messages: Message[]; hasMore: boolean }>(
        `?before=${encodeURIComponent(oldest)}`
      );
      setMsgs((prev) => [...prev, ...data.messages.slice().reverse()]);
      setHasMore(data.hasMore);
    } catch {
      // leave the list as-is
    } finally {
      setLoadingMore(false);
    }
  };

  const sendMessage = (opts: {
    body?: string;
    imageData?: string;
    imageThumb?: string;
    audio?: { data: string; mime: string; durationMs: number; waveform: number[] };
  }) => {
    const bodyText = (opts.body ?? '').trim();
    if (!bodyText && !opts.imageData && !opts.audio) return;
    clearTyping();
    const id = newMessageId();
    const toSecret = secretShown;
    const replyToId = replyTo?.id ?? null;
    setInput('');
    setReplyTo(null);
    const message: Message = {
      id,
      sender_id: user!.id,
      body: bodyText,
      image_thumb: opts.imageThumb ?? null,
      has_image: !!opts.imageData,
      has_audio: !!opts.audio,
      audio_mime: opts.audio?.mime ?? null,
      audio_duration_ms: opts.audio?.durationMs ?? null,
      audio_waveform: opts.audio?.waveform ?? null,
      reply_to_id: replyToId,
      created_at: new Date().toISOString(),
      // No optimistic expiry: a secret message waits, unexpiring, until your
      // person has actually read it.
      expires_at: null,
      timer_started_at: null,
    };
    const request = {
      method: 'POST',
      body: {
        id,
        body: bodyText || undefined,
        imageData: opts.imageData,
        imageThumb: opts.imageThumb,
        audio: opts.audio,
        replyToId: replyToId ?? undefined,
      },
      // Words are quick or stuck. A photo or a voice note may just be slow.
      timeoutMs: opts.imageData || opts.audio ? 60_000 : 15_000,
    };
    void outbox.send({ id, secret: toSecret, message }, async () => {
      const res = toSecret
        ? await secretApi<{ message: Message }>('/api/secret-chat', request)
        : await api<{ message: Message }>('/api/messages', request);
      return res.message;
    });
  };

  const pickImage = async () => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.9 });
      if (result.canceled || !result.assets?.[0]) return;
      const uri = result.assets[0].uri;
      const [full, small] = await Promise.all([
        ImageManipulator.manipulateAsync(uri, [{ resize: { width: 1200 } }], {
          compress: 0.7,
          format: ImageManipulator.SaveFormat.JPEG,
          base64: true,
        }),
        ImageManipulator.manipulateAsync(uri, [{ resize: { width: 640 } }], {
          compress: 0.6,
          format: ImageManipulator.SaveFormat.JPEG,
          base64: true,
        }),
      ]);
      sendMessage({
        body: input,
        imageData: `data:image/jpeg;base64,${full.base64}`,
        imageThumb: `data:image/jpeg;base64,${small.base64}`,
      });
    } catch {
      toast.show('Could not read that photo, try another one.');
    }
  };

  const voice = useVoiceRecorder();
  const [sendingVoice, setSendingVoice] = useState(false);

  const startRecording = async () => {
    clearTyping();
    const started = await voice.start();
    if (!started) {
      toast.show('Ribbon needs microphone access to record a voice note.');
      return;
    }
    updateMyActivity({ activity: 'recording' });
  };

  const cancelRecording = async () => {
    await voice.cancel();
    updateMyActivity({ activity: null });
  };

  const sendRecording = async () => {
    setSendingVoice(true);
    updateMyActivity({ activity: null });
    try {
      const clip = await voice.finish();
      if (!clip) return; // too short to bother with; recorder already stopped
      const data = await readAsDataUri(clip.uri, clip.mime);
      sendMessage({
        audio: { data, mime: clip.mime, durationMs: clip.durationMs, waveform: clip.waveform },
      });
    } catch {
      toast.show('Could not save that recording. Try again.');
    } finally {
      setSendingVoice(false);
    }
  };

  const toggleReaction = async (message: Message, emoji: string) => {
    const mine = message.reactions?.find((r) => r.user_id === user?.id)?.emoji ?? null;
    const decision = nextReactionAction(mine, emoji);
    const nextEmoji = decision.action === 'react' ? decision.emoji : null;
    setMsgs((prev) => prev.map((m) => (m.id === message.id ? applyReaction(m, user!.id, nextEmoji) : m)));
    try {
      await api(`/api/messages/${message.id}`, {
        method: 'POST',
        body: decision.action === 'react' ? { action: 'react', emoji: decision.emoji } : { action: 'unreact' },
      });
    } catch {
      // reconcile with the server rather than leave a reaction that never saved
      load().catch(() => {});
    }
  };

  const deleteMessage = async (message: Message) => {
    setActionsFor(null);
    setMsgs((prev) => prev.filter((m) => m.id !== message.id));
    try {
      await call(`/${message.id}`, { method: 'DELETE' });
    } catch {
      toast.show('Could not delete that. Try again.');
      load().catch(() => {});
    }
  };

  /**
   * Keep pauses a message's timer; un-keeping resumes it from where it was,
   * which usually means it goes immediately (the server computes that, see
   * unkeepExpiry). Either partner may do either: a secret both people are in is
   * only as private as the less comfortable of the two.
   */
  const toggleKeep = async (message: Message) => {
    setActionsFor(null);
    const keeping = !message.kept_by;
    try {
      const res = await secretApi<{ kept_by: string | null; expires_at: string | null }>(
        `/api/secret-chat/${message.id}`,
        { method: 'POST', body: { action: keeping ? 'keep' : 'unkeep' } }
      );
      successHaptic();
      setMsgs((prev) =>
        prev
          .map((m) => (m.id === message.id ? { ...m, kept_by: res.kept_by, expires_at: res.expires_at } : m))
          .filter((m) => remainingMs(m.expires_at) !== 0)
      );
      toast.show(keeping ? 'Kept. This one will stay.' : 'No longer kept.');
    } catch {
      toast.show('Could not do that. Try again.');
      load().catch(() => {});
    }
  };

  const changeTimer = async (seconds: number) => {
    setShowTimer(false);
    try {
      await secretApi('/api/secret-chat/settings', { method: 'POST', body: { ttlSeconds: seconds } });
      successHaptic();
      await load();
    } catch {
      toast.show('Could not change the timer. Try again.');
    }
  };

  const openSecret = async () => {
    tapHaptic();
    if (unlocked) {
      setSecret(true);
      return;
    }
    try {
      const s = await fetchCodeStatus();
      if (s.lockedOut) {
        toast.show(`Too many tries. Try again in ${s.waitMinutes} minutes.`);
        return;
      }
      setAskCode(s.hasCode ? 'unlock' : 'set');
    } catch {
      toast.show('Could not open that right now.');
    }
  };

  const addToTimeline = async (m: Message) => {
    if (m.pending || m.failed || addedIds.has(m.id)) return;
    setAddedIds((s) => new Set(s).add(m.id));
    try {
      await api(`/api/messages/${m.id}`, { method: 'POST', body: { action: 'to-timeline' } });
      successHaptic();
      toast.show('Saved to your timeline ♥︎');
    } catch {
      setAddedIds((s) => {
        const next = new Set(s);
        next.delete(m.id);
        return next;
      });
      toast.show('Could not save it. Try again.');
    }
  };

  if (status === 'loading') return null;
  if (status !== 'signedIn') return <Redirect href="/welcome" />;

  // The newest of my messages that the partner has seen gets a "Seen" receipt.
  const newestMine = msgs.find((m) => m.sender_id === user?.id && !m.pending);
  const seenReceiptId =
    newestMine && partnerSeen && parseTimestamp(partnerSeen) >= parseTimestamp(newestMine.created_at)
      ? newestMine.id
      : null;

  return (
    <SafeAreaView style={[styles.screen, secretShown && styles.screenSecret]} edges={['top', 'bottom']}>
      <View style={[styles.header, secretShown && styles.headerSecret]}>
        <Pressable
          onPress={() => (secretShown ? setSecret(false) : router.back())}
          hitSlop={10}
          style={styles.back}
        >
          <ChevronLeft size={24} color={secretShown ? colors.onSealed : colors.ink} strokeWidth={1.75} />
        </Pressable>
        {partner ? (
          <View style={styles.headerWho}>
            <Avatar id={partner.avatar} name={partner.display_name} size={30} />
            <Text style={[text.subtitle, secretShown && { color: colors.onSealed }]}>
              {partner.display_name}
            </Text>
          </View>
        ) : (
          <Text style={text.subtitle}>Chat</Text>
        )}
        {/* The circled corner: a labelled toggle rather than a hidden gesture.
            Someone holding the phone can see a secret thread exists but cannot
            open it, which is the trade we chose over plausible deniability. */}
        {partner ? (
          secretShown ? (
            <Pressable onPress={() => setShowTimer(true)} hitSlop={10} style={styles.secretToggleOn}>
              <Timer size={15} color={colors.onSealed} strokeWidth={1.75} />
              <Text style={styles.secretToggleOnText}>{ttl?.label ?? ''}</Text>
            </Pressable>
          ) : (
            <Pressable onPress={openSecret} hitSlop={10} style={styles.secretToggle}>
              <Lock size={14} color={colors.surfaceSealed} strokeWidth={2} />
              <Text style={styles.secretToggleText}>Secret</Text>
              {secretUnread > 0 && <View style={styles.secretDot} />}
            </Pressable>
          )
        ) : (
          <View style={styles.back} />
        )}
      </View>

      {secretShown && (
        <View style={styles.secretBanner}>
          <Text style={styles.secretBannerText}>
            {ttl && ttl.seconds > 0
              ? `Just you two. Everything here fades ${ttl.label.toLowerCase()} after it is read.`
              : 'Just you two. The timer is off, so this all stays until one of you clears it.'}
          </Text>
          <Text style={styles.secretBannerFine}>
            We cannot stop a screenshot though, so trust each other first ♥︎
          </Text>
        </View>
      )}

      {!partner ? (
        <Empty line="Pair with your person to start chatting." />
      ) : (
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <FlatList
            ref={listRef}
            data={items}
            inverted
            keyExtractor={(m) => m.id}
            contentContainerStyle={styles.list}
            onEndReached={loadMore}
            onEndReachedThreshold={0.3}
            // Inverted lists can fail a jump when the target row is not measured
            // yet; nudge toward it, then land on it once it has rendered.
            onScrollToIndexFailed={(info) => {
              listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
              setTimeout(() => {
                if (info.index < items.length) {
                  listRef.current?.scrollToIndex({ index: info.index, viewPosition: 0.35, animated: true });
                }
              }, 80);
            }}
            ListEmptyComponent={
              loaded ? (
                <View style={styles.emptyWrap}>
                  <Text style={[styles.emptyLine, secretShown && styles.emptyLineSecret]}>
                    {secretShown
                      ? 'Empty in here. Go on, say the thing you were not going to say.'
                      : 'Say the first thing. A hello, a heart, a photo, anything.'}
                  </Text>
                </View>
              ) : null
            }
            renderItem={({ item, index }) => {
              // A timer notice is not anyone's message: centred chip, no bubble,
              // no gestures. It is the record of who changed the timer and when.
              if (item.system_text) {
                return (
                  <View style={styles.systemRow}>
                    <Text style={styles.systemText}>{item.system_text}</Text>
                  </View>
                );
              }
              const mine = item.sender_id === user?.id;
              const prev = items[index + 1]; // the OLDER neighbour (inverted list)
              const grouped = prev && prev.sender_id === item.sender_id;
              // A day divider sits at the visual top of each day's block: show it
              // above the OLDEST message of a day (the one whose older neighbour
              // is a different day, or which has none).
              const showDay = !prev || !sameLocalDay(item.created_at, prev.created_at);
              return (
                <View>
                  {showDay && (
                    <View style={styles.dayDivider}>
                      <Text style={[styles.dayDividerText, secretShown && styles.dayDividerTextSecret]}>
                        {formatChatDay(item.created_at)}
                      </Text>
                    </View>
                  )}
                  <SwipeToReply onReply={() => setReplyTo(item)} disabled={item.pending || item.failed} mine={mine}>
                    <Bubble
                      message={item}
                      mine={mine}
                      grouped={!!grouped}
                      highlighted={highlightId === item.id}
                      seen={item.id === seenReceiptId}
                      added={addedIds.has(item.id)}
                      quoted={item.reply_to_id ? msgs.find((x) => x.id === item.reply_to_id) ?? null : null}
                      quotedName={(sid) => (sid === user?.id ? 'You' : partner?.display_name ?? 'Them')}
                      reactions={secretShown ? [] : groupReactions(item.reactions ?? [], user?.id)}
                      maxWidth={maxBubble}
                      imageSize={imageSize}
                      secret={secretShown}
                      countdown={secretShown ? formatRemaining(remainingMs(item.expires_at)) : null}
                      kept={secretShown && !!item.kept_by}
                      onOpenImage={() =>
                        item.image_thumb && setViewer({
                          id: item.id,
                          thumb: item.image_thumb,
                          secret: secretShown,
                          unsent: !!(item.pending || item.failed), // nothing on the server to fetch yet
                        })
                      }
                      // "Add to timeline" copies a photo into permanent,
                      // non-expiring storage, which is the one thing a
                      // disappearing message must never offer. The server
                      // refuses it too; this just never shows the button.
                      onAddToTimeline={secretShown ? undefined : () => addToTimeline(item)}
                      onOpenActions={() => !item.pending && !item.failed && setActionsFor(item)}
                      onRetry={() => void outbox.retry(item.id)}
                      onDiscard={() => outbox.remove(item.id)}
                      onToggleReaction={(emoji) => toggleReaction(item, emoji)}
                      onJumpToQuote={item.reply_to_id ? () => jumpToMessage(item.reply_to_id!) : undefined}
                    />
                  </SwipeToReply>
                </View>
              );
            }}
          />
          {replyTo && (
            <View style={[styles.replyBar, secretShown && styles.replyBarSecret]}>
              <Reply size={15} color={colors.accent} strokeWidth={1.75} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.replyBarName, secretShown && styles.replyBarNameSecret]}>
                  Replying to {replyTo.sender_id === user?.id ? 'yourself' : partner?.display_name ?? 'them'}
                </Text>
                <Text
                  style={[styles.replyBarBody, secretShown && styles.replyBarBodySecret]}
                  numberOfLines={1}
                >
                  {previewText(replyTo)}
                </Text>
              </View>
              <Pressable onPress={() => setReplyTo(null)} hitSlop={8}>
                <X size={16} color={colors.inkFaint} strokeWidth={1.75} />
              </Pressable>
            </View>
          )}
          {partnerActivity && (
            <View style={styles.activityBar}>
              <Text style={[styles.activityText, secretShown && styles.activityTextSecret]}>
                {partnerActivity === 'recording'
                  ? `${partner?.display_name ?? 'They'} is recording a voice note…`
                  : `${partner?.display_name ?? 'They'} is typing…`}
              </Text>
            </View>
          )}
          {voice.isRecording ? (
            <RecordingBar
              elapsedMs={voice.elapsedMs}
              level={voice.level}
              sending={sendingVoice}
              secret={secretShown}
              onCancel={cancelRecording}
              onSend={sendRecording}
            />
          ) : (
            <View style={[styles.composer, secretShown && styles.composerSecret]}>
              <Pressable onPress={pickImage} hitSlop={8} style={styles.imageBtn}>
                <ImagePlus size={22} color={colors.accent} strokeWidth={1.75} />
              </Pressable>
              <TextInput
                value={input}
                onChangeText={(t) => {
                  setInput(t);
                  if (t.trim()) notifyTyping();
                  else clearTyping();
                }}
                placeholder={secretShown ? 'Go on, nobody else is looking' : 'Message'}
                placeholderTextColor={secretShown ? colors.onSealedFaint : colors.inkFaint}
                style={[styles.input, secretShown && styles.inputSecret]}
                multiline
                onSubmitEditing={() => sendMessage({ body: input })}
                blurOnSubmit={false}
              />
              {input.trim() ? (
                <Pressable onPress={() => sendMessage({ body: input })} style={styles.sendBtn}>
                  <Send size={18} color={colors.onSealed} strokeWidth={2} />
                </Pressable>
              ) : (
                <Pressable onPress={startRecording} hitSlop={8} style={styles.sendBtn}>
                  <Mic size={18} color={colors.onSealed} strokeWidth={1.75} />
                </Pressable>
              )}
            </View>
          )}
        </KeyboardAvoidingView>
      )}

      <ImageViewer viewer={viewer} onClose={() => setViewer(null)} />

      <MessageActionsSheet
        visible={!!actionsFor}
        message={actionsFor}
        mine={actionsFor?.sender_id === user?.id}
        secret={secretShown}
        onToggleKeep={() => actionsFor && toggleKeep(actionsFor)}
        onClose={() => setActionsFor(null)}
        onReply={() => {
          if (actionsFor) setReplyTo(actionsFor);
          setActionsFor(null);
        }}
        onQuickReact={(emoji) => {
          if (actionsFor) toggleReaction(actionsFor, emoji);
          setActionsFor(null);
        }}
        onOpenFullPicker={() => {
          setReactFor(actionsFor);
          setActionsFor(null);
        }}
        onDelete={() => actionsFor && deleteMessage(actionsFor)}
      />
      <ReactionPicker
        visible={!!reactFor}
        onClose={() => setReactFor(null)}
        onSelect={(emoji) => {
          if (reactFor) toggleReaction(reactFor, emoji);
          setReactFor(null);
        }}
      />
      <CodeSheet
        mode={askCode}
        onClose={() => setAskCode(null)}
        onDone={() => {
          setAskCode(null);
          setSecret(true);
        }}
      />
      <TimerSheet
        visible={showTimer}
        current={ttl?.seconds ?? null}
        options={ttl?.options ?? []}
        onClose={() => setShowTimer(false)}
        onPick={changeTimer}
        onLock={() => {
          setShowTimer(false);
          setSecret(false);
          lockSecret();
        }}
      />
    </SafeAreaView>
  );
}

/**
 * The lock screen, in both its shapes: entering a code you already have, and
 * setting one for the first time.
 *
 * Setting one asks for the ACCOUNT password too, and that is not padding: a
 * code set without it would let anyone holding an unlocked phone put their own
 * lock on their partner's secret thread. The same form is the reset path in
 * Settings, so there is one way to change this and it always proves the account.
 */
function CodeSheet({
  mode,
  onClose,
  onDone,
}: {
  mode: null | 'unlock' | 'set';
  onClose: () => void;
  onDone: () => void;
}) {
  const [code, setCode] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setCode('');
    setConfirm('');
    setError(null);
  }, [mode]);

  const setting = mode === 'set';

  const submit = async () => {
    setError(null);
    if (!/^\d{4}$/.test(code)) {
      setError('Four digits, that is all.');
      return;
    }
    if (setting && code !== confirm) {
      setError('Those two do not match.');
      return;
    }
    setBusy(true);
    try {
      // No password when choosing your first code: your session is proof
      // enough, and getting in should be two taps.
      if (setting) await saveCode(code);
      else await unlockSecret(code);
      successHaptic();
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet visible={!!mode} onClose={onClose} title={setting ? 'Your little secret' : 'Welcome back'}>
      <Text style={[text.bodySerif, { color: colors.inkMuted, marginBottom: sp.lg }]}>
        {setting
          ? 'Pick four digits. This room is only yours, and whatever happens in it does not stick around. Your person picks their own, so you never have to share it.'
          : 'Four digits and you are in.'}
      </Text>
      <Text style={styles.codeLabel}>{setting ? 'Your code' : 'Code'}</Text>
      <CodeInput value={code} onChange={setCode} label="Secret chat code" autoFocus />
      {setting && (
        <>
          <Text style={styles.codeLabel}>Once more</Text>
          <CodeInput value={confirm} onChange={setConfirm} label="Secret chat code once more" />
        </>
      )}
      {error && <Text style={styles.codeError}>{error}</Text>}
      <PrimaryButton
        title={busy ? 'One moment…' : setting ? 'Let me in' : 'Open'}
        onPress={submit}
        disabled={busy}
        style={{ marginTop: sp.lg }}
      />
      {!setting && (
        <Text style={styles.codeHelp}>
          Drawn a blank? Settings, then Privacy, and you can pick a new one.
        </Text>
      )}
    </Sheet>
  );
}

/** The timer, plus the way out. Either partner may change it, and the change is announced in the thread. */
function TimerSheet({
  visible,
  current,
  options,
  onClose,
  onPick,
  onLock,
}: {
  visible: boolean;
  current: number | null;
  options: TtlOption[];
  onClose: () => void;
  onPick: (seconds: number) => void;
  onLock: () => void;
}) {
  return (
    <Sheet visible={visible} onClose={onClose} title="How long things linger">
      <Text style={[text.bodySerif, { color: colors.inkMuted, marginBottom: sp.lg }]}>
        The clock only starts once your person has actually read it, so nothing vanishes before they see it.
        Whatever you pick applies from here on, and anything already sent keeps the timer it came with.
      </Text>
      {options.map((o) => (
        <Pressable key={o.seconds} style={styles.actionRow} onPress={() => onPick(o.seconds)}>
          <Timer size={19} color={o.seconds === current ? colors.accent : colors.ink} strokeWidth={1.75} />
          <Text style={[text.body, o.seconds === current && { color: colors.accent, fontWeight: '600' }]}>
            {o.label}
          </Text>
        </Pressable>
      ))}
      <SecondaryButton title="Lock the secret chat" onPress={onLock} style={{ marginTop: sp.lg }} />
    </Sheet>
  );
}

/**
 * The composer swaps to this while recording: a pulsing dot (scaled by the
 * real mic level, not decorative) plus an elapsed timer, a trash button to
 * discard, and a wax-seal send. Tap-to-start/tap-to-stop rather than
 * WhatsApp's hold-with-slide-to-cancel: getting a drag-to-cancel gesture
 * right on both touch and mouse, on top of everything else a voice note
 * already touches, was more risk than a moderate-lift feature should take on
 * for a gesture that a plain cancel button already covers.
 */
function RecordingBar({
  elapsedMs,
  level,
  sending,
  secret,
  onCancel,
  onSend,
}: {
  elapsedMs: number;
  level: number;
  sending: boolean;
  /** On the secret thread's dark ground the timer and hint have to flip to cream. */
  secret: boolean;
  onCancel: () => void;
  onSend: () => void;
}) {
  const scale = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    Animated.spring(scale, { toValue: 1 + level * 0.6, useNativeDriver: true, speed: 20, bounciness: 4 }).start();
  }, [level, scale]);

  return (
    <View style={[styles.composer, secret && styles.composerSecret]}>
      <Pressable onPress={onCancel} hitSlop={8} disabled={sending} style={styles.imageBtn}>
        <Trash2 size={19} color={colors.danger} strokeWidth={1.75} />
      </Pressable>
      <View style={styles.recordingRow}>
        <Animated.View style={[styles.recordingDot, { transform: [{ scale }] }]} />
        <Text style={[styles.recordingTimer, secret && styles.recordingTimerSecret]}>
          {formatClipDuration(elapsedMs)}
        </Text>
        <Text style={[styles.recordingHint, secret && styles.recordingHintSecret]}>
          Recording a voice note…
        </Text>
      </View>
      <Pressable onPress={onSend} disabled={sending} hitSlop={8} style={[styles.sendBtn, sending && { opacity: 0.5 }]}>
        {sending ? <ActivityIndicator size="small" color={colors.onSealed} /> : <Send size={18} color={colors.onSealed} strokeWidth={2} />}
      </Pressable>
    </View>
  );
}

/**
 * Tapping a bubble (the small ✦ mark next to its timestamp is the hint) opens
 * this: a quick-reaction bar (the six common emoji, tap one to react
 * immediately, tap + for the full keyboard) up top, then Reply, and (own
 * messages only) Delete. Delete flips the same sheet into an inline two-step
 * confirm rather than Alert.alert, which does not work on web (see CLAUDE.md's
 * Gotchas).
 */
function MessageActionsSheet({
  visible,
  message,
  mine,
  secret,
  onClose,
  onReply,
  onQuickReact,
  onOpenFullPicker,
  onToggleKeep,
  onDelete,
}: {
  visible: boolean;
  message: Message | null;
  mine: boolean;
  /** In the secret thread: no reactions, a Keep toggle, and delete open to both. */
  secret: boolean;
  onClose: () => void;
  onReply: () => void;
  onQuickReact: (emoji: string) => void;
  onOpenFullPicker: () => void;
  onToggleKeep: () => void;
  onDelete: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (visible) setConfirming(false);
  }, [visible, message?.id]);

  const { user } = useAuth();
  const myReaction = message?.reactions?.find((r) => r.user_id === user?.id)?.emoji ?? null;

  return (
    <Sheet visible={visible} onClose={onClose} title={confirming ? 'Delete this message?' : 'Message'}>
      {confirming ? (
        <View>
          <Text style={[text.body, { color: colors.inkMuted, marginBottom: sp.lg }]}>
            This removes it for both of you. It can't be undone.
          </Text>
          <SecondaryButton title="Cancel" onPress={() => setConfirming(false)} style={{ marginBottom: sp.sm }} />
          <PrimaryButton title="Delete" onPress={onDelete} style={{ backgroundColor: colors.danger }} />
        </View>
      ) : (
        <View>
          {/* No reactions in the secret thread: a reaction emoji is stored in
              its own row, unsealed, and would outlive the message it was left
              on. Encrypting it under that message's key is the honest fix, and
              is worth doing before this comes back. */}
          {!secret && (
            <View style={styles.quickReactRow}>
              {QUICK_REACTIONS.map((e) => (
                <Pressable
                  key={e}
                  onPress={() => onQuickReact(e)}
                  hitSlop={4}
                  style={[styles.quickReactCell, e === myReaction && styles.quickReactCellActive]}
                >
                  <Text style={styles.quickReactEmoji}>{e}</Text>
                </Pressable>
              ))}
              <Pressable onPress={onOpenFullPicker} hitSlop={4} style={styles.quickReactPlus}>
                <Plus size={18} color={colors.ink} strokeWidth={1.75} />
              </Pressable>
            </View>
          )}
          <Pressable style={styles.actionRow} onPress={onReply}>
            <Reply size={19} color={colors.ink} strokeWidth={1.75} />
            <Text style={text.body}>Reply</Text>
          </Pressable>
          {secret && (
            <Pressable style={styles.actionRow} onPress={onToggleKeep}>
              {message?.kept_by ? (
                <PinOff size={19} color={colors.ink} strokeWidth={1.75} />
              ) : (
                <Pin size={19} color={colors.ink} strokeWidth={1.75} />
              )}
              <View style={{ flex: 1 }}>
                <Text style={text.body}>{message?.kept_by ? 'Stop keeping this' : 'Keep this message'}</Text>
                <Text style={styles.actionCaption}>
                  {message?.kept_by
                    ? 'It goes back on its timer, which has probably already run out.'
                    : 'It stays until one of you removes it.'}
                </Text>
              </View>
            </Pressable>
          )}
          {/* Secret messages can be removed by EITHER of you. A secret two
              people are in is only as private as the less comfortable of the
              two, so consent to keep it has to be ongoing, not just the
              sender's. Everywhere else the app's own-content rule still holds. */}
          {(mine || secret) && (
            <Pressable style={[styles.actionRow, { borderBottomWidth: 0 }]} onPress={() => setConfirming(true)}>
              <Trash2 size={19} color={colors.danger} strokeWidth={1.75} />
              <Text style={[text.body, { color: colors.danger }]}>Delete</Text>
            </Pressable>
          )}
        </View>
      )}
    </Sheet>
  );
}

/**
 * Swipe a bubble right to reply, WhatsApp-style. Built on PanResponder (the
 * same core RN gesture API AddMenu already uses for its scrim swipe-down),
 * not a new gesture-handler dependency. Only claims the responder once a drag
 * reads as clearly horizontal, so the surrounding FlatList keeps its vertical
 * scroll.
 */
function SwipeToReply({
  onReply,
  disabled,
  mine,
  children,
}: {
  onReply: () => void;
  disabled?: boolean;
  /** Which edge the bubble hugs, so the hidden-behind-it icon anchors to its LEADING (left) edge either way. */
  mine: boolean;
  children: React.ReactNode;
}) {
  const translateX = useRef(new Animated.Value(0)).current;
  const armed = useRef(false);

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_evt, g) => !disabled && g.dx > 8 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
      onPanResponderGrant: () => {
        armed.current = false;
      },
      onPanResponderMove: (_evt, g) => {
        const dx = Math.max(0, Math.min(g.dx, SWIPE_MAX));
        translateX.setValue(dx);
        if (dx >= SWIPE_TRIGGER && !armed.current) {
          armed.current = true;
          tapHaptic();
        } else if (dx < SWIPE_TRIGGER) {
          armed.current = false;
        }
      },
      onPanResponderRelease: (_evt, g) => {
        const triggered = g.dx >= SWIPE_TRIGGER;
        Animated.spring(translateX, { toValue: 0, useNativeDriver: true, stiffness: 260, damping: 22 }).start();
        if (triggered) onReply();
      },
      onPanResponderTerminate: () => {
        Animated.spring(translateX, { toValue: 0, useNativeDriver: true, stiffness: 260, damping: 22 }).start();
      },
    })
  ).current;

  const iconOpacity = translateX.interpolate({
    inputRange: [0, SWIPE_TRIGGER],
    outputRange: [0, 1],
    extrapolate: 'clamp',
  });

  return (
    // The icon anchor is a ZERO-WIDTH box placed right before the bubble in
    // flex order. justifyContent packs [anchor, bubble] together to whichever
    // edge "mine" points at, so the anchor always lands exactly at the
    // bubble's own leading edge, regardless of the bubble's rendered width
    // (no onLayout measurement needed). The icon itself is absolutely
    // positioned inside that zero-width anchor, so it takes no row space and
    // starts out hidden BEHIND the bubble (a later sibling paints on top);
    // sliding the bubble away by translateX reveals it.
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: mine ? 'flex-end' : 'flex-start' }}>
      <View style={{ width: 0 }}>
        <Animated.View style={[styles.swipeIcon, { opacity: iconOpacity }]}>
          <Reply size={16} color={colors.accent} strokeWidth={1.75} />
        </Animated.View>
      </View>
      <Animated.View style={{ transform: [{ translateX }], maxWidth: '100%' }} {...pan.panHandlers}>
        {children}
      </Animated.View>
    </View>
  );
}

function Bubble({
  message,
  mine,
  grouped,
  highlighted,
  seen,
  added,
  quoted,
  quotedName,
  reactions,
  maxWidth,
  imageSize,
  secret,
  countdown,
  kept,
  onOpenImage,
  onAddToTimeline,
  onOpenActions,
  onRetry,
  onDiscard,
  onToggleReaction,
  onJumpToQuote,
}: {
  message: Message;
  mine: boolean;
  grouped: boolean;
  /** Briefly true after someone taps a reply pointing here, to draw the eye. */
  highlighted: boolean;
  seen: boolean;
  added: boolean;
  /** The message this one replies to, if it is loaded in the thread. */
  quoted: Message | null;
  quotedName: (senderId: string) => string;
  reactions: { emoji: string; count: number; mine: boolean }[];
  /** Shared by every bubble in the thread, so the column has one straight edge. */
  maxWidth: number;
  /** The image frame, sized from maxWidth so photos end where text does. */
  imageSize: { width: number; height: number };
  /** In the secret thread: swaps the "theirs" bubble onto the darker ground. */
  secret: boolean;
  /** "23h" / "45s" / null when this one is kept or the timer was off. */
  countdown: string | null;
  kept: boolean;
  onOpenImage: () => void;
  /** Absent in the secret thread: nothing there may be copied into permanent storage. */
  onAddToTimeline?: () => void;
  /** A tap on the bubble opens the React / Reply / Delete sheet (the small ✦ mark is the hint). */
  onOpenActions: () => void;
  /** For one of yours that would not go. */
  onRetry: () => void;
  onDiscard: () => void;
  onToggleReaction: (emoji: string) => void;
  /** Tapping the quoted preview scrolls to the original message. */
  onJumpToQuote?: () => void;
}) {
  const hasImage = !!message.image_thumb;
  const hasAudio = !!message.has_audio;
  const voiceWidth = bubbleVoiceWidth(maxWidth);
  // In the secret thread BOTH bubbles sit on a dark ground, so text that is
  // normally ink-on-parchment has to flip for "theirs" as well as "mine".
  const onDark = mine || secret;
  return (
    <View
      style={[
        styles.bubbleRow,
        mine ? styles.rowMine : styles.rowTheirs,
        { marginTop: grouped ? 2 : sp.md },
        highlighted && styles.bubbleRowHighlighted,
      ]}
    >
      {/* One shared pixel cap for the whole thread (not a percentage of the
          screen, which made every bubble a different width). flexShrink +
          minWidth 0 let a bubble holding one long unbroken token shrink below
          its min-content width instead of pushing past that cap. */}
      <View style={{ maxWidth, flexShrink: 1, minWidth: 0, alignItems: mine ? 'flex-end' : 'flex-start' }}>
        <Pressable
          onPress={onOpenActions}
          style={[
            styles.bubble,
            mine ? styles.bubbleMine : styles.bubbleTheirs,
            // On the secret thread's dark ground a parchment bubble would glare,
            // so "theirs" moves to a raised tone of the same ground instead.
            secret && !mine && styles.bubbleTheirsSecret,
            secret && mine && styles.bubbleMineSecret,
            hasImage && styles.bubbleWithImage,
            noSelect,
          ]}
        >
          {message.reply_to_id ? (
            // Fixed to a bounded quote width (bubbleLayout owns it), so the
            // quoted name/body truncate inside the column instead of laying out
            // nowrap and dragging the bubble edge out to the cap for a short
            // reply. Sized to never push a text bubble past the cap. Tapping it
            // scrolls to the original (a nested Pressable, so it wins the tap
            // over the bubble's own actions-sheet press).
            <Pressable
              onPress={onJumpToQuote}
              disabled={!onJumpToQuote}
              style={[styles.quote, mine ? styles.quoteMine : styles.quoteTheirs, { width: bubbleQuoteWidth(maxWidth) }]}
            >
              <Text style={[styles.quoteName, onDark && { color: colors.onSealed }, noSelect]} numberOfLines={1}>
                {quoted ? quotedName(quoted.sender_id) : 'Earlier'}
              </Text>
              <Text style={[styles.quoteBody, onDark && { color: colors.onSealed, opacity: 0.75 }, noSelect]} numberOfLines={1}>
                {quoted ? previewText(quoted) : 'An earlier message'}
              </Text>
            </Pressable>
          ) : null}
          {hasImage && (
            <Pressable onPress={onOpenImage}>
              <Image
                source={{ uri: message.image_thumb! }}
                style={[styles.bubbleImage, imageSize]}
                contentFit="cover"
                transition={120}
              />
            </Pressable>
          )}
          {hasAudio && (
            <VoiceBubble
              messageId={message.id}
              onDark={onDark}
              secret={secret}
              pending={!!message.pending || !!message.failed}
              waveform={message.audio_waveform ?? []}
              durationMs={message.audio_duration_ms ?? 0}
              width={voiceWidth}
            />
          )}
          {message.body ? (
            <LinkedText
              body={message.body}
              style={[
                styles.bubbleText,
                // A captioned photo/voice note already sets the bubble's width, so
                // the caption gets that width to wrap inside rather than widening it.
                hasImage && { marginTop: sp.sm, width: imageSize.width },
                hasAudio && { marginTop: sp.sm, width: voiceWidth },
                onDark && { color: colors.onSealed },
                noSelect,
              ]}
              linkColor={onDark ? colors.onSealed : colors.accent}
            />
          ) : null}
          <View style={styles.bubbleFooter}>
            {/* The hint that tapping this bubble opens the actions sheet, in
                the app's own decorative mark rather than a floating UI icon. */}
            <Text style={[styles.tapHint, onDark ? { color: colors.onSealedFaint } : { color: colors.accent }]}>
              ✦
            </Text>
            <Text style={[styles.time, onDark ? { color: colors.onSealed } : { color: colors.inkFaint }, noSelect]}>
              {message.pending ? 'Sending…' : message.failed ? 'Not sent' : formatTime(message.created_at)}
            </Text>
            {/* Secret thread only: how long this one has left, or a pin when it
                has been kept out of the timer's way. */}
            {kept ? (
              <Pin size={11} color={onDark ? colors.onSealed : colors.accent} strokeWidth={2} />
            ) : countdown ? (
              <Text
                style={[
                  styles.countdown,
                  onDark ? { color: colors.onSealedMuted } : { color: colors.accent },
                  noSelect,
                ]}
              >
                {countdown}
              </Text>
            ) : null}
          </View>
        </Pressable>
        {reactions.length > 0 && (
          <View style={[styles.reactionsRow, mine && { justifyContent: 'flex-end' }]}>
            {reactions.map((r) => (
              <Pressable
                key={r.emoji}
                onPress={() => onToggleReaction(r.emoji)}
                style={[styles.reactionPill, r.mine && styles.reactionPillMine]}
              >
                <Text style={styles.reactionEmoji}>{r.emoji}</Text>
                {r.count > 1 && <Text style={styles.reactionCount}>{r.count}</Text>}
              </Pressable>
            ))}
          </View>
        )}
        {message.failed && (
          <View style={styles.failedRow}>
            <Pressable onPress={onRetry} hitSlop={8}>
              <Text style={[styles.failedText, { color: secret ? colors.onSealed : colors.danger }]}>Try again</Text>
            </Pressable>
            <Pressable onPress={onDiscard} hitSlop={8}>
              <Text style={[styles.failedText, { color: secret ? colors.onSealedMuted : colors.inkMuted }]}>Remove</Text>
            </Pressable>
          </View>
        )}
        {hasImage && !message.pending && !message.failed && onAddToTimeline && (
          <Pressable onPress={onAddToTimeline} hitSlop={6} style={styles.addRow} disabled={added}>
            <ImageDown size={13} color={added ? colors.positive : colors.inkMuted} strokeWidth={1.75} />
            <Text style={[styles.addText, added && { color: colors.positive }]}>
              {added ? 'In your timeline' : 'Add to timeline'}
            </Text>
          </Pressable>
        )}
        {seen && <Text style={[styles.seen, secret && styles.seenSecret]}>Seen</Text>}
      </View>
    </View>
  );
}

/**
 * A voice note bubble: waveform bars + a play/pause button + its duration.
 * The bars are REAL amplitude data captured while recording, not decorative.
 * The full clip is fetched lazily on first tap, exactly like a photo's full
 * resolution is fetched only when the viewer opens (never eagerly on render,
 * per the app's list-weight-only performance contract).
 */
function VoiceBubble({
  messageId,
  onDark,
  secret,
  pending,
  waveform,
  durationMs,
  width,
}: {
  messageId: string;
  /** True whenever this bubble sits on a dark ground (mine anywhere, or anything in the secret thread). */
  onDark: boolean;
  secret: boolean;
  pending: boolean;
  waveform: number[];
  durationMs: number;
  width: number;
}) {
  const [audioUri, setAudioUri] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const player = useAudioPlayer(audioUri);
  const status = useAudioPlayerStatus(player);

  useEffect(() => {
    // Once the full clip lands, start it. Only true right after we set it.
    if (audioUri) player.play();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioUri]);

  const onToggle = async () => {
    if (pending || loading) return;
    if (audioUri) {
      status.playing ? player.pause() : player.play();
      return;
    }
    setLoading(true);
    try {
      // The full clip lives behind whichever thread it belongs to; the secret
      // one needs the unlock grant, and its audio is sealed under the message's
      // own key, so it cannot be served by the ordinary endpoint at all.
      const data = secret
        ? await secretApi<{ audio_data: string | null }>(`/api/secret-chat/${messageId}`)
        : await api<{ audio_data: string | null }>(`/api/messages/${messageId}`);
      if (data.audio_data) setAudioUri(data.audio_data);
    } catch {
      // no toast here: the play button just stays tappable to retry
    } finally {
      setLoading(false);
    }
  };

  // Progress falls back to the stored duration until the player itself has
  // loaded one (native/web both report 0 before the clip is actually fetched).
  const totalSeconds = status.duration > 0 ? status.duration : durationMs / 1000;
  const playedRatio = totalSeconds > 0 ? Math.min(1, status.currentTime / totalSeconds) : 0;
  const playedBars = Math.round(playedRatio * waveform.length);
  // "Played" is always the strongest color available on that bubble;
  // "unplayed" needs real contrast against the bubble fill too, not just a
  // 1px-border-strength tint (colors.hairline, tried first, was so faint at
  // this size it read as an almost-invisible dotted line, the reported bug).
  const barColor = onDark ? colors.onSealed : colors.surfaceSealed;
  const barColorFaint = onDark ? colors.onSealedFaint : colors.inkFaint;
  const controlColor = onDark ? colors.onSealed : colors.accent;

  return (
    <View style={[styles.voiceRow, { width }]}>
      <Pressable onPress={onToggle} hitSlop={8} style={[styles.voicePlayBtn, onDark && styles.voicePlayBtnMine]}>
        {loading ? (
          <ActivityIndicator size="small" color={controlColor} />
        ) : status.playing ? (
          <Pause size={15} color={controlColor} strokeWidth={1.75} />
        ) : (
          <Play size={15} color={controlColor} strokeWidth={1.75} />
        )}
      </Pressable>
      <View style={styles.voiceBars}>
        {(waveform.length ? waveform : new Array(WAVEFORM_BARS).fill(0.15)).map((v, i) => (
          <View
            key={i}
            style={[
              styles.voiceBar,
              {
                height: Math.max(4, Math.round(v * 24)),
                backgroundColor: i < playedBars ? barColor : barColorFaint,
              },
            ]}
          />
        ))}
      </View>
      <Text style={[styles.voiceDuration, onDark && { color: colors.onSealed }]}>{formatClipDuration(durationMs)}</Text>
    </View>
  );
}

/** Full-screen image viewer: fetches the full-resolution image for real messages. */
function ImageViewer({
  viewer,
  onClose,
}: {
  viewer: { id: string; thumb: string | null; secret: boolean; unsent: boolean } | null;
  onClose: () => void;
}) {
  const [full, setFull] = useState<string | null>(null);

  useEffect(() => {
    setFull(null);
    if (!viewer || viewer.unsent) return;
    // Same split as the voice clip: a secret photo is sealed under its own
    // message key and only the gated route can open it.
    const fetchFull = viewer.secret
      ? secretApi<{ image_data: string | null }>(`/api/secret-chat/${viewer.id}`)
      : api<{ image_data: string | null }>(`/api/messages/${viewer.id}`);
    fetchFull.then((d) => setFull(d.image_data)).catch(() => {});
  }, [viewer?.id, viewer?.secret]);

  if (!viewer) return null;
  const uri = full ?? viewer.thumb;
  return (
    <Modal visible animationType="fade" transparent onRequestClose={onClose}>
      <Pressable style={styles.viewerBackdrop} onPress={onClose}>
        <Pressable onPress={onClose} hitSlop={10} style={styles.viewerClose}>
          <X size={24} color={colors.onSealed} strokeWidth={1.75} />
        </Pressable>
        {uri ? (
          <Image source={{ uri }} style={styles.viewerImage} contentFit="contain" transition={150} />
        ) : (
          <ActivityIndicator size="small" color={colors.onSealed} />
        )}
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.surface,
  },
  /* ---- Secret thread ------------------------------------------------------
     The ground is `sealedDeep`, a step DARKER than the seal colour, and that
     is not decoration: the first version painted the screen in `surfaceSealed`,
     which is exactly what a "mine" bubble is filled with, so every message you
     sent turned invisible against the background. The ground has to sit below
     both bubble fills for either of them to read as a bubble at all.

     Every colour here comes from the palette seed (theme.ts), never a literal.
     The first pass hardcoded the parchment cream as rgba(249, 239, 220, x),
     which is simply the wrong cream on dusk/petal, and is what made the text
     look mismatched and "unpredictable" depending on the theme. */
  screenSecret: { backgroundColor: colors.sealedDeep },
  headerSecret: { borderBottomColor: colors.sealedHairline },
  secretToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: sp.sm,
    paddingVertical: 5,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.surfaceRaised,
  },
  // text.micro is UPPERCASE by design (it is the app's label/chrome preset), so
  // every sentence-shaped string in here overrides it back. Instructions that
  // SHOUT read as a warning notice, which is the opposite of the tone this
  // room wants.
  secretToggleText: { ...text.micro, textTransform: 'none', letterSpacing: 0.2, color: colors.surfaceSealed, fontWeight: '600' },
  secretDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.accent,
  },
  secretToggleOn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: sp.sm,
    paddingVertical: 5,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.sealedRaisedStrong,
  },
  secretToggleOnText: {
    ...text.micro,
    textTransform: 'none',
    letterSpacing: 0.2,
    color: colors.onSealed,
    fontWeight: '600',
  },
  secretBanner: {
    paddingHorizontal: sp.base,
    paddingVertical: sp.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.sealedHairline,
  },
  secretBannerText: {
    ...text.caption,
    fontFamily: font.serif,
    color: colors.onSealed,
    textAlign: 'center',
  },
  secretBannerFine: {
    ...text.caption,
    fontSize: 11,
    lineHeight: 15,
    color: colors.onSealedFaint,
    textAlign: 'center',
    marginTop: 3,
  },
  bubbleTheirsSecret: {
    backgroundColor: colors.sealedRaised,
    borderColor: colors.sealedHairline,
  },
  countdown: { ...text.micro, textTransform: 'none', letterSpacing: 0.2, fontWeight: '600', marginLeft: 2 },
  systemRow: { alignItems: 'center', marginVertical: sp.md, paddingHorizontal: sp.base },
  systemText: {
    ...text.caption,
    fontSize: 12,
    color: colors.onSealedMuted,
    textAlign: 'center',
    backgroundColor: colors.sealedRaised,
    paddingHorizontal: sp.md,
    paddingVertical: 5,
    borderRadius: radius.pill,
    overflow: 'hidden',
  },
  actionCaption: { ...text.caption, color: colors.inkFaint, marginTop: 2 },
  // A small label above each field, so the box itself only ever holds four
  // dots. The old version put "Type it again" INSIDE a title-sized input with
  // 12px letter-spacing, which stretched a short instruction across the sheet.
  codeLabel: { ...text.caption, color: colors.inkFaint, marginBottom: sp.xs },
  codeError: { ...text.caption, color: colors.danger, marginTop: sp.md },
  codeHelp: { ...text.caption, color: colors.inkFaint, marginTop: sp.md, textAlign: 'center' },
  // Chrome that normally sits on parchment and has to flip on the dark ground.
  composerSecret: { borderTopColor: colors.sealedHairline },
  inputSecret: {
    backgroundColor: colors.sealedRaised,
    borderColor: colors.sealedRaisedStrong,
    color: colors.onSealed,
  },
  dayDividerTextSecret: {
    color: colors.onSealedMuted,
    backgroundColor: colors.sealedRaised,
    borderColor: colors.sealedHairline,
  },
  emptyLineSecret: { color: colors.onSealedMuted },
  replyBarSecret: { borderTopColor: colors.sealedHairline },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: sp.base,
    paddingBottom: sp.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
  },
  back: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerWho: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.sm,
  },
  list: {
    padding: sp.base,
    paddingBottom: sp.lg,
    flexGrow: 1,
    width: '100%',
    maxWidth: LIST_MAX_WIDTH,
    alignSelf: 'center',
  },
  emptyWrap: {
    flex: 1,
    transform: [{ scaleY: -1 }],
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: sp.huge,
  },
  emptyLine: {
    ...text.bodySerif,
    fontStyle: 'italic',
    color: colors.inkMuted,
    textAlign: 'center',
  },
  bubbleRow: {
    flexDirection: 'row',
  },
  // A soft parchment wash behind the row when a reply jumps here, so the eye
  // finds the message without a jarring flash. Fades on its own after a beat.
  bubbleRowHighlighted: {
    backgroundColor: colors.blushSoft,
    borderRadius: radius.md,
    marginHorizontal: -sp.xs,
    paddingHorizontal: sp.xs,
  },
  rowMine: {
    justifyContent: 'flex-end',
  },
  rowTheirs: {
    justifyContent: 'flex-start',
  },
  // WhatsApp-style day separator: a small centred chip between message groups.
  dayDivider: {
    alignItems: 'center',
    marginTop: sp.md,
    marginBottom: sp.sm,
  },
  dayDividerText: {
    ...text.micro,
    color: colors.inkMuted,
    textTransform: 'none',
    letterSpacing: 0.3,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.hairline,
    borderRadius: radius.pill,
    overflow: 'hidden',
    paddingHorizontal: sp.md,
    paddingVertical: 3,
  },
  bubble: {
    paddingVertical: sp.sm,
    paddingHorizontal: sp.md,
    borderRadius: radius.md,
  },
  bubbleWithImage: {
    padding: sp.xs,
  },
  bubbleMine: {
    backgroundColor: colors.surfaceSealed,
    borderBottomRightRadius: radius.hairline,
  },
  bubbleTheirs: {
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.hairline,
    borderBottomLeftRadius: radius.hairline,
  },
  bubbleImage: {
    // width/height come from bubbleImageSize(), so a photo is exactly as wide
    // as the widest line of text can be. Do not hardcode a size here.
    borderRadius: radius.sm,
    backgroundColor: colors.blushSoft,
  },
  voiceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.sm,
    paddingVertical: sp.xs,
  },
  voicePlayBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.blushSoft,
  },
  voicePlayBtnMine: {
    backgroundColor: colors.sealedRaisedStrong,
  },
  voiceBars: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 1.5,
    height: 24,
  },
  voiceBar: {
    flex: 1,
    minWidth: 3,
    borderRadius: 1.5,
  },
  voiceDuration: {
    ...text.micro,
    textTransform: 'none',
    letterSpacing: 0,
    color: colors.inkMuted,
  },
  bubbleText: {
    ...text.body,
    fontFamily: font.serif,
    fontSize: 16,
    lineHeight: 22,
    paddingHorizontal: sp.xs,
    // Ordinary words flow WHOLE onto the next line; only a token too long to
    // fit a line by itself is ever split. See BUBBLE_TEXT_WRAP for why this is
    // no longer 'anywhere', which split words mid-word.
    ...(Platform.OS === 'web' ? (BUBBLE_TEXT_WRAP as any) : null),
  },
  quote: {
    borderLeftWidth: 2,
    paddingLeft: sp.sm,
    paddingVertical: 2,
    marginBottom: sp.xs,
    marginHorizontal: sp.xs,
    opacity: 0.92,
  },
  quoteMine: { borderLeftColor: colors.onSealedFaint },
  quoteTheirs: { borderLeftColor: colors.accent },
  quoteName: {
    ...text.micro,
    textTransform: 'none',
    letterSpacing: 0.2,
    fontWeight: '600',
    color: colors.inkMuted,
  },
  quoteBody: {
    ...text.caption,
    color: colors.inkMuted,
  },
  replyBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.sm,
    paddingHorizontal: sp.base,
    paddingVertical: sp.sm,
    borderTopWidth: 1,
    borderTopColor: colors.hairline,
    backgroundColor: colors.surfaceRaised,
    width: '100%',
    maxWidth: LIST_MAX_WIDTH,
    alignSelf: 'center',
  },
  replyBarName: {
    ...text.micro,
    textTransform: 'none',
    letterSpacing: 0.2,
    fontWeight: '600',
    color: colors.ink,
  },
  replyBarNameSecret: { color: colors.onSealed },
  replyBarBodySecret: { color: colors.onSealedMuted },
  activityTextSecret: { color: colors.onSealedMuted },
  seenSecret: { color: colors.onSealedFaint },
  recordingTimerSecret: { color: colors.onSealed },
  recordingHintSecret: { color: colors.onSealedMuted },
  // "Mine" needs an edge in here: the ground is only a shade below the bubble
  // fill, so without one a long message reads as a block of colour.
  bubbleMineSecret: { borderWidth: 1, borderColor: colors.sealedHairline },
  replyBarBody: {
    ...text.caption,
    color: colors.inkMuted,
  },
  activityBar: {
    paddingHorizontal: sp.base,
    paddingTop: sp.xs,
    width: '100%',
    maxWidth: LIST_MAX_WIDTH,
    alignSelf: 'center',
  },
  activityText: {
    ...text.caption,
    fontStyle: 'italic',
    color: colors.inkMuted,
  },
  bubbleFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    alignSelf: 'flex-end',
    marginTop: 3,
    marginRight: sp.xs,
  },
  tapHint: {
    fontSize: 9,
  },
  time: {
    ...text.micro,
    textTransform: 'none',
    letterSpacing: 0,
  },
  failedRow: { flexDirection: 'row', gap: sp.base, marginTop: sp.xs, paddingHorizontal: sp.xs },
  failedText: { ...text.caption, fontWeight: '600' },
  addRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.xs,
    marginTop: sp.xs,
    paddingHorizontal: sp.xs,
  },
  reactionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: sp.xs,
    marginTop: sp.xs,
    paddingHorizontal: sp.xs,
  },
  reactionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: sp.sm,
    paddingVertical: 3,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.surfaceRaised,
  },
  reactionPillMine: {
    borderColor: colors.accent,
    backgroundColor: colors.blushSoft,
  },
  reactionEmoji: {
    fontSize: 13,
  },
  reactionCount: {
    ...text.micro,
    textTransform: 'none',
    letterSpacing: 0,
    color: colors.inkMuted,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.md,
    paddingVertical: sp.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
  },
  quickReactRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: sp.sm,
    marginBottom: sp.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
  },
  quickReactCell: {
    width: 40,
    height: 40,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickReactCellActive: {
    backgroundColor: colors.blushSoft,
  },
  quickReactEmoji: {
    fontSize: 24,
  },
  quickReactPlus: {
    width: 36,
    height: 36,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.hairline,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swipeIcon: {
    position: 'absolute',
    width: SWIPE_TRIGGER,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addText: {
    ...text.micro,
    textTransform: 'none',
    letterSpacing: 0.2,
    color: colors.inkMuted,
  },
  seen: {
    ...text.micro,
    textTransform: 'none',
    letterSpacing: 0.2,
    color: colors.inkFaint,
    marginTop: 2,
    marginRight: sp.xs,
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: sp.sm,
    paddingHorizontal: sp.base,
    paddingTop: sp.sm,
    paddingBottom: sp.sm,
    borderTopWidth: 1,
    borderTopColor: colors.hairline,
    width: '100%',
    maxWidth: LIST_MAX_WIDTH,
    alignSelf: 'center',
  },
  recordingRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.sm,
    height: 40,
  },
  recordingDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: colors.danger,
  },
  recordingTimer: {
    ...text.body,
    fontVariant: ['tabular-nums'],
    color: colors.ink,
  },
  recordingHint: {
    ...text.caption,
    color: colors.inkMuted,
  },
  imageBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.surfaceRaised,
  },
  input: {
    flex: 1,
    minHeight: 40,
    maxHeight: 120,
    paddingHorizontal: sp.md,
    paddingTop: sp.sm,
    paddingBottom: sp.sm,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.surfaceRaised,
    fontSize: 15,
    color: colors.ink,
  },
  sendBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.surfaceSealed,
    alignItems: 'center',
    justifyContent: 'center',
  },
  viewerBackdrop: {
    flex: 1,
    backgroundColor: '#1C120C',
    alignItems: 'center',
    justifyContent: 'center',
  },
  viewerClose: {
    position: 'absolute',
    top: sp.xl,
    right: sp.xl,
    zIndex: 2,
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  viewerImage: {
    width: '92%',
    height: '80%',
  },
});
