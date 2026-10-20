import React, { useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { successHaptic } from '@/lib/haptics';
import { useToast } from '@/lib/toast';
import { formatKg, shortDay, useDuel, type DuelState } from '@/lib/duel';
import { addDays, checkTarget, fromKg, isValidKg, MAX_WEEKS, POINTS, toKg, weeksBetween, type Unit } from '@/lib/duelMath';
import { Card, FormError, PrimaryButton, Screen, SecondaryButton, Section } from '@/components/kit';
import { Choices, DuelHeader, EndDateSheet, TargetNudge, WeightField } from '@/components/duel/DuelKit';
import { colors, radius, sp, text } from '@/theme';

/**
 * Setup: your side of the duel. Target (with the same realism nudge as when
 * you joined, now measured from where you actually stand), units, whether your
 * partner sees your numbers, the shared finish line, and ending it early.
 */
export default function DuelSetup() {
  const { state, setState } = useDuel();
  const { partner } = useAuth();
  const toast = useToast();
  const me = state?.me;
  const unit: Unit = me?.unit ?? 'kg';

  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);

  useEffect(() => {
    if (me) setTarget(String(fromKg(me.targetKg, me.unit)));
  }, [me?.targetKg, me?.unit]); // eslint-disable-line react-hooks/exhaustive-deps

  const targetKg = target ? toKg(parseFloat(target), unit) : null;
  const from = me?.latestKg ?? me?.startKg ?? null;
  const weeksLeft = state?.challenge ? weeksBetween(state.today, state.challenge.endDate) : 0;
  const check = useMemo(
    () => (from !== null && targetKg !== null && isValidKg(targetKg) ? checkTarget(from, targetKg, weeksLeft) : null),
    [from, targetKg, weeksLeft]
  );

  if (!state?.me || !state.challenge || !me) return null;
  const partnerName = partner?.display_name ?? 'your partner';

  const send = async (key: string, body: Record<string, unknown>, done?: string) => {
    setBusy(key);
    setError(null);
    try {
      const next = await api<DuelState>('/api/duel/settings', { method: 'POST', body });
      successHaptic();
      setState(next);
      if (done) toast.show(done);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not reach Ribbon. Try again.');
    } finally {
      setBusy(null);
    }
  };

  const end = async () => {
    setBusy('end');
    try {
      setState(await api<DuelState>('/api/duel/end', { method: 'POST' }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not reach Ribbon. Try again.');
      setBusy(null);
    }
  };

  const targetChanged = targetKg !== null && Math.abs(targetKg - me.targetKg) >= 0.05;
  const start = state.challenge.startDate ?? state.today;

  return (
    <Screen keyboard>
      <DuelHeader subtitle="Your side of the duel" />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <FormError message={error} />

        <Section label="Your target">
          <Card>
            <WeightField value={target} onChange={setTarget} unit={unit} />
            <TargetNudge check={check} unit={unit} onUseTarget={(kg) => setTarget(String(fromKg(kg, unit)))} />
            <PrimaryButton
              title="Save target"
              onPress={() => send('target', { targetKg }, 'Target saved ✦')}
              loading={busy === 'target'}
              disabled={!targetChanged || !check || check.verdict === 'unrealistic'}
            />
            <View style={styles.facts}>
              <Fact label="Started at" value={formatKg(me.startKg, unit)} />
              <Fact label="First proven" value={formatKg(me.baselineKg, unit)} />
              <Fact label="Latest" value={formatKg(me.latestKg, unit)} />
            </View>
            {me.paceKg !== null && (
              <Text style={text.caption}>
                Your progress points are measured against {formatKg(me.paceKg, unit)} a week, a pace set from your own target.
              </Text>
            )}
          </Card>
        </Section>

        <Section label="Units">
          <Choices<Unit>
            options={[
              { value: 'kg', label: 'Kilograms' },
              { value: 'lb', label: 'Pounds' },
            ]}
            value={unit}
            onChange={(u) => u !== unit && send('unit', { unit: u })}
          />
        </Section>

        <Section label="Privacy">
          <Card>
            <View style={styles.shareRow}>
              <View style={{ flex: 1 }}>
                <Text style={text.body}>Let {partnerName} see my actual weight</Text>
                <Text style={text.caption}>
                  {me.shareWeight
                    ? 'They see your weigh-ins and scale photos.'
                    : 'They see your points, habits and how far along you are. Never the number.'}
                </Text>
              </View>
              <Switch
                value={me.shareWeight}
                disabled={busy === 'share'}
                onValueChange={(v) => send('share', { shareWeight: v })}
                trackColor={{ true: colors.blush, false: colors.hairline }}
                thumbColor={me.shareWeight ? colors.surfaceSealed : '#FFFFFF'}
              />
            </View>
            <Text style={[text.caption, { marginTop: sp.md }]}>Your notes stay yours either way.</Text>
          </Card>
        </Section>

        <Section label="The finish line">
          <Card>
            <Text style={text.body}>Ends {shortDay(state.challenge.endDate, true)}</Text>
            <Text style={[text.caption, { marginBottom: sp.md }]}>
              Shared by both of you. Moving it tells {partnerName}.
            </Text>
            <SecondaryButton title="Move the finish line" onPress={() => setPicking(true)} loading={busy === 'end-date'} />
          </Card>
        </Section>

        <Section label="How points work">
          <Card>
            <Text style={styles.rule}>
              A day counts with a weigh-in and its scale photo: {POINTS.weighIn} points, plus {POINTS.habit} for each habit you tick yes.
            </Text>
            <Text style={styles.rule}>
              Each week, moving toward your target at your own pace earns up to {POINTS.progressMax} more. Faster earns nothing extra, so crash
              diets never pay.
            </Text>
            <Text style={styles.rule}>The bigger week wins the round. A week settles on the Tuesday after it ends.</Text>
          </Card>
        </Section>

        <Section label="End the duel">
          {confirmEnd ? (
            <View style={{ gap: sp.sm }}>
              <Text style={text.caption}>The weeks so far will be settled and the duel closed for both of you.</Text>
              <SecondaryButton title="Yes, end it now" destructive onPress={end} loading={busy === 'end'} />
              <SecondaryButton title="Keep going" onPress={() => setConfirmEnd(false)} />
            </View>
          ) : (
            <SecondaryButton title="End the duel early" onPress={() => setConfirmEnd(true)} />
          )}
        </Section>
      </ScrollView>

      <EndDateSheet
        visible={picking}
        value={state.challenge.endDate}
        min={addDays(state.today, 7)}
        max={addDays(start, MAX_WEEKS * 7)}
        onPick={(d) => {
          setPicking(false);
          if (d !== state.challenge!.endDate) send('end-date', { endDate: d }, `Finish line moved to ${shortDay(d)}`);
        }}
        onClose={() => setPicking(false)}
      />
    </Screen>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.fact}>
      <Text style={[text.caption, { color: colors.accent }]}>{label}</Text>
      <Text style={[text.body, { fontWeight: '600' }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: sp.lg, paddingBottom: sp.huge, width: '100%', maxWidth: 620, alignSelf: 'center' },
  facts: { flexDirection: 'row', gap: sp.sm, marginTop: sp.lg, marginBottom: sp.md },
  fact: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: sp.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  shareRow: { flexDirection: 'row', alignItems: 'center', gap: sp.md },
  rule: { ...text.caption, color: colors.ink, marginBottom: sp.sm },
});
