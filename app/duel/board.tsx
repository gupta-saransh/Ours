import React, { useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { ChevronDown, ChevronUp, Equal } from 'lucide-react-native';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatKg, shortDay, useDuel, type DuelRound, type PartnerEntry } from '@/lib/duel';
import { addDays, daysBetween, HABITS } from '@/lib/duelMath';
import { Avatar } from '@/components/Avatar';
import { RatioImage } from '@/components/RatioImage';
import { Sheet } from '@/components/Sheet';
import { Card, Screen, Section } from '@/components/kit';
import { DuelHeader, JourneyBar } from '@/components/duel/DuelKit';
import { colors, font, radius, sp, text } from '@/theme';

/**
 * The scoreboard. Points live HERE, inside the duel, and nowhere else in
 * Ribbon: Home only ever says who is ahead.
 *
 * Copy for whoever is behind stays warm ("is catching up", "plenty of weeks
 * left"), never "losing". Kind, but still a fight.
 */

function datesOf(r: DuelRound): string[] {
  const out: string[] = [];
  for (let d = r.start; d <= r.end; d = addDays(d, 1)) out.push(d);
  return out;
}

export default function DuelBoard() {
  const { state, refresh } = useDuel();
  const { user, partner } = useAuth();
  const [refreshing, setRefreshing] = useState(false);
  const [viewing, setViewing] = useState<PartnerEntry | null>(null);

  if (!state?.me || !state.challenge || !user) return null;
  const me = state.me;
  const themId = state.partner?.userId ?? '';
  const themName = partner?.display_name ?? 'Them';
  const shared = !!state.partner?.shareWeight;

  const myWins = state.wins[user.id] ?? 0;
  const theirWins = state.wins[themId] ?? 0;
  const settled = state.rounds.filter((r) => r.final);
  const current = state.rounds.find((r) => r.index === state.current) ?? null;
  const daysLeft = Math.max(0, daysBetween(state.today, state.challenge.endDate));

  const seasonLine = (() => {
    if (!settled.length) return 'No week has settled yet. Each one settles on the Tuesday after it ends.';
    if (myWins > theirWins) return `You are ahead, ${myWins} ${myWins === 1 ? 'week' : 'weeks'} to ${theirWins}. Keep it going.`;
    if (theirWins > myWins)
      return `${themName} is ahead for now, ${theirWins} to ${myWins}. ${daysLeft > 7 ? 'Plenty of weeks left.' : 'Still time to turn it.'}`;
    return `All square, ${myWins} ${myWins === 1 ? 'week' : 'weeks'} each.`;
  })();

  const onRefresh = async () => {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  };

  return (
    <Screen>
      <DuelHeader subtitle={`${state.challenge.weeksTotal ?? ''} week duel · ends ${shortDay(state.challenge.endDate)}`} />
      <ScrollView
        contentContainerStyle={styles.body}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} />}
      >
        {/* The season: weeks won. */}
        <Card sealed style={{ marginBottom: sp.xl }}>
          <View style={styles.season}>
            <SeasonSide avatar={user.avatar} name="You" wins={myWins} />
            <Text style={styles.seasonVs}>✦</Text>
            <SeasonSide avatar={partner?.avatar} name={themName} wins={theirWins} />
          </View>
          <Text style={styles.seasonLine}>{seasonLine}</Text>
          {state.ties > 0 && (
            <Text style={[styles.seasonLine, { marginTop: 2 }]}>
              {state.ties} level {state.ties === 1 ? 'week' : 'weeks'} so far.
            </Text>
          )}
        </Card>

        {/* This week, head to head. */}
        {current && (
          <Section label={`Week ${current.index} · ${shortDay(current.start)} to ${shortDay(current.end)}`}>
            <Card>
              <View style={styles.headToHead}>
                <WeekSide round={current} userId={user.id} name="You" />
                <View style={styles.divider} />
                <WeekSide round={current} userId={themId} name={themName} />
              </View>
              <LeadLine round={current} meId={user.id} themName={themName} />
              <Text style={[text.caption, { textAlign: 'center', marginTop: sp.xs }]}>
                Settles {shortDay(addDays(current.end, 2), true)}
              </Text>
            </Card>
          </Section>
        )}

        {/* How far along each of you is. Shares of the road, never kilos, unless shared. */}
        <Section label="The road to your targets">
          <Card>
            <View style={{ marginBottom: sp.lg }}>
              <View style={styles.roadHead}>
                <Text style={text.body}>You</Text>
                <Text style={text.caption}>
                  {me.journey ?? 0}% of the way to {formatKg(me.targetKg, me.unit)}
                </Text>
              </View>
              <JourneyBar percent={me.journey} />
            </View>
            <View>
              <View style={styles.roadHead}>
                <Text style={text.body} numberOfLines={1}>
                  {themName}
                </Text>
                <Text style={text.caption}>
                  {state.partner?.journey ?? 0}% of the way
                  {shared && state.partner?.targetKg ? ` to ${formatKg(state.partner.targetKg, me.unit)}` : ''}
                </Text>
              </View>
              <JourneyBar percent={state.partner?.journey ?? null} tone={colors.accent} />
            </View>
          </Card>
        </Section>

        {/* Their week. Photos and numbers only if they chose to share. */}
        {current && state.entries && (
          <Section label={`${themName}’s week`}>
            <Card>
              {state.entries.partner.length === 0 ? (
                <Text style={[text.caption, { fontStyle: 'italic' }]}>Nothing logged yet this week.</Text>
              ) : (
                state.entries.partner.map((e, i) => {
                  const counted = current.players[themId]?.days.find((d) => d.date === e.date)?.counted ?? false;
                  const ticked = HABITS.filter((h) => e[h.key] === true).length;
                  return (
                    <View key={e.id} style={[styles.dayRow, i < state.entries!.partner.length - 1 && styles.dayRowBorder]}>
                      {shared && e.thumb ? (
                        <Pressable onPress={() => setViewing(e)}>
                          <Image source={{ uri: e.thumb }} style={styles.dayThumb} contentFit="cover" />
                        </Pressable>
                      ) : null}
                      <View style={{ flex: 1 }}>
                        <Text style={text.body}>{shortDay(e.date, true)}</Text>
                        <Text style={text.caption}>
                          {counted ? 'Counted' : e.hasPhoto ? 'Photo, no weight yet' : 'No photo yet'} · {ticked} of 4 habits
                          {shared && e.weightKg !== null ? ` · ${formatKg(e.weightKg, me.unit)}` : ''}
                        </Text>
                      </View>
                    </View>
                  );
                })
              )}
              {!shared && (
                <Text style={[text.caption, { marginTop: sp.md }]}>
                  {themName} keeps their weight to themselves. You see their points, habits and progress.
                </Text>
              )}
            </Card>
          </Section>
        )}

        {/* Settled weeks, newest first. */}
        {settled.length > 0 && (
          <Section label="Settled weeks">
            <Card>
              {[...settled].reverse().map((r, i) => {
                const mine = r.players[user.id]?.total ?? 0;
                const theirs = r.players[themId]?.total ?? 0;
                const line =
                  r.winner === 'tie'
                    ? `Level, ${mine} each`
                    : r.winner === user.id
                      ? `You won, ${mine} to ${theirs}`
                      : `${themName} took it, ${theirs} to ${mine}`;
                return (
                  <View key={r.index} style={[styles.dayRow, i < settled.length - 1 && styles.dayRowBorder]}>
                    <Text style={[text.body, { width: 72 }]}>Week {r.index}</Text>
                    <Text style={[text.caption, { flex: 1, color: colors.ink }]}>{line}</Text>
                  </View>
                );
              })}
            </Card>
          </Section>
        )}
      </ScrollView>

      <PhotoSheet entry={viewing} onClose={() => setViewing(null)} />
    </Screen>
  );
}

function SeasonSide({ avatar, name, wins }: { avatar?: string | null; name: string; wins: number }) {
  return (
    <View style={styles.seasonSide}>
      <Avatar id={avatar} name={name} size={44} />
      <Text style={styles.seasonWins}>{wins}</Text>
      <Text style={styles.seasonName} numberOfLines={1}>
        {name}
      </Text>
    </View>
  );
}

function WeekSide({ round, userId, name }: { round: DuelRound; userId: string; name: string }) {
  const p = round.players[userId];
  const days = datesOf(round);
  return (
    <View style={styles.weekSide}>
      <Text style={[text.caption, { color: colors.ink }]} numberOfLines={1}>
        {name}
      </Text>
      <Text style={styles.weekTotal}>{p?.total ?? 0}</Text>
      <Text style={text.caption}>
        {p?.effort ?? 0} effort · {p?.progress ?? 0} progress
      </Text>
      <View style={styles.dots}>
        {days.map((d) => {
          const day = p?.days.find((x) => x.date === d);
          return (
            <View
              key={d}
              style={[styles.dot, day?.counted ? styles.dotCounted : day ? styles.dotLogged : null]}
              accessibilityLabel={`${shortDay(d, true)}: ${day?.counted ? 'counted' : day ? 'logged, not counted' : 'nothing'}`}
            />
          );
        })}
      </View>
    </View>
  );
}

function LeadLine({ round, meId, themName }: { round: DuelRound; meId: string; themName: string }) {
  const ids = Object.keys(round.players);
  const themId = ids.find((x) => x !== meId) ?? '';
  const diff = Math.abs((round.players[meId]?.total ?? 0) - (round.players[themId]?.total ?? 0));
  if (round.leader === 'tie' || round.leader === null) {
    return (
      <View style={styles.lead}>
        <Equal size={15} color={colors.inkMuted} strokeWidth={1.75} />
        <Text style={styles.leadText}>Level this week. Today’s weigh-in could tip it.</Text>
      </View>
    );
  }
  const mine = round.leader === meId;
  return (
    <View style={styles.lead}>
      {mine ? (
        <ChevronUp size={16} color={colors.positive} strokeWidth={2} />
      ) : (
        <ChevronDown size={16} color={colors.surfaceSealed} strokeWidth={2} />
      )}
      <Text style={styles.leadText}>
        {mine ? `You lead this week by ${diff}.` : `${themName} leads by ${diff}. One good day closes that.`}
      </Text>
    </View>
  );
}

/** Their full scale photo, fetched only when opened. The server re-checks they share. */
function PhotoSheet({ entry, onClose }: { entry: PartnerEntry | null; onClose: () => void }) {
  const [uri, setUri] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  React.useEffect(() => {
    setUri(null);
    setFailed(false);
    if (!entry) return;
    api<{ photo: string }>(`/api/duel/${entry.id}`)
      .then((r) => setUri(r.photo))
      .catch(() => setFailed(true));
  }, [entry]);
  return (
    <Sheet visible={!!entry} onClose={onClose} title={entry ? shortDay(entry.date, true) : undefined}>
      {failed ? (
        <Text style={[text.caption, { textAlign: 'center' }]}>That photo did not load.</Text>
      ) : uri ? (
        <RatioImage uri={uri} ratio={3 / 4} contentFit="contain" />
      ) : (
        <ActivityIndicator color={colors.accent} style={{ marginVertical: sp.xxl }} />
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  body: { padding: sp.lg, paddingBottom: sp.huge, width: '100%', maxWidth: 620, alignSelf: 'center' },
  season: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: sp.xl, marginBottom: sp.md },
  seasonSide: { alignItems: 'center', minWidth: 96, maxWidth: 140 },
  seasonWins: { fontFamily: font.display, fontSize: 40, lineHeight: 46, color: colors.onSealed, marginTop: sp.sm },
  seasonName: { ...text.caption, color: colors.onSealedMuted },
  seasonVs: { fontSize: 18, color: colors.accent },
  seasonLine: { ...text.caption, color: colors.onSealed, textAlign: 'center' },
  headToHead: { flexDirection: 'row', alignItems: 'stretch' },
  divider: { width: 1, backgroundColor: colors.hairline, marginHorizontal: sp.md },
  weekSide: { flex: 1, alignItems: 'center', gap: 2, minWidth: 0 },
  weekTotal: { fontFamily: font.displayMedium, fontSize: 34, lineHeight: 40, color: colors.ink },
  dots: { flexDirection: 'row', gap: 5, marginTop: sp.sm },
  dot: { width: 9, height: 9, borderRadius: 5, backgroundColor: colors.hairline },
  dotLogged: { backgroundColor: 'transparent', borderWidth: 1.5, borderColor: colors.accent },
  dotCounted: { backgroundColor: colors.surfaceSealed },
  lead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: sp.xs,
    marginTop: sp.lg,
    paddingTop: sp.md,
    borderTopWidth: 1,
    borderTopColor: colors.hairline,
  },
  leadText: { ...text.caption, color: colors.ink, flexShrink: 1 },
  roadHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: sp.md, marginBottom: sp.sm },
  dayRow: { flexDirection: 'row', alignItems: 'center', gap: sp.md, paddingVertical: sp.md },
  dayRowBorder: { borderBottomWidth: 1, borderBottomColor: colors.hairline },
  dayThumb: { width: 48, height: 48, borderRadius: radius.sm, backgroundColor: colors.hairline },
});
