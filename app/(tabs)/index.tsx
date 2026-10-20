import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { ChevronDown, ChevronUp, Equal, Flame, Lock, Shuffle, Swords } from 'lucide-react-native';
import * as Clipboard from 'expo-clipboard';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useToast } from '@/lib/toast';
import { useCoupleEvent } from '@/lib/realtime';
import { successHaptic, tapHaptic } from '@/lib/haptics';
import { showConfetti, showHearts } from '@/components/HeartsRain';
import {
  AppPressable,
  Card,
  ErrorState,
  FadeIn,
  PressableCard,
  PrimaryButton,
  Screen,
  Section,
  SecondaryButton,
  Skeleton,
  TextField,
} from '@/components/kit';
import { Sheet } from '@/components/Sheet';
import { Avatar } from '@/components/Avatar';
import { RatioImage } from '@/components/RatioImage';
import { BellButton, ChallengesButton, NudgeButton, SettingsButton } from '@/components/HeaderActions';
import { colors, font, radius, sp, text } from '@/theme';
import { countdownTo, daysSince, formatDay, nextOccurrence, parseTimestamp } from '@/lib/format';

interface StreakState {
  current: number;
  longest: number;
  countedToday: boolean;
  atRisk: boolean;
  graceUsed?: boolean;
}

interface PromptState {
  prompt: { prompt_date: string; text: string; skips?: number; skipsLeft?: number };
  myAnswer: string | null;
  partnerAnswer: string | null;
  partnerAnswered: boolean;
  bothAnswered: boolean;
  /** False once either of you has answered: the question is theirs by then. */
  canSkip?: boolean;
  skipsLeft?: number;
  /** Why not, so the card can say so rather than showing nothing. */
  skipBlocked?: 'answered' | 'spent' | null;
  streak?: StreakState;
}

interface GameState {
  game: { game_date: string; round: number; a: string; b: string };
  /** 1 or 2: there are two questions a day (v18). */
  round: number;
  /** Set while round one is done and round two has not opened yet. */
  nextRoundAt: string | null;
  played: boolean;
  partnerPlayed: boolean;
  mine: { pick: 'a' | 'b'; guess: 'a' | 'b' } | null;
  reveal: {
    partnerPick: 'a' | 'b';
    iGuessedRight: boolean;
    theyGuessedRight: boolean;
    /** How often you two pick the same either/or, all-time. Null pre-migration. */
    agreement: { agreed: number; total: number } | null;
  } | null;
}

/**
 * The heart mark, pinned to TEXT presentation.
 *
 * A bare U+2665 inherits emoji presentation on iOS, which paints it as the
 * system's glossy red ❤️ rather than the ink-colored glyph the design system
 * asks for, and it ignores the `color` style entirely. The trailing U+FE0E
 * (variation selector-15) tells the renderer to use the text glyph, so the mark
 * takes its color from the surrounding style like every other character.
 */
const HEART = '♥︎';




interface HomeData {
  couple: { id: string; invite_code: string; created_at: string } | null;
  partner: { id: string; display_name: string } | null;
  daysBasis: string | null;
  milestones: { id: string; title: string; date: string; kind: string }[];
  resurfaced: { id: string; thumb_data: string | null; note: string; memory_date: string; tag: string } | null;
  bucket: { id: string; title: string; done: boolean }[];
  pinnedNote: { id: string; body: string; author_name: string } | null;
  prompt: PromptState;
  upcomingDate: { id: string; title: string; location: string | null; proposed_for: string } | null;
  streak: StreakState;
  /** The Book's consistency for this week. See api/_lib/book.ts. */
  book: {
    weeksWritten: number;
    runWeeks: number;
    thisWeekStart: string;
    thisWeekDays: string[];
    thisWeekWritten: string[];
    forgiving: boolean;
  } | null;
  game: GameState | null;
  countdown: { id: string; daysUntil: number; label: string } | null;
  todos: {
    weekDone: number;
    weekTotal: number;
    overdue: number;
    todayTotal: number;
    todayDone: number;
    wins: { title: string; done_by: string | null }[];
  } | null;
  nudged?: boolean;
  /** Weight Duel's pill: who is ahead this week, never a number. Null without one. */
  duel?: {
    state: 'waiting-on-partner' | 'waiting-on-you' | 'active';
    round: number | null;
    leader: 'me' | 'partner' | 'tie' | null;
  } | null;
  isSunday: boolean;
  reflection: {
    week_start: string;
    week_end: string;
    counts: Record<string, number>;
    highlight: { id: string; thumb_data: string | null; note: string } | null;
    gallery: { id: string; thumb_data: string | null; note: string }[];
    noteHighlights: string[];
    saved: boolean;
  } | null;
}

export default function Home() {
  const { user, partner: authPartner, encryption } = useAuth();
  const router = useRouter();
  const toast = useToast();
  const { width } = useWindowDimensions();
  const wide = Platform.OS === 'web' && width >= 900;
  const [data, setData] = useState<HomeData | null>(null);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [answerOpen, setAnswerOpen] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const showeredRef = React.useRef(false);
  // The prompt date we last celebrated for, so the streak hearts shower fires
  // exactly once the day both partners answer (never twice, never on reopen).
  const celebratedDateRef = React.useRef<string | null>(null);
  // Guards the countdown-banner confetti to once per app open, same rule as
  // the nudge hearts shower above (it would otherwise refire on every refresh
  // while the banner stays up for its whole multi-day window).
  const confettiShownRef = React.useRef(false);

  const load = useCallback(async (): Promise<HomeData> => {
    setFailed(false);
    const home = await api<HomeData>('/api/home');
    setData(home);
    // A nudge arrived while you were away: rain hearts, once per open.
    if (home.nudged && !showeredRef.current) {
      showeredRef.current = true;
      showHearts();
    }
    if (home.countdown && !confettiShownRef.current) {
      confettiShownRef.current = true;
      showConfetti();
    }
    return home;
  }, []);

  // A streak "extends" the moment a day becomes mutual (both answered). Reward
  // it with the hearts shower, once per prompt day, whichever partner completes
  // it: the submit response covers the second answerer, the reveal event covers
  // the first.
  const celebrateStreak = useCallback((streak: StreakState | undefined, promptDate: string | undefined) => {
    if (!streak?.countedToday || !promptDate) return;
    if (celebratedDateRef.current === promptDate) return;
    celebratedDateRef.current = promptDate;
    successHaptic();
    showHearts();
  }, []);

  useEffect(() => {
    load().catch(() => setFailed(true));
  }, [load]);

  useCoupleEvent('partner.joined', () => load().catch(() => {}));
  /**
   * Ask for a different question today. The server owns the rules (twice a day,
   * and only while neither of you has answered), so a 409 here is a real
   * answer, not a failure: show what it says rather than a generic error.
   */
  const skipPrompt = useCallback(async () => {
    if (skipping) return;
    setSkipping(true);
    tapHaptic();
    try {
      const state = await api<PromptState>('/api/prompt/skip', { method: 'POST' });
      setData((d) => (d ? { ...d, prompt: state } : d));
    } catch (err) {
      toast.show(err instanceof Error ? err.message : 'Could not do that. Try again.');
      load().catch(() => {});
    } finally {
      setSkipping(false);
    }
  }, [skipping, toast, load]);

  useCoupleEvent('prompt.answered', () => load().catch(() => {}));
  // Your person swapped the question. Pull it in rather than leave them looking
  // at one that no longer exists.
  useCoupleEvent('prompt.skipped', (d: { by?: string }) => {
    if (d?.by !== user?.id) load().catch(() => {});
  });
  useCoupleEvent('prompt.revealed', () => {
    load()
      .then((home) => celebrateStreak(home.streak, home.prompt.prompt.prompt_date))
      .catch(() => {});
  });
  useCoupleEvent('date.updated', () => load().catch(() => {}));
  useCoupleEvent('game.updated', () => load().catch(() => {}));

  const refresh = async () => {
    setRefreshing(true);
    await load().catch(() => {});
    setRefreshing(false);
  };

  if (failed && !data) {
    return (
      <Screen>
        <ErrorState onRetry={() => load().catch(() => setFailed(true))} />
      </Screen>
    );
  }

  if (!data) {
    return (
      <Screen>
        <View style={styles.body}>
          <View style={{ alignItems: 'center', paddingVertical: sp.xxxl, gap: sp.md }}>
            <Skeleton height={88} width={88} round={44} />
            <Skeleton height={32} width={220} />
            <Skeleton height={16} width={160} />
          </View>
          <Skeleton height={140} style={{ marginBottom: sp.lg }} />
          <Skeleton height={96} style={{ marginBottom: sp.lg }} />
          <Skeleton height={96} />
        </View>
      </Screen>
    );
  }

  const basis = data.daysBasis ?? data.couple?.created_at ?? new Date().toISOString();
  const days = daysSince(basis);
  const now = new Date();
  const upcoming = [...data.milestones]
    .map((m) => ({ ...m, next: nextOccurrence(m.date, m.kind, now) }))
    .filter((m) => m.next.getTime() >= new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime())
    .sort((a, b) => a.next.getTime() - b.next.getTime())
    .slice(0, 2);
  const initials = [user?.display_name?.[0], data.partner?.display_name?.[0]].filter(Boolean).join(' ♥︎ ');

  const copyCode = async () => {
    if (!data.couple) return;
    await Clipboard.setStringAsync(data.couple.invite_code);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const addMilestone = () =>
    router.navigate({ pathname: '/milestones', params: { compose: String(Date.now()) } });

  return (
    <Screen>
      <ScrollView
        contentContainerStyle={styles.body}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.accent} />}
      >
        {!wide && (
          <View style={styles.heroChrome}>
            <View style={{ flexDirection: 'row', gap: sp.sm, flexShrink: 1 }}>
              <NudgeButton />
              <ChallengesButton />
            </View>
            <View style={{ flexDirection: 'row', gap: sp.sm }}>
              <BellButton />
              <SettingsButton />
            </View>
          </View>
        )}

        <FadeIn>
          <View style={styles.hero}>
            {user?.avatar || authPartner?.avatar ? (
              <View style={styles.heroMarks}>
                <Avatar id={user?.avatar} name={user?.display_name} size={56} />
                {data.partner && (
                  <>
                    <Text style={styles.heroHeart}>♥︎</Text>
                    <Avatar id={authPartner?.avatar} name={data.partner.display_name} size={56} />
                  </>
                )}
              </View>
            ) : (
              <View style={styles.monogram}>
                <Text style={styles.monogramText}>{initials || '✦'}</Text>
              </View>
            )}
            {data.daysBasis ? (
              <>
                <Text style={[text.display, styles.heroDays]}>
                  {days.toLocaleString()} {days === 1 ? 'day' : 'days'} of you two
                </Text>
                <Text style={[text.caption, { textAlign: 'center' }]}>
                  since {formatDay(basis)}
                  {upcoming[0] ? `  ·  ${upcoming[0].title} in ${countdownTo(upcoming[0].next, now).days} days` : ''}
                </Text>
              </>
            ) : (
              <>
                <Text style={[text.display, styles.heroDays]}>Here is to you two ♥︎</Text>
                <AppPressable onPress={addMilestone} style={{ marginTop: sp.xs }}>
                  <Text style={[text.caption, { color: colors.accent, textAlign: 'center' }]}>
                    + Add the day it began, and we will start counting
                  </Text>
                </AppPressable>
              </>
            )}
            {((data.streak && data.streak.current >= 1) || data.duel) && (
              // The streak and the duel share one centred row that WRAPS rather
              // than overflowing, and each label truncates inside its own pill,
              // so a long partner name can never push text past the border.
              <View style={styles.chipRow}>
                {data.streak && data.streak.current >= 1 && (
                  <AppPressable onPress={() => router.push('/streak')} style={styles.streakChip}>
                    <Flame size={13} color={colors.accent} strokeWidth={1.75} />
                    <Text style={[text.caption, styles.chipText]} numberOfLines={1}>
                      {data.streak.current === 1 ? 'Day 1 of your streak' : `${data.streak.current} days in a row`}
                    </Text>
                  </AppPressable>
                )}
                {data.duel && <DuelPill duel={data.duel} partnerName={data.partner?.display_name ?? 'They'} />}
              </View>
            )}
          </View>
        </FadeIn>

        {data.countdown && (
          <FadeIn>
            <AppPressable onPress={() => router.push('/milestones')} style={styles.countdownCard}>
              <Text style={styles.countdownHeadline}>
                {data.countdown.daysUntil === 0
                  ? `Today is ${data.countdown.label} ♥︎`
                  : `${data.countdown.daysUntil} ${data.countdown.daysUntil === 1 ? 'day' : 'days'} to ${data.countdown.label}`}
              </Text>
            </AppPressable>
          </FadeIn>
        )}

        {!data.partner && data.couple && (
          <FadeIn>
            <Section label="Just you here so far">
              <Card>
                <Text style={[text.bodySerif, { marginBottom: sp.base }]}>
                  Ribbon is better with your person in it. Share your code and everything you have added comes with you.
                </Text>
                <AppPressable onPress={copyCode} style={styles.codeChip}>
                  <Text style={styles.codeText}>{data.couple.invite_code}</Text>
                  <Text style={text.caption}>{copied ? 'Copied ✓' : 'Tap to copy'}</Text>
                </AppPressable>
                <SecondaryButton title="I have their code" onPress={() => router.push('/pair')} />
              </Card>
            </Section>
          </FadeIn>
        )}

        {/* Today's prompt */}
        <FadeIn>
          <Section label="Today's prompt" trailing={
            <Pressable onPress={() => router.push('/prompts')} hitSlop={8}>
              <Text style={[text.caption, { color: colors.accent }]}>History</Text>
            </Pressable>
          }>
            {!data.prompt.myAnswer ? (
              <Card sealed>
                <Text style={styles.promptQuestion}>{data.prompt.prompt.text}</Text>
                {data.prompt.partnerAnswered && (
                  <Text style={[text.caption, { color: colors.onSealed, textAlign: 'center', marginBottom: sp.md }]}>
                    Their answer is waiting for yours.
                  </Text>
                )}
                <PrimaryButton inverted title="Answer" onPress={() => setAnswerOpen(true)} />
                {/* Skipping is offered only while the question is still nobody's:
                    once either of you answers, their words belong to it. When it
                    is unavailable we SAY SO rather than hiding the row, because
                    a control that silently vanishes just reads as broken. */}
                {data.prompt.canSkip ? (
                  <Pressable onPress={skipPrompt} disabled={skipping} hitSlop={8} style={styles.skipRow}>
                    <Shuffle size={13} color={colors.onSealed} strokeWidth={1.75} />
                    <Text style={styles.skipText}>
                      {skipping
                        ? 'Finding another…'
                        : `Ask us something else (${data.prompt.skipsLeft} left today)`}
                    </Text>
                  </Pressable>
                ) : data.prompt.skipBlocked === 'answered' ? (
                  <Text style={styles.skipBlockedText}>
                    {`${authPartner?.display_name ?? 'They'} already answered, so today's question is staying put.`}
                  </Text>
                ) : data.prompt.skipBlocked === 'spent' ? (
                  <Text style={styles.skipBlockedText}>
                    You have used both of today's skips. A new question arrives tomorrow.
                  </Text>
                ) : null}
                {data.streak?.atRisk && data.streak.current >= 1 && (
                  <Text style={[text.caption, { color: colors.onSealed, textAlign: 'center', marginTop: sp.md }]}>
                    Answer today to keep your {data.streak.current} day streak going.
                  </Text>
                )}
                {data.streak && data.streak.current === 0 && data.streak.longest >= 3 && (
                  <Text style={[text.caption, { color: colors.onSealed, textAlign: 'center', marginTop: sp.md }]}>
                    You paused. Answer together to start again.
                  </Text>
                )}
              </Card>
            ) : !data.prompt.bothAnswered ? (
              <Card>
                <Text style={[text.bodySerif, { fontStyle: 'italic', marginBottom: sp.sm }]}>
                  {data.prompt.prompt.text}
                </Text>
                <Text style={text.caption}>✦ You answered. Waiting for your partner.</Text>
              </Card>
            ) : (
              <Card>
                <Text style={[text.bodySerif, { fontStyle: 'italic', marginBottom: sp.base }]}>
                  {data.prompt.prompt.text}
                </Text>
                <Text style={text.micro}>You</Text>
                <Text style={[text.bodySerif, { marginBottom: sp.md }]}>{data.prompt.myAnswer}</Text>
                <View style={styles.divider} />
                <Text style={text.micro}>{data.partner?.display_name ?? 'Them'}</Text>
                <Text style={text.bodySerif}>{data.prompt.partnerAnswer}</Text>
                {data.streak && data.streak.countedToday && data.streak.current >= 1 && (
                  <Text style={[text.caption, { marginTop: sp.md }]}>
                    {data.streak.current === 1
                      ? 'Day one. Come back tomorrow to make it two. ♥︎'
                      : `That makes ${data.streak.current} days in a row. ♥︎`}
                  </Text>
                )}
              </Card>
            )}
          </Section>
        </FadeIn>

        {/* This-or-That: the daily two-tap game with a mutual reveal. */}
        {data.game && (
          <FadeIn>
            <Section label="Today's This or That">
              <GameCard
                state={data.game}
                partnerName={data.partner?.display_name ?? 'your partner'}
                hasPartner={!!data.partner}
                onPlayed={(next) => setData((d) => (d ? { ...d, game: next } : d))}
              />
            </Section>
          </FadeIn>
        )}

        {/* On this day. PROMOTED: this used to render last, below the pinned
            note, as a small thumbnail in a row. It is the single most emotional
            thing Home has, so it now sits directly under the day's asks and the
            photo is the card rather than an inset square. Tapping opens that
            exact memory, which it also did not used to do. */}
        {data.resurfaced && (
          <FadeIn>
            <Section label={data.resurfaced.tag}>
              <PressableCard
                onPress={() => router.push(`/timeline?open=${data.resurfaced!.id}&t=${Date.now()}`)}
              >
                {data.resurfaced.thumb_data && (
                  <RatioImage
                    uri={data.resurfaced.thumb_data}
                    recyclingKey={data.resurfaced.id}
                    style={styles.resurfacedPhoto}
                    event="home-resurfaced"
                  />
                )}
                {data.resurfaced.note ? (
                  <Text style={text.bodySerif} numberOfLines={3}>
                    {data.resurfaced.note}
                  </Text>
                ) : null}
                <Text style={[text.caption, { marginTop: sp.xs }]}>
                  {formatDay(data.resurfaced.memory_date)}
                </Text>
              </PressableCard>
            </Section>
          </FadeIn>
        )}

        {/* What's ahead. ONE section: the next date and the next milestones used
            to be two stacked cards answering the same question, and the
            milestones one rendered even when empty, so a brand new couple was
            shown an empty card telling them it was empty. Now it appears only
            when there is genuinely something ahead. */}
        {(data.upcomingDate || upcoming.length > 0) && (
          <FadeIn>
            <Section
              label="What's ahead"
              trailing={
                <Pressable onPress={addMilestone} hitSlop={8}>
                  <Text style={[text.caption, { color: colors.accent }]}>+ Add</Text>
                </Pressable>
              }
            >
              <Card>
                {data.upcomingDate && (
                  <AppPressable onPress={() => router.push('/dates')}>
                    <View style={styles.rowBetween}>
                      <View style={{ flex: 1 }}>
                        <Text style={text.subtitle}>{data.upcomingDate.title}</Text>
                        <Text style={text.caption}>
                          {formatDay(data.upcomingDate.proposed_for)}
                          {data.upcomingDate.location ? ` · ${data.upcomingDate.location}` : ''}
                        </Text>
                      </View>
                      <Text style={styles.upcomingDays}>
                        {daysUntilLabel(data.upcomingDate.proposed_for)}
                      </Text>
                    </View>
                  </AppPressable>
                )}
                {upcoming.map((m, i) => {
                  const c = countdownTo(m.next, now);
                  const first = i === 0 && !data.upcomingDate;
                  return (
                    <AppPressable key={m.id} onPress={() => router.push('/milestones')}>
                      <View style={[styles.rowBetween, !first && styles.rowTopBorder]}>
                        <View style={{ flex: 1 }}>
                          <Text style={text.subtitle}>{m.title}</Text>
                          <Text style={text.caption}>{formatDay(m.next.toISOString())}</Text>
                        </View>
                        <Text style={styles.upcomingDays}>{c.days === 0 ? 'today ♥︎' : `${c.days}d`}</Text>
                      </View>
                    </AppPressable>
                  );
                })}
              </Card>
            </Section>
          </FadeIn>
        )}

        {/* The Book: this week as seven slots, and how many weeks in a row
            have a page. Replaces the winding path, which measured invisibly
            and showed nothing (PRD-the-book.md §5.4). One in, one out, or Home
            gains a thirteenth card and the clutter this pass fixed comes back.
            The empty slots ARE the mechanic; there is deliberately no warning
            colour and no "don't lose it" language, because the run forgives a
            quiet week and a keepsake should never nag. */}
        {data.book && (
          <FadeIn>
            <Section
              label="Your book"
              trailing={
                <Pressable onPress={() => router.push('/book')} hitSlop={8}>
                  <Text style={[text.caption, { color: colors.accent }]}>Read it</Text>
                </Pressable>
              }
            >
              <PressableCard onPress={() => router.push('/book')}>
                <View style={styles.bookWeek}>
                  {data.book.thisWeekDays.map((date, i) => {
                    const has = data.book!.thisWeekWritten.includes(date);
                    return (
                      <View key={date} style={[styles.bookDay, has && styles.bookDayFull]}>
                        <Text style={[styles.bookDayText, has && styles.bookDayTextFull]}>
                          {'MTWTFSS'[i]}
                        </Text>
                      </View>
                    );
                  })}
                </View>
                <Text style={[text.body, { marginTop: sp.md }]}>
                  {data.book.runWeeks === 0
                    ? 'Keep one small thing and this week becomes a page.'
                    : data.book.runWeeks === 1
                      ? 'One week with a page in it.'
                      : `${data.book.runWeeks} weeks in a row with a page.`}
                </Text>
              </PressableCard>
            </Section>
          </FadeIn>
        )}

        {/* The to-do standing card that used to sit here is gone. To-dos have
            their own screen under Plans, reachable from the tab bar and the add
            menu, and a chores summary is not what Home is for. */}

        {/* Weekly reflection, Sundays only. Kept despite the cull: it appears
            one day in seven, it is a payoff rather than an ask, and it is the
            only place a recap can actually be saved. */}
        {data.isSunday && data.reflection && (
          <FadeIn>
            <Section label="This week">
              <ReflectionCard
                reflection={data.reflection}
                onSaved={() => setData((d) => (d && d.reflection ? { ...d, reflection: { ...d.reflection, saved: true } } : d))}
                onOpenHistory={() => router.push('/reflections')}
              />
            </Section>
          </FadeIn>
        )}

        {/* The "Your weekly recaps" row that used to sit here is gone. It only
            ever existed because saved recaps had no other way back in once the
            Sunday card scrolled past; the Explore tab now lists them properly,
            so keeping a permanent Home row for them is the clutter it was
            invented to avoid. The Sunday reflection card itself is untouched. */}


        {/* The pinned note card that used to sit here is gone. Pinned notes
            float at the top of the Timeline in their own "Kept close" block,
            which is one tap away and is where pinning already means something. */}

        {encryption && (
          <View style={styles.lockLine}>
            <Lock size={12} color={colors.inkFaint} strokeWidth={1.75} />
            <Text style={[text.caption, { color: colors.inkFaint }]}>
              Encrypted at rest, kept just for the two of you.
            </Text>
          </View>
        )}
      </ScrollView>

      <AnswerSheet
        open={answerOpen}
        question={data.prompt.prompt.text}
        onClose={() => setAnswerOpen(false)}
        onSubmitted={(state) => {
          setAnswerOpen(false);
          setData((d) => (d ? { ...d, prompt: state, streak: state.streak ?? d.streak } : d));
          if (state.streak?.graceUsed) toast.show('Grace day used. Streak continues.');
          // Second answerer completes the day: reward the extended streak now.
          celebrateStreak(state.streak, state.prompt.prompt_date);
        }}
      />

    </Screen>
  );
}

/** "in 5 hours" / "in a few minutes", for when the day's second question opens. */
function opensIn(iso: string): string {
  const mins = Math.round((parseTimestamp(iso).getTime() - Date.now()) / 60000);
  if (!Number.isFinite(mins) || mins <= 1) return 'any moment now';
  if (mins < 60) return `in ${mins} minutes`;
  const hours = Math.round(mins / 60);
  return hours === 1 ? 'in an hour' : `in ${hours} hours`;
}

/**
 * A little "in sync" meter for the reveal card: a pill bar filled to how
 * often you two land on the same pick, with a heart riding the fill's edge,
 * plus "You've agreed on 12 of 18 either/ors" underneath. The BAR is what
 * replaced a plain caption line the user found "too plain"; the real-count
 * sentence stays, since the design system's "no numbers as scores, but real
 * counts are fine" rule (the path ceremony's madeOfSummary follows it too) is
 * about not inventing a score, not about avoiding numbers altogether. Skipped
 * under 2 rounds of history: "1 of 1" reads as an odd, oddly definitive thing
 * to lead with on day one. Fills in once on mount (GameCard's reveal branch
 * only renders this when `state.reveal` is true, so a fresh reveal is always
 * a fresh mount, which is what makes a from-zero fill read as intentional
 * rather than a flicker on every re-render).
 */
function AgreementMeter({ agreement }: { agreement: { agreed: number; total: number } | null }) {
  const rate = agreement && agreement.total > 0 ? agreement.agreed / agreement.total : 0;
  const fill = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!agreement || agreement.total < 2) return;
    fill.setValue(0);
    Animated.timing(fill, {
      toValue: rate,
      duration: 550,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false, // animating `width`/`left`, which the native driver cannot do
    }).start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agreement?.agreed, agreement?.total]);

  if (!agreement || agreement.total < 2) return null;
  const noun = agreement.total === 1 ? 'choice!' : 'choices!';
  const width = fill.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] });

  return (
    <View style={styles.agreementWrap}>
      <View style={styles.agreementTrack}>
        <Animated.View style={[styles.agreementFill, { width }]} />
        <Animated.View style={[styles.agreementMarker, { left: width }]}>
          <Text style={styles.agreementMarkerGlyph}>{HEART}</Text>
        </Animated.View>
      </View>
      <Text style={styles.agreementCaption}>
        You've agreed on {agreement.agreed} of {agreement.total} {noun} ✦
      </Text>
    </View>
  );
}

/**
 * The daily This-or-That, styled as the prompt card's sibling: the unplayed
 * game is a SEALED (oxblood) card with two parchment options and a gold "or",
 * the reveal is a light card with both partners' marks facing each other over
 * their picks. Two taps: pick your side, then guess theirs. Nothing shows until
 * both of you have played.
 */
function GameCard({
  state,
  partnerName,
  hasPartner,
  onPlayed,
}: {
  state: GameState;
  partnerName: string;
  hasPartner: boolean;
  onPlayed: (next: GameState) => void;
}) {
  const { user, partner } = useAuth();
  const [pick, setPick] = useState<'a' | 'b' | null>(null);
  const [busy, setBusy] = useState(false);
  const { game } = state;
  const optionText = (letter: 'a' | 'b') => (letter === 'a' ? game.a : game.b);

  const play = async (guess: 'a' | 'b') => {
    if (!pick || busy) return;
    setBusy(true);
    try {
      const next = await api<GameState>('/api/game/today', { method: 'POST', body: { pick, guess } });
      successHaptic();
      onPlayed(next);
    } catch {
      // A 409 (already played elsewhere) or a network slip: leave the card be,
      // the next home load settles it.
    } finally {
      setBusy(false);
    }
  };

  // The duel row: two parchment options with a small gold "or" between them.
  // The flex lives on a wrapping View, NOT on AppPressable: AppPressable puts
  // its `style` on an inner Animated.View, so flex there never reaches the
  // Pressable and each option would size to its own text, leaving the row
  // lopsided (a real reported bug, do not "simplify" this back).
  const option = (letter: 'a' | 'b', onChoose: (l: 'a' | 'b') => void) => (
    <View style={styles.gameOptionCell}>
      <AppPressable
        onPress={() => {
          tapHaptic();
          onChoose(letter);
        }}
        style={styles.gameOption}
      >
        <Text style={styles.gameOptionText}>{letter === 'a' ? game.a : game.b}</Text>
      </AppPressable>
    </View>
  );

  const duelRow = (onChoose: (l: 'a' | 'b') => void) => (
    <View style={styles.gameRow}>
      {option('a', onChoose)}
      <Text style={styles.gameOr}>or</Text>
      {option('b', onChoose)}
    </View>
  );

  if (!hasPartner) {
    return (
      <Card>
        <Text style={text.caption}>
          {game.a} or {game.b}? A tiny daily game for the two of you. Pair with your person to play.
        </Text>
      </Card>
    );
  }

  // Reveal: both played. Marks face each other over the picks.
  if (state.reveal && state.mine) {
    const { reveal, mine } = state;
    return (
      <Card>
        <View style={styles.gameRevealRow}>
          <View style={styles.gameRevealSide}>
            <Avatar id={user?.avatar} name={user?.display_name} size={44} />
            <Text style={[text.subtitle, styles.gameRevealPick]}>{optionText(mine.pick)}</Text>
            <Text style={[text.micro, styles.gameRevealWho]}>You</Text>
          </View>
          <Text style={styles.gameRevealHeart}>{HEART}</Text>
          <View style={styles.gameRevealSide}>
            <Avatar id={partner?.avatar} name={partnerName} size={44} />
            <Text style={[text.subtitle, styles.gameRevealPick]}>{optionText(reveal.partnerPick)}</Text>
            <Text style={[text.micro, styles.gameRevealWho]} numberOfLines={1}>
              {partnerName}
            </Text>
          </View>
        </View>
        <View style={styles.divider} />
        <Text style={[text.bodySerif, { fontStyle: 'italic', textAlign: 'center' }]}>
          {reveal.iGuessedRight && reveal.theyGuessedRight
            ? `Two minds, one thought! You two are completely in sync. ${HEART}`
            : reveal.iGuessedRight
              ? `You've got them all figured out! Now we wait for them to catch up to you. ${HEART}`
              : reveal.theyGuessedRight
                ? `They had you pegged from the start! Caught you off guard, didn't they? ${HEART}`
                : 'Plot twist! You managed to completely catch each other by surprise.'}
        </Text>
        <AgreementMeter agreement={reveal.agreement} />
        <Text style={[text.micro, { marginTop: sp.sm, textAlign: 'center' }]}>
          {state.nextRoundAt ? `✦ One more opens ${opensIn(state.nextRoundAt)} ✦` : '✦ A new one tomorrow ✦'}
        </Text>
      </Card>
    );
  }

  // Played, waiting on the partner. Quiet parchment, like the prompt's waiting state.
  if (state.played && state.mine) {
    return (
      <Card>
        <Text style={[text.bodySerif, { fontStyle: 'italic', marginBottom: sp.sm }]}>
          {game.a} or {game.b}?
        </Text>
        <Text style={text.caption}>
          ✦ You said {optionText(state.mine.pick)}, and guessed {optionText(state.mine.guess)} for {partnerName}. The
          reveal comes when they play.
        </Text>
        {state.round === 2 && (
          <Text style={[text.micro, { marginTop: sp.sm }]}>The second one today ✦</Text>
        )}
      </Card>
    );
  }

  // Not played yet: the sealed duel. Step 1 pick yours, step 2 guess theirs.
  return (
    <Card sealed>
      <Text style={styles.gameQuestion}>{pick === null ? 'Which one is you?' : `And which one is ${partnerName}?`}</Text>
      {duelRow((l) => (pick === null ? setPick(l) : play(l)))}
      {pick !== null ? (
        <Pressable onPress={() => setPick(null)} hitSlop={8} style={{ alignSelf: 'center', marginTop: sp.md }}>
          <Text style={[text.caption, { color: colors.onSealed, opacity: 0.8 }]}>
            You are {optionText(pick)}. Change it
          </Text>
        </Pressable>
      ) : (
        <Text style={[text.micro, styles.gameHint]}>
          {state.partnerPlayed
            ? `${partnerName} already played ✦ two taps to the reveal`
            : state.round === 2
              ? 'Your second one today ✦ pick yours, then guess theirs'
              : 'Pick yours, then guess theirs'}
        </Text>
      )}
    </Card>
  );
}


function daysUntilLabel(date: string): string {
  const d = daysSince(date) === 0 ? 0 : -daysSince(date);
  const target = new Date(date);
  const today = new Date();
  const diff = Math.round(
    (new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime() -
      new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) /
      86_400_000
  );
  void d;
  return diff <= 0 ? 'today ♥︎' : `${diff}d`;
}

function AnswerSheet({
  open,
  question,
  onClose,
  onSubmitted,
}: {
  open: boolean;
  question: string;
  onClose: () => void;
  onSubmitted: (state: PromptState) => void;
}) {
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!answer.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const state = await api<PromptState>('/api/prompt/today', { method: 'POST', body: { text: answer.trim() } });
      successHaptic();
      setAnswer('');
      onSubmitted(state);
    } catch (err: any) {
      setError(err?.message ?? 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet visible={open} onClose={onClose} title="Today's prompt">
      <Text style={[text.bodySerif, { fontStyle: 'italic', marginBottom: sp.lg }]}>{question}</Text>
      <TextField
        value={answer}
        onChangeText={setAnswer}
        placeholder="Only they will read this"
        multiline
        style={{ height: 96 }}
      />
      {error ? <Text style={[text.caption, { color: colors.danger, marginBottom: sp.md }]}>{error}</Text> : null}
      <Text style={[text.caption, { marginBottom: sp.lg }]}>
        Your answer stays hidden until you have both written one.
      </Text>
      <PrimaryButton title="Answer" onPress={submit} loading={busy} disabled={!answer.trim()} />
    </Sheet>
  );
}

function ReflectionCard({
  reflection,
  onSaved,
  onOpenHistory,
}: {
  reflection: NonNullable<HomeData['reflection']>;
  onSaved: () => void;
  onOpenHistory: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const labels: Record<string, string> = {
    memories: 'memories',
    notes: 'notes',
    prompts_together: 'prompts together',
    hearts: 'hearts',
    bucket_added: 'list items',
    nudges: 'nudges',
  };

  const save = async () => {
    setSaving(true);
    try {
      await api('/api/reflection', { method: 'POST' });
      successHaptic();
      onSaved();
    } catch {
      // soft failure; the card stays savable
    } finally {
      setSaving(false);
    }
  };

  const photos = reflection.gallery?.filter((g) => g.thumb_data) ?? [];
  const noteExcerpt = reflection.noteHighlights?.[0];

  return (
    <Card>
      <View style={styles.reflectionRule} />
      <Text style={[text.title, { marginBottom: sp.base }]}>
        {formatDay(reflection.week_start)} to {formatDay(reflection.week_end)}
      </Text>

      {photos.length > 0 && (
        <View style={styles.reflectionStrip}>
          {photos.map((g) => (
            <RatioImage
              key={g.id}
              uri={g.thumb_data}
              ratio={1}
              recyclingKey={g.id}
              style={styles.reflectionStripPhoto}
              event="home-recap-strip"
            />
          ))}
        </View>
      )}

      {noteExcerpt ? (
        <Text style={styles.reflectionQuote} numberOfLines={3}>
          &ldquo;{noteExcerpt}&rdquo;
        </Text>
      ) : null}

      <View style={styles.reflectionGrid}>
        {Object.entries(labels).map(([key, label]) => (
          <View key={key} style={styles.reflectionStat}>
            <Text style={[text.title, { color: colors.surfaceSealed }]}>
              {(reflection.counts[key] ?? 0).toLocaleString()}
            </Text>
            <Text style={text.caption}>{label}</Text>
          </View>
        ))}
      </View>

      <View style={[styles.rowBetween, { marginTop: sp.lg }]}>
        <Pressable onPress={onOpenHistory} hitSlop={8}>
          <Text style={[text.caption, { color: colors.accent }]}>Saved weeks</Text>
        </Pressable>
        <SecondaryButton
          title={reflection.saved ? 'Saved ✓' : 'Keep this week'}
          onPress={save}
          loading={saving}
          disabled={reflection.saved}
        />
      </View>
    </Card>
  );
}

/**
 * Weight Duel, at a glance: a small arrow and who is ahead THIS week. Never a
 * score; points live inside the duel. Wording stays warm for whoever is behind.
 */
function DuelPill({ duel, partnerName }: { duel: NonNullable<HomeData['duel']>; partnerName: string }) {
  const router = useRouter();
  let Icon = Swords;
  let tone = colors.accent;
  let label: string;
  if (duel.state === 'waiting-on-you') label = `${partnerName} challenged you`;
  else if (duel.state === 'waiting-on-partner') label = `Duel sent to ${partnerName}`;
  else if (duel.leader === 'me') {
    Icon = ChevronUp;
    tone = colors.positive;
    label = duel.round ? `You lead week ${duel.round}` : 'You lead';
  } else if (duel.leader === 'partner') {
    Icon = ChevronDown;
    tone = colors.surfaceSealed;
    label = duel.round ? `${partnerName} leads week ${duel.round}` : `${partnerName} leads`;
  } else {
    Icon = Equal;
    tone = colors.inkMuted;
    label = duel.round ? `Week ${duel.round} is level` : 'All square';
  }
  return (
    <AppPressable onPress={() => router.push('/duel')} style={styles.streakChip} accessibilityLabel={`Weight Duel: ${label}`}>
      <Icon size={13} color={tone} strokeWidth={2} />
      <Text style={[text.caption, styles.chipText]} numberOfLines={1}>
        {label}
      </Text>
    </AppPressable>
  );
}

const styles = StyleSheet.create({
  body: {
    padding: sp.xl,
    paddingBottom: sp.huge,
    width: '100%',
    maxWidth: 680,
    alignSelf: 'center',
  },
  heroChrome: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    rowGap: sp.sm,
  },
  hero: {
    alignItems: 'center',
    paddingVertical: sp.xxl,
  },
  monogram: {
    width: 88,
    height: 88,
    borderRadius: 44,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.hairline,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: sp.lg,
  },
  monogramText: {
    ...text.subtitle,
    color: colors.surfaceSealed,
  },
  heroMarks: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.md,
    marginBottom: sp.lg,
  },
  heroHeart: {
    fontSize: 16,
    color: colors.surfaceSealed,
  },
  // The winding road: passed places gold, a heart where you two stand.
  // The Book's week on Home: seven slots, the empty ones visible. Filled is
  // the sealed oxblood, never a tick or a flame; this is a book, and a quiet
  // day is a blank page rather than a miss.
  bookWeek: { flexDirection: 'row', gap: sp.xs },
  bookDay: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: sp.sm,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  bookDayFull: { backgroundColor: colors.surfaceSealed, borderColor: colors.surfaceSealed },
  bookDayText: { ...text.micro, color: colors.inkFaint },
  bookDayTextFull: { color: colors.onSealed },
  storyBreakdown: {
    marginTop: sp.base,
    paddingTop: sp.md,
    borderTopWidth: 1,
    borderTopColor: colors.hairline,
  },
  storySourceRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: sp.xs,
    gap: sp.md,
  },
  gameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.sm,
  },
  // The flex-carrying wrapper: see the comment on `option` in GameCard.
  gameOptionCell: { flex: 1 },
  // Parchment options on the sealed (oxblood) card, echoing the wax-seal duel.
  gameOption: {
    width: '100%',
    minHeight: 72,
    paddingVertical: sp.md,
    paddingHorizontal: sp.md,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gameOptionText: {
    ...text.body,
    fontFamily: font.serif,
    fontSize: 18,
    lineHeight: 24,
    color: colors.ink,
    textAlign: 'center',
  },
  gameOr: {
    ...text.bodySerif,
    fontStyle: 'italic',
    color: colors.accent,
    paddingHorizontal: sp.xs,
  },
  gameQuestion: {
    ...text.bodySerif,
    fontSize: 22,
    lineHeight: 30,
    fontStyle: 'italic',
    color: colors.onSealed,
    textAlign: 'center',
    marginVertical: sp.lg,
  },
  gameHint: {
    textTransform: 'none',
    letterSpacing: 0.2,
    color: colors.onSealed,
    opacity: 0.7,
    textAlign: 'center',
    marginTop: sp.md,
  },
  gameRevealRow: {
    flexDirection: 'row',
    // NOT 'center': the two picks can wrap to different numbers of lines, and
    // centring the row would slide the whole thing (heart included) around
    // depending on which side happened to be taller. Top-aligned keeps the two
    // avatars on one line, always.
    alignItems: 'flex-start',
    gap: sp.md,
    marginBottom: sp.md,
  },
  gameRevealSide: {
    flex: 1,
    minWidth: 0, // let a long pick wrap instead of widening its column
    alignItems: 'center',
  },
  // alignItems centres the text BLOCK, but a block that wraps to two lines is
  // still left-aligned inside itself, which is what made "Rewatch a / favorite"
  // hang off to one side under a centred avatar. The text has to say centre too.
  gameRevealPick: {
    marginTop: sp.sm,
    textAlign: 'center',
  },
  gameRevealWho: {
    textAlign: 'center',
  },
  gameRevealHeart: {
    fontSize: 22,
    lineHeight: 22,
    color: colors.surfaceSealed,
    // Sit level with the AVATARS, not with the middle of the whole column: the
    // heart is between the two people, and pinning it to the avatar row is the
    // only way it stays put no matter how either pick wraps. (44 - 22) / 2.
    marginTop: 11,
  },
  agreementWrap: {
    marginTop: sp.md,
    alignItems: 'center',
  },
  agreementTrack: {
    width: 160,
    height: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.blushSoft,
    borderWidth: 1,
    borderColor: colors.hairline,
    overflow: 'visible', // the heart marker rides slightly above/outside the track
  },
  agreementFill: {
    height: '100%',
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceSealed,
  },
  agreementMarker: {
    position: 'absolute',
    top: -7,
    marginLeft: -9, // centers the glyph on the fill's edge (roughly half its width)
    alignItems: 'center',
    justifyContent: 'center',
  },
  agreementMarkerGlyph: {
    fontSize: 18,
    lineHeight: 18,
    color: colors.surfaceSealed,
  },
  agreementCaption: {
    ...text.caption,
    color: colors.inkMuted,
    marginTop: sp.sm,
    textAlign: 'center',
  },
  chapterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.md,
    paddingVertical: sp.sm,
  },
  chapterNum: {
    ...text.caption,
    width: 20,
    textAlign: 'center',
  },
  chapterSeal: {
    fontSize: 22,
    color: colors.accent,
    textAlign: 'center',
    letterSpacing: 12,
    marginBottom: sp.lg,
  },
  chapterTitle: {
    ...text.display,
    color: colors.onSealed,
    textAlign: 'center',
    marginTop: sp.xs,
  },
  heroDays: {
    textAlign: 'center',
    marginBottom: sp.sm,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: sp.sm,
    marginTop: sp.md,
    alignSelf: 'stretch',
  },
  streakChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.xs,
    paddingHorizontal: sp.md,
    paddingVertical: 5,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.surfaceRaised,
    // Never wider than the row: the label inside truncates instead.
    maxWidth: '100%',
  },
  // flexShrink lets the label give way before the pill's border does.
  chipText: { color: colors.inkMuted, flexShrink: 1 },
  skipRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: sp.xs,
    marginTop: sp.md,
    opacity: 0.85,
  },
  skipText: { ...text.caption, color: colors.onSealed },
  skipBlockedText: {
    ...text.caption,
    color: colors.onSealed,
    opacity: 0.6,
    textAlign: 'center',
    marginTop: sp.md,
  },
  promptQuestion: {
    ...text.bodySerif,
    fontSize: 22,
    lineHeight: 30,
    fontStyle: 'italic',
    color: colors.onSealed,
    textAlign: 'center',
    marginVertical: sp.lg,
  },
  divider: {
    height: 1,
    backgroundColor: colors.hairline,
    marginBottom: sp.md,
  },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: sp.md,
    paddingVertical: sp.sm,
  },
  rowTopBorder: {
    borderTopWidth: 1,
    borderTopColor: colors.hairline,
  },
  upcomingDays: {
    ...text.subtitle,
    color: colors.surfaceSealed,
  },
  codeChip: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.hairline,
    borderRadius: radius.sm,
    alignItems: 'center',
    paddingVertical: sp.md,
    marginBottom: sp.md,
  },
  countdownCard: {
    backgroundColor: colors.blushSoft,
    borderWidth: 1,
    borderColor: colors.accent,
    borderRadius: radius.md,
    alignItems: 'center',
    paddingVertical: sp.lg,
    paddingHorizontal: sp.lg,
    marginBottom: sp.xxl,
    width: '100%',
    maxWidth: 620,
    alignSelf: 'center',
  },
  countdownHeadline: {
    ...text.subtitle,
    textAlign: 'center',
  },
  codeText: {
    ...text.title,
    letterSpacing: 8,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }),
  },
  bucketRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.md,
    paddingVertical: sp.sm,
  },
  checkbox: {
    width: 20,
    height: 20,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderColor: colors.accent,
    backgroundColor: colors.surface,
  },
  bucketComposer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.sm,
    marginTop: sp.md,
  },
  bucketInput: {
    flex: 1,
    height: 44,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
    fontSize: 15,
    color: colors.ink,
  },
  bucketAdd: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.surfaceSealed,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // The photo IS the card here, not an 84px square beside some text, but it
  // sits inside the card's padding with a uniform radius. See RatioImage and
  // the Timeline's `photo` style: the edge-to-edge version of this (negative
  // margins, top-only corners) does not render on Android.
  resurfacedPhoto: {
    width: '100%',
    marginBottom: sp.md,
    borderRadius: radius.sm,
    overflow: 'hidden',
    backgroundColor: colors.blushSoft,
  },
  reflectionRule: {
    height: 1,
    backgroundColor: colors.accent,
    marginBottom: sp.base,
  },
  reflectionGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: sp.md,
  },
  reflectionStat: {
    width: '33.3%',
    marginBottom: sp.md,
  },
  reflectionStrip: {
    flexDirection: 'row',
    gap: sp.sm,
    marginBottom: sp.md,
  },
  reflectionStripPhoto: {
    flex: 1,
    aspectRatio: 1,
    borderRadius: radius.sm,
    backgroundColor: colors.blushSoft,
  },
  reflectionQuote: {
    ...text.bodySerif,
    fontStyle: 'italic',
    color: colors.inkMuted,
    marginBottom: sp.sm,
  },
  lockLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: sp.sm,
    marginTop: sp.xl,
  },
});
