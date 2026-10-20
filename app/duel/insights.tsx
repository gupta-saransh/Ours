import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import Svg, { Line, Path, Rect } from 'react-native-svg';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { shortDay, useDuel } from '@/lib/duel';
import { daysBetween, fromKg, type Insights, type Unit } from '@/lib/duelMath';
import { Card, ErrorState, Screen, Section, Skeleton } from '@/components/kit';
import { Choices, DuelHeader } from '@/components/duel/DuelKit';
import { colors, sp, text } from '@/theme';

/**
 * Insights: what your own log says. Ported from WeightDuel's "Why" tab.
 *
 * Which habits line up with the scale coming down, and which weeks moved. It
 * reads only COUNTED weigh-ins (weight + photo), the same rule the duel scores
 * by. Your partner's view appears only if they share their weight, because
 * habit-versus-weight patterns ARE their weights, just rearranged.
 */

const RANGES = [
  { value: 30, label: '30 days' },
  { value: 90, label: '90 days' },
  { value: 180, label: '6 months' },
];

export default function DuelInsights() {
  const { state } = useDuel();
  const { partner } = useAuth();
  const [days, setDays] = useState(90);
  const [who, setWho] = useState<'me' | 'partner'>('me');
  const [data, setData] = useState<{ insights: Insights; unit: Unit; targetKg: number | null } | null>(null);
  const [failed, setFailed] = useState(false);

  const canSeePartner = !!state?.partner?.shareWeight;
  useEffect(() => {
    if (!canSeePartner && who === 'partner') setWho('me');
  }, [canSeePartner, who]);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setData(await api(`/api/duel/insights?days=${days}&who=${who}`));
    } catch {
      setFailed(true);
    }
  }, [days, who]);

  useEffect(() => {
    setData(null);
    load();
  }, [load]);

  // Weights display in the VIEWER's unit, whoever's log it is.
  const unit: Unit = state?.me?.unit ?? 'kg';
  const name = partner?.display_name ?? 'Them';

  return (
    <Screen>
      <DuelHeader subtitle={who === 'me' ? 'What your log says' : `What ${name}’s log says`} />
      <ScrollView contentContainerStyle={styles.body}>
        {canSeePartner && (
          <Choices
            options={[
              { value: 'me' as const, label: 'You' },
              { value: 'partner' as const, label: name },
            ]}
            value={who}
            onChange={setWho}
            style={{ marginBottom: sp.md }}
          />
        )}
        <Choices options={RANGES} value={days} onChange={setDays} style={{ marginBottom: sp.xl }} />

        {failed ? (
          <ErrorState onRetry={load} />
        ) : !data ? (
          <View style={{ gap: sp.lg }}>
            <Skeleton height={200} />
            <Skeleton height={160} />
          </View>
        ) : (
          <>
            <Section label="The scale and your days">
              <Card>
                <WeightChart insights={data.insights} targetKg={data.targetKg} unit={unit} />
              </Card>
            </Section>

            <Section label="What seems to help">
              <Card>
                {data.insights.habits.map((h, i) => (
                  <View key={h.habit} style={[styles.row, i < data.insights.habits.length - 1 && styles.rowBorder]}>
                    <View style={{ flex: 1 }}>
                      <Text style={text.body}>{h.label}</Text>
                      <Text style={text.caption}>{verdictLine(h.verdict, h.gapKgPerWeek, unit)}</Text>
                    </View>
                    <Text style={styles.hit}>{h.hitRate === null ? '–' : `${Math.round(h.hitRate * 100)}%`}</Text>
                  </View>
                ))}
                <Text style={[text.caption, { marginTop: sp.md }]}>
                  The percentage is how often it was a yes. Daily swings of half a kilo are mostly water, so this looks for patterns across weeks.
                </Text>
              </Card>
            </Section>

            <Section label="Week by week">
              <Card>
                {data.insights.weeks.length === 0 ? (
                  <Text style={[text.caption, { fontStyle: 'italic' }]}>Nothing logged in this window yet.</Text>
                ) : (
                  [...data.insights.weeks].reverse().map((w, i) => (
                    <View key={w.weekStart} style={[styles.row, i < data.insights.weeks.length - 1 && styles.rowBorder]}>
                      <Text style={[text.body, { width: 84 }]}>{shortDay(w.weekStart)}</Text>
                      <Text style={[text.caption, { flex: 1 }]}>
                        {w.daysLogged} {w.daysLogged === 1 ? 'day' : 'days'}
                        {w.consistency !== null ? ` · ${Math.round(w.consistency * 100)}% of habits` : ''}
                      </Text>
                      <Text style={[styles.change, w.changeKg !== null && w.changeKg < 0 && { color: colors.positive }]}>
                        {w.changeKg === null ? '–' : `${w.changeKg > 0 ? '+' : ''}${fromKg(w.changeKg, unit)} ${unit}`}
                      </Text>
                    </View>
                  ))
                )}
              </Card>
            </Section>
          </>
        )}
      </ScrollView>
    </Screen>
  );
}

function verdictLine(verdict: string, gap: number | null, unit: Unit): string {
  if (verdict === 'good' && gap !== null) return `Lines up with about ${fromKg(gap, unit)} ${unit} a week of difference. Keep it.`;
  if (verdict === 'small') return 'A small effect so far.';
  if (verdict === 'none') return 'No clear effect on the scale yet.';
  return 'A few more weigh-ins and this will have something to say.';
}

/**
 * Counted weigh-ins as a line, the target as a dashed rule, and each day's
 * habit score as a short bar along the bottom. Hand-drawn with react-native-svg
 * (already a dependency, and identical on iOS, Android and web), sized from the
 * card's measured width rather than a percentage.
 */
function WeightChart({ insights, targetKg, unit }: { insights: Insights; targetKg: number | null; unit: Unit }) {
  const [width, setWidth] = useState(0);
  const height = 170;
  const barZone = 34;
  const plotH = height - barZone - 8;
  const span = Math.max(1, daysBetween(insights.from, insights.to));
  const weighed = insights.days.filter((d) => d.weightKg !== null);

  const chart = useMemo(() => {
    if (!width || weighed.length < 2) return null;
    const values = weighed.map((d) => d.weightKg as number);
    if (targetKg !== null) values.push(targetKg);
    const lo = Math.min(...values) - 0.5;
    const hi = Math.max(...values) + 0.5;
    const x = (date: string) => (daysBetween(insights.from, date) / span) * (width - 8) + 4;
    const y = (kg: number) => 4 + (1 - (kg - lo) / (hi - lo)) * plotH;
    const d = weighed.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.date).toFixed(1)},${y(p.weightKg as number).toFixed(1)}`).join(' ');
    return { d, x, y, lo, hi };
  }, [width, weighed, targetKg, insights.from, span, plotH]);

  const first = weighed[0]?.weightKg ?? null;
  const last = weighed[weighed.length - 1]?.weightKg ?? null;

  return (
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {weighed.length < 2 ? (
        <Text style={[text.caption, { fontStyle: 'italic', paddingVertical: sp.xl, textAlign: 'center' }]}>
          Your line appears after two counted weigh-ins.
        </Text>
      ) : chart ? (
        <Svg width={width} height={height}>
          {targetKg !== null && (
            <Line
              x1={0}
              x2={width}
              y1={chart.y(targetKg)}
              y2={chart.y(targetKg)}
              stroke={colors.positive}
              strokeWidth={1}
              strokeDasharray="4 4"
            />
          )}
          <Path d={chart.d} stroke={colors.surfaceSealed} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" />
          {insights.days.map((day) =>
            day.score === null ? null : (
              <Rect
                key={day.date}
                x={chart.x(day.date) - 1.5}
                y={height - 4 - (day.score / 5) * barZone}
                width={3}
                height={Math.max(1, (day.score / 5) * barZone)}
                rx={1}
                fill={day.score >= 4 ? colors.positive : day.score >= 2 ? colors.accent : colors.inkFaint}
              />
            )
          )}
        </Svg>
      ) : null}
      {first !== null && last !== null && weighed.length >= 2 && (
        <View style={styles.legend}>
          <Text style={text.caption}>
            {fromKg(first, unit)} to {fromKg(last, unit)} {unit}
          </Text>
          {targetKg !== null && <Text style={[text.caption, { color: colors.positive }]}>Target {fromKg(targetKg, unit)} {unit}</Text>}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: sp.lg, paddingBottom: sp.huge, width: '100%', maxWidth: 620, alignSelf: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: sp.md, paddingVertical: sp.md },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: colors.hairline },
  hit: { ...text.body, fontWeight: '600', color: colors.ink, minWidth: 44, textAlign: 'right' },
  change: { ...text.caption, color: colors.ink, fontWeight: '600', minWidth: 64, textAlign: 'right' },
  legend: { flexDirection: 'row', justifyContent: 'space-between', marginTop: sp.sm },
});
