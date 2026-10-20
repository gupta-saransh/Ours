import React, { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { CalendarRange, Camera, Footprints, Swords, Trophy } from 'lucide-react-native';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { successHaptic } from '@/lib/haptics';
import { deviceTimeZone, shortDay, useDuel, type DuelState, type PastDuel } from '@/lib/duel';
import { addDays, checkTarget, fromKg, isValidKg, MIN_WEEKS, toKg, weeksBetween, type Unit } from '@/lib/duelMath';
import { Card, FormError, PrimaryButton, Screen, SecondaryButton, Section } from '@/components/kit';
import { Choices, DuelHeader, EndDateSheet, TargetNudge, WeightField } from './DuelKit';
import { colors, font, sp, text } from '@/theme';

/**
 * Everything before a duel is running: starting one, answering your partner's
 * challenge, waiting on theirs, and the duels you have already finished.
 */

const LENGTHS = [8, 12, 16, 24] as const;

function HowItWorks() {
  const rows = [
    { Icon: Camera, line: 'Weigh in and snap the scale. No photo, no points that day.' },
    { Icon: Footprints, line: 'Tick your habits: eating well, moving, sleep, good choices. A point each.' },
    { Icon: CalendarRange, line: 'Every week is a round. Moving toward your own target at your own pace earns up to 10 more.' },
    { Icon: Trophy, line: 'Win the most weeks, win the duel.' },
  ];
  return (
    <Card style={{ marginBottom: sp.xl }}>
      <Text style={[text.subtitle, { marginBottom: sp.md }]}>How a duel works</Text>
      {rows.map(({ Icon, line }) => (
        <View key={line} style={styles.howRow}>
          <Icon size={16} color={colors.accent} strokeWidth={1.75} style={{ marginTop: 2 }} />
          <Text style={[text.caption, { color: colors.ink, flex: 1 }]}>{line}</Text>
        </View>
      ))}
    </Card>
  );
}

function PastDuels({ past }: { past: PastDuel[] }) {
  const { user, partner } = useAuth();
  if (!past.length) return null;
  const name = (id: string) => (id === user?.id ? 'You' : (partner?.display_name ?? 'They'));
  return (
    <Section label="Past duels">
      <Card>
        {past.map((d, i) => {
          const r = d.result;
          let line = 'Called off early';
          if (r && r.champion === 'tie') line = 'All square at the end';
          else if (r && r.champion) {
            const ids = Object.keys(r.wins);
            const other = ids.find((x) => x !== r.champion)!;
            line = `${name(r.champion)} won, ${r.wins[r.champion]} weeks to ${r.wins[other] ?? 0}`;
          }
          return (
            <View key={d.id} style={[styles.pastRow, i < past.length - 1 && styles.pastBorder]}>
              <Text style={text.body}>{line}</Text>
              <Text style={text.caption}>
                {shortDay(d.startDate)} to {shortDay(d.endDate)}
              </Text>
            </View>
          );
        })}
      </Card>
    </Section>
  );
}

/** Current weight, target, unit and the sharing choice: the same for starting and joining. */
function SetupForm({
  mode,
  state,
}: {
  mode: 'start' | 'join';
  state: DuelState;
}) {
  const { partner } = useAuth();
  const { setState } = useDuel();
  const [unit, setUnit] = useState<Unit>('kg');
  const [current, setCurrent] = useState('');
  const [target, setTarget] = useState('');
  const [length, setLength] = useState<number | 'custom'>(12);
  const [endDate, setEndDate] = useState(addDays(state.today, 12 * 7));
  const [picking, setPicking] = useState(false);
  const [share, setShare] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const finish = mode === 'join' ? (state.challenge?.endDate ?? endDate) : endDate;
  const weeks = weeksBetween(state.today, finish);
  const currentKg = current ? toKg(parseFloat(current), unit) : null;
  const targetKg = target ? toKg(parseFloat(target), unit) : null;
  const valid = currentKg !== null && targetKg !== null && isValidKg(currentKg) && isValidKg(targetKg);
  const check = useMemo(() => (valid ? checkTarget(currentKg!, targetKg!, weeks) : null), [valid, currentKg, targetKg, weeks]);

  const pickLength = (w: number | 'custom') => {
    setLength(w);
    if (w === 'custom') setPicking(true);
    else setEndDate(addDays(state.today, w * 7));
  };

  const switchUnit = (u: Unit) => {
    // Convert what was typed, so switching units never changes the meaning.
    if (currentKg !== null && Number.isFinite(currentKg)) setCurrent(String(fromKg(currentKg, u)));
    if (targetKg !== null && Number.isFinite(targetKg)) setTarget(String(fromKg(targetKg, u)));
    setUnit(u);
  };

  const submit = async () => {
    if (!valid || check?.verdict === 'unrealistic') return;
    setBusy(true);
    setError(null);
    try {
      const body = { startKg: currentKg, targetKg, unit, shareWeight: share, tz: deviceTimeZone(), endDate: mode === 'start' ? endDate : undefined };
      const next = await api<DuelState>(mode === 'start' ? '/api/duel' : '/api/duel/join', { method: 'POST', body });
      successHaptic();
      setState(next);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not reach Ribbon. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const partnerName = partner?.display_name ?? 'your partner';

  return (
    <View>
      <Text style={styles.fieldHeading}>Units</Text>
      <Choices<Unit>
        options={[
          { value: 'kg', label: 'Kilograms' },
          { value: 'lb', label: 'Pounds' },
        ]}
        value={unit}
        onChange={switchUnit}
        style={{ marginBottom: sp.lg }}
      />

      <View style={styles.twoUp}>
        <View style={{ flex: 1 }}>
          <WeightField label="Where you are now" value={current} onChange={setCurrent} unit={unit} />
        </View>
        <View style={{ flex: 1 }}>
          <WeightField label="Where you want to be" value={target} onChange={setTarget} unit={unit} />
        </View>
      </View>

      {mode === 'start' ? (
        <>
          <Text style={styles.fieldHeading}>How long</Text>
          <Choices<number | 'custom'>
            options={[
              ...LENGTHS.map((w) => ({ value: w as number | 'custom', label: `${w} weeks` })),
              { value: 'custom', label: length === 'custom' ? shortDay(endDate) : 'Pick a date' },
            ]}
            value={length}
            onChange={pickLength}
            style={{ marginBottom: sp.sm }}
          />
          <Text style={[text.caption, { marginBottom: sp.lg }]}>
            Ends {shortDay(endDate, true)}. Real change takes a while, so the shortest duel is {MIN_WEEKS} weeks.
          </Text>
        </>
      ) : (
        <Text style={[text.caption, { marginBottom: sp.lg }]}>
          {partnerName} set the finish line for {shortDay(finish, true)}, about {Math.round(weeks)} weeks from now.
        </Text>
      )}

      <TargetNudge
        check={check}
        unit={unit}
        onUseWeeks={
          mode === 'start'
            ? (w) => {
                setLength('custom');
                setEndDate(addDays(state.today, Math.max(w, MIN_WEEKS) * 7));
              }
            : undefined
        }
        onUseTarget={(kg) => setTarget(String(fromKg(kg, unit)))}
      />

      <Card style={{ marginBottom: sp.lg }}>
        <View style={styles.shareRow}>
          <View style={{ flex: 1 }}>
            <Text style={text.body}>Let {partnerName} see my actual weight</Text>
            <Text style={text.caption}>
              {share
                ? 'They will see your weigh-ins and your scale photos.'
                : 'Off: they see your points, habits and how far along you are. Never the number.'}
            </Text>
          </View>
          <Switch
            value={share}
            onValueChange={setShare}
            trackColor={{ true: colors.blush, false: colors.hairline }}
            thumbColor={share ? colors.surfaceSealed : '#FFFFFF'}
          />
        </View>
      </Card>

      <FormError message={error} />
      <PrimaryButton
        title={mode === 'start' ? `Challenge ${partnerName}` : 'I’m in'}
        onPress={submit}
        loading={busy}
        disabled={!valid || check?.verdict === 'unrealistic'}
      />

      <EndDateSheet
        visible={picking}
        value={endDate}
        min={addDays(state.today, MIN_WEEKS * 7)}
        max={addDays(state.today, 52 * 7)}
        onPick={(d) => {
          setEndDate(d);
          setPicking(false);
        }}
        onClose={() => setPicking(false)}
      />
    </View>
  );
}

export function DuelLobby() {
  const { state, setState } = useDuel();
  const { user, partner } = useAuth();
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!state) return null;

  const partnerName = partner?.display_name ?? 'your partner';
  const ch = state.challenge;
  const mineToJoin = ch?.status === 'pending' && ch.createdBy !== user?.id;
  const waiting = ch?.status === 'pending' && ch.createdBy === user?.id;

  const callOff = async () => {
    setBusy(true);
    try {
      setState(await api<DuelState>('/api/duel/end', { method: 'POST' }));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  let body: React.ReactNode;
  if (!state.partner) {
    body = (
      <Card>
        <Text style={[text.bodySerif, { marginBottom: sp.md }]}>A duel takes two. Invite your person first, then challenge them.</Text>
        <PrimaryButton title="Invite your partner" onPress={() => router.push('/pair')} />
      </Card>
    );
  } else if (waiting) {
    body = (
      <Card>
        <View style={styles.waitHead}>
          <Swords size={20} color={colors.accent} strokeWidth={1.75} />
          <Text style={[text.subtitle, { flex: 1 }]}>Your challenge is out</Text>
        </View>
        <Text style={[text.bodySerif, { marginBottom: sp.lg }]}>
          Waiting for {partnerName} to set their target. The first round starts the day they do.
        </Text>
        {confirming ? (
          <View style={{ gap: sp.sm }}>
            <SecondaryButton title="Yes, call it off" destructive onPress={callOff} loading={busy} />
            <SecondaryButton title="Keep waiting" onPress={() => setConfirming(false)} />
          </View>
        ) : (
          <SecondaryButton title="Call it off" onPress={() => setConfirming(true)} />
        )}
      </Card>
    );
  } else if (mineToJoin) {
    body = (
      <>
        <Card sealed style={{ marginBottom: sp.xl }}>
          <Text style={[text.title, { color: colors.onSealed, fontFamily: font.serifItalic }]}>
            {partnerName} challenged you ✦
          </Text>
          <Text style={[text.caption, { color: colors.onSealedMuted, marginTop: sp.xs }]}>
            A Weight Duel until {shortDay(ch!.endDate, true)}. Set your own target and it begins today.
          </Text>
        </Card>
        <HowItWorks />
        <SetupForm mode="join" state={state} />
        <View style={{ marginTop: sp.md }}>
          {confirming ? (
            <SecondaryButton title="Yes, not this time" destructive onPress={callOff} loading={busy} />
          ) : (
            <SecondaryButton title="Not now" onPress={() => setConfirming(true)} />
          )}
        </View>
      </>
    );
  } else {
    body = (
      <>
        <Text style={[text.bodySerif, { color: colors.inkMuted, marginBottom: sp.lg }]}>
          A friendly fight between the two of you, toward targets you each choose. Kind, but not soft.
        </Text>
        <HowItWorks />
        <SetupForm mode="start" state={state} />
      </>
    );
  }

  return (
    <Screen keyboard>
      <DuelHeader subtitle={waiting ? 'Waiting to begin' : mineToJoin ? 'You have been challenged' : null} />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {body}
        <View style={{ height: sp.xl }} />
        <PastDuels past={state.past} />
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { padding: sp.lg, paddingBottom: sp.huge, width: '100%', maxWidth: 620, alignSelf: 'center' },
  howRow: { flexDirection: 'row', gap: sp.sm, alignItems: 'flex-start', marginBottom: sp.sm },
  fieldHeading: { ...text.caption, marginBottom: sp.sm },
  twoUp: { flexDirection: 'row', gap: sp.md },
  shareRow: { flexDirection: 'row', alignItems: 'center', gap: sp.md },
  waitHead: { flexDirection: 'row', alignItems: 'center', gap: sp.sm, marginBottom: sp.md },
  pastRow: { paddingVertical: sp.md },
  pastBorder: { borderBottomWidth: 1, borderBottomColor: colors.hairline },
});
