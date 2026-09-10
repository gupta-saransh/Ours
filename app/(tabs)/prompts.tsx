import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Shuffle } from 'lucide-react-native';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useToast } from '@/lib/toast';
import { tapHaptic } from '@/lib/haptics';
import { useCoupleEvent } from '@/lib/realtime';
import { Card, Empty, ErrorState, PressableCard, Screen, Skeleton } from '@/components/kit';
import { colors, sp, text } from '@/theme';
import { formatDay } from '@/lib/format';

interface Entry {
  prompt_date: string;
  prompt: string;
  answers: { user_id: string; text: string }[];
}

interface StreakState {
  current: number;
  longest: number;
}

interface TodayState {
  prompt: { prompt_date: string; text: string };
  myAnswer: string | null;
  partnerAnswered: boolean;
  bothAnswered: boolean;
  canSkip?: boolean;
  skipsLeft?: number;
  skipBlocked?: 'answered' | 'spent' | null;
  streak?: StreakState;
}

/** Today's question, then every prompt you both answered, newest first. */
export default function Prompts() {
  const { user, partner } = useAuth();
  const router = useRouter();
  const toast = useToast();
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [today, setToday] = useState<TodayState | null>(null);
  const [streak, setStreak] = useState<StreakState | null>(null);
  const [skipping, setSkipping] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    const data = await api<{ entries: Entry[] }>('/api/prompt/history');
    setEntries(data.entries);
    // This screen used to keep ONLY the streak off this call and throw the rest
    // away, so the page called "Today's prompt" never showed today's prompt.
    api<TodayState>('/api/prompt/today')
      .then((d) => {
        setToday(d);
        setStreak(d.streak ?? null);
      })
      .catch(() => {});
  }, []);

  const skipToday = useCallback(async () => {
    if (skipping) return;
    setSkipping(true);
    tapHaptic();
    try {
      const state = await api<TodayState>('/api/prompt/skip', { method: 'POST' });
      setToday(state);
    } catch (err) {
      toast.show(err instanceof Error ? err.message : 'Could not do that. Try again.');
      load().catch(() => {});
    } finally {
      setSkipping(false);
    }
  }, [skipping, toast, load]);

  useEffect(() => {
    load().catch(() => setFailed(true));
  }, [load]);

  useCoupleEvent('prompt.revealed', () => load().catch(() => {}));
  useCoupleEvent('prompt.answered', () => load().catch(() => {}));
  useCoupleEvent('prompt.skipped', (d: { by?: string }) => {
    if (d?.by !== user?.id) load().catch(() => {});
  });

  if (failed && !entries) {
    return (
      <Screen>
        <ErrorState onRetry={() => load().catch(() => setFailed(true))} />
      </Screen>
    );
  }
  if (!entries) {
    return (
      <Screen>
        <View style={styles.body}>
          <Skeleton height={140} style={{ marginBottom: sp.lg }} />
          <Skeleton height={140} />
        </View>
      </Screen>
    );
  }

  return (
    <Screen>
      <FlatList
        data={entries}
        keyExtractor={(e) => e.prompt_date}
        contentContainerStyle={styles.body}
        ListHeaderComponent={
          <View style={styles.header}>
            {/* Today, at the top, which is what the screen's own name promises.
                Answering still happens on Home (the composer lives there), so
                an unanswered card taps through rather than duplicating it. */}
            {today && (
              <View style={styles.todayWrap}>
                <Text style={styles.todayLabel}>Today</Text>
                {today.myAnswer ? (
                  <Card>
                    <Text style={styles.todayQuestion}>{today.prompt.text}</Text>
                    <Text style={text.caption}>
                      {today.bothAnswered
                        ? '✦ You both answered. It is in your history below.'
                        : '✦ You answered. Waiting for your person.'}
                    </Text>
                  </Card>
                ) : (
                  <>
                    <PressableCard sealed onPress={() => router.push('/')}>
                      <Text style={styles.todayQuestionSealed}>{today.prompt.text}</Text>
                      <Text style={styles.todayGo}>
                        {today.partnerAnswered
                          ? 'Their answer is waiting for yours. Tap to answer ›'
                          : 'Tap to answer ›'}
                      </Text>
                    </PressableCard>
                    {today.canSkip ? (
                      <Pressable onPress={skipToday} disabled={skipping} hitSlop={8} style={styles.skipRow}>
                        <Shuffle size={13} color={colors.accent} strokeWidth={1.75} />
                        <Text style={[text.caption, { color: colors.accent }]}>
                          {skipping
                            ? 'Finding another…'
                            : `Ask us something else (${today.skipsLeft} left today)`}
                        </Text>
                      </Pressable>
                    ) : today.skipBlocked === 'answered' ? (
                      <Text style={styles.skipBlockedText}>
                        {`${partner?.display_name ?? 'They'} already answered, so today's question is staying put.`}
                      </Text>
                    ) : today.skipBlocked === 'spent' ? (
                      <Text style={styles.skipBlockedText}>
                        You have used both of today's skips. A new question arrives tomorrow.
                      </Text>
                    ) : null}
                  </>
                )}
              </View>
            )}
            {streak && (
              <Text style={styles.streakLine}>
                {streak.current >= 1
                  ? `♥︎ ${streak.current === 1 ? 'Day 1 of your streak' : `${streak.current} days in a row`}${
                      streak.longest > streak.current ? ` · longest ${streak.longest}` : ''
                    }`
                  : streak.longest >= 1
                    ? `Your streak paused. Answer today to begin again. Longest so far, ${streak.longest} ${
                        streak.longest === 1 ? 'day' : 'days'
                      }.`
                    : ''}
              </Text>
            )}
            <Text style={styles.streakHow}>
              Your streak grows by one each day you both answer the prompt. Miss a day and a weekly grace keeps it alive.
            </Text>
            <Pressable onPress={() => router.push('/streak')} hitSlop={8} style={styles.streakLink}>
              <Text style={[text.caption, { color: colors.accent }]}>See your streak ✦</Text>
            </Pressable>
          </View>
        }
        ListEmptyComponent={<Empty line="No prompts answered together yet." />}
        renderItem={({ item }) => {
          const mine = item.answers.find((a) => a.user_id === user?.id);
          const theirs = item.answers.find((a) => a.user_id !== user?.id);
          return (
            <Card style={{ marginBottom: sp.lg }}>
              <Text style={text.caption}>{formatDay(item.prompt_date)}</Text>
              <Text style={[text.bodySerif, { fontStyle: 'italic', marginVertical: sp.sm }]}>{item.prompt}</Text>
              {mine && (
                <>
                  <Text style={[text.micro, { marginTop: sp.sm }]}>You</Text>
                  <Text style={text.bodySerif}>{mine.text}</Text>
                </>
              )}
              {theirs && (
                <>
                  <View style={styles.divider} />
                  <Text style={text.micro}>{partner?.display_name ?? 'Them'}</Text>
                  <Text style={text.bodySerif}>{theirs.text}</Text>
                </>
              )}
            </Card>
          );
        }}
      />
    </Screen>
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
  divider: {
    height: 1,
    backgroundColor: colors.hairline,
    marginVertical: sp.md,
  },
  todayWrap: { marginBottom: sp.xl },
  todayLabel: { ...text.micro, color: colors.inkFaint, marginBottom: sp.sm },
  todayQuestion: { ...text.bodySerif, fontStyle: 'italic', marginBottom: sp.sm },
  todayQuestionSealed: {
    ...text.bodySerif,
    fontSize: 18,
    lineHeight: 26,
    color: colors.onSealed,
    textAlign: 'center',
    marginBottom: sp.md,
  },
  todayGo: { ...text.caption, color: colors.onSealed, textAlign: 'center', opacity: 0.85 },
  skipBlockedText: { ...text.caption, color: colors.inkFaint, textAlign: 'center', marginTop: sp.md },
  skipRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: sp.xs,
    marginTop: sp.md,
  },
  header: {
    marginBottom: sp.lg,
  },
  streakLine: {
    ...text.caption,
    textAlign: 'center',
    marginBottom: sp.sm,
  },
  streakHow: {
    ...text.caption,
    color: colors.inkFaint,
    textAlign: 'center',
  },
  streakLink: { alignSelf: 'center', marginTop: sp.md },
});
