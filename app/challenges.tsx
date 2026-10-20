import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { ChevronRight, Scale } from 'lucide-react-native';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useCoupleEvent } from '@/lib/realtime';
import type { DuelState } from '@/lib/duel';
import { PressableCard, Screen, Skeleton, SubScreenHeader } from '@/components/kit';
import { colors, radius, sp, text } from '@/theme';

/**
 * Explore > Challenges: every challenge the two of you can take on. Weight
 * Duel is the first; each one opens into its own space with its own tabs.
 */
export default function Challenges() {
  const { status, user, partner } = useAuth();
  const router = useRouter();
  const [duel, setDuel] = useState<DuelState | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    api<DuelState>('/api/duel')
      .then((d) => {
        setDuel(d);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => {
    if (status === 'signedIn') load();
  }, [status, load]);
  useCoupleEvent('duel.updated', load);

  if (status === 'loading') return null;
  if (status !== 'signedIn') return <Redirect href="/welcome" />;

  const partnerName = partner?.display_name ?? 'your partner';
  const duelLine = (() => {
    if (failed) return 'Tap to open';
    if (!duel) return null;
    const ch = duel.challenge;
    if (!ch) return partner ? `Challenge ${partnerName}` : 'Needs your partner first';
    if (ch.status === 'pending') return ch.createdBy === user?.id ? `Waiting on ${partnerName}` : `${partnerName} challenged you ✦`;
    const round = duel.rounds.find((r) => r.index === duel.current);
    if (!round) return 'Under way';
    const lead = round.leader === 'tie' || !round.leader ? 'level' : round.leader === user?.id ? 'you lead' : `${partnerName} leads`;
    return `Week ${round.index}, ${lead}`;
  })();

  return (
    <Screen>
      <SubScreenHeader title="Challenges" onBack={() => (router.canGoBack() ? router.back() : router.replace('/explore'))} />
      <ScrollView contentContainerStyle={styles.body}>
        <Text style={styles.intro}>Something to take on together, and to win against each other.</Text>

        <PressableCard onPress={() => router.push('/duel')} style={styles.card}>
          <View style={styles.disc}>
            <Scale size={22} color={colors.onSealed} strokeWidth={1.75} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={text.subtitle}>Weight Duel</Text>
            <Text style={text.caption}>
              Weigh in each day with a photo of the scale, tick your habits, and win the most weeks.
            </Text>
            {duelLine ? (
              <Text style={styles.status} numberOfLines={1}>
                {duelLine}
              </Text>
            ) : (
              <Skeleton height={14} width={120} style={{ marginTop: sp.sm }} />
            )}
          </View>
          <ChevronRight size={18} color={colors.inkFaint} strokeWidth={1.75} />
        </PressableCard>

        <Text style={styles.more}>More challenges are on the way.</Text>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { padding: sp.base, paddingBottom: sp.xxxl, width: '100%', maxWidth: 680, alignSelf: 'center' },
  intro: { ...text.bodySerif, color: colors.inkMuted, marginBottom: sp.lg },
  card: { flexDirection: 'row', alignItems: 'center', gap: sp.base },
  disc: {
    width: 48,
    height: 48,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceSealed,
    alignItems: 'center',
    justifyContent: 'center',
  },
  status: { ...text.caption, color: colors.surfaceSealed, fontWeight: '600', marginTop: sp.sm },
  more: { ...text.caption, fontStyle: 'italic', textAlign: 'center', marginTop: sp.xl },
});
