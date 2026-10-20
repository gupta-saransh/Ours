import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Image } from 'expo-image';
import { Camera, CheckCircle2, Circle, ImagePlus, RotateCcw, Trash2 } from 'lucide-react-native';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { successHaptic } from '@/lib/haptics';
import { useToast } from '@/lib/toast';
import { captureProof, deviceTimeZone, shortDay, useDuel, type MyEntry, type ProofPhoto } from '@/lib/duel';
import { addDays, dayPoints, daysBetween, fromKg, HABITS, isValidKg, toKg, type Habit } from '@/lib/duelMath';
import { AppPressable, Card, FormError, PrimaryButton, Screen, Section } from '@/components/kit';
import { Choices, DuelHeader, WeightField, YesNo } from '@/components/duel/DuelKit';
import { colors, font, radius, sp, text } from '@/theme';

/**
 * Today: the daily log. One weigh-in, its scale photo, four habits, a mood and
 * a private note. Today and yesterday only.
 *
 * The photo is the proof. The day saves without it, so habits ticked late at
 * night are never lost, but it does not count until it has both a weight and
 * the photo. The status line under the form always says exactly what is
 * missing, so "why did I get no points" never needs asking.
 */

type PhotoState = { kind: 'keep' } | { kind: 'new'; proof: ProofPhoto } | { kind: 'none' };
type Habits = Record<Habit, boolean | null>;

const MOODS = ['Low', 'Meh', 'Okay', 'Good', 'Great'];
const EMPTY_HABITS: Habits = { ate: null, moved: null, slept: null, intent: null };

export default function DuelToday() {
  const { state, refresh } = useDuel();
  const { partner } = useAuth();
  const toast = useToast();

  const myToday = state?.entries?.myToday ?? state?.today ?? '';
  const yesterday = myToday ? addDays(myToday, -1) : '';
  const [day, setDay] = useState(myToday);
  useEffect(() => setDay(myToday), [myToday]);

  const unit = state?.me?.unit ?? 'kg';
  const existing: MyEntry | null = state?.entries?.mine.find((e) => e.date === day) ?? null;
  // Reset the form when the day changes or the saved entry itself changes, but
  // NOT when a partner's update merely refetches the same entry, which would
  // throw away whatever you were halfway through typing.
  const existingKey = existing ? JSON.stringify(existing) : `none-${day}`;

  const [weight, setWeight] = useState('');
  const [habits, setHabits] = useState<Habits>(EMPTY_HABITS);
  const [mood, setMood] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [photo, setPhoto] = useState<PhotoState>({ kind: 'none' });
  const [capturing, setCapturing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setWeight(existing?.weightKg != null ? String(fromKg(existing.weightKg, unit)) : '');
    setHabits(existing ? { ate: existing.ate, moved: existing.moved, slept: existing.slept, intent: existing.intent } : EMPTY_HABITS);
    setMood(existing?.mood ?? null);
    setNote(existing?.note ?? '');
    setPhoto(existing?.hasPhoto ? { kind: 'keep' } : { kind: 'none' });
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [existingKey, unit]);

  const weightKg = weight ? toKg(parseFloat(weight), unit) : null;
  const weightOk = weightKg === null || isValidKg(weightKg);
  const hasPhoto = photo.kind !== 'none';
  const preview = useMemo(
    () => dayPoints({ date: day, weightKg: weightOk ? weightKg : null, proof: hasPhoto, ...habits }),
    [day, weightKg, weightOk, hasPhoto, habits]
  );

  if (!state?.me || !state.challenge) return null;

  const days = [{ value: myToday, label: 'Today' }];
  // Yesterday stays open for the habits you forgot before midnight, but not if
  // the duel had not started yet then.
  if (state.challenge.startDate && yesterday >= state.challenge.startDate) days.push({ value: yesterday, label: 'Yesterday' });

  const thumb = photo.kind === 'new' ? photo.proof.thumb : photo.kind === 'keep' ? existing?.thumb : null;

  const snap = async (source: 'camera' | 'library') => {
    setCapturing(true);
    setError(null);
    try {
      const proof = await captureProof(source);
      if (proof) setPhoto({ kind: 'new', proof });
    } catch (e) {
      setError(
        e instanceof Error && e.message === 'camera-denied'
          ? 'Ribbon needs the camera for your scale photo. You can allow it in your phone’s settings.'
          : 'Could not use that photo. Try another.'
      );
    } finally {
      setCapturing(false);
    }
  };

  const save = async () => {
    if (!weightOk) {
      setError(`That weight does not look right. Check the number on the scale.`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const out = await api<{ counted: boolean; points: number }>('/api/duel/entry', {
        method: 'PUT',
        body: {
          date: day,
          tz: deviceTimeZone(),
          weightKg,
          // Omitted keeps the stored photo; null removes it; a string replaces it.
          photoData: photo.kind === 'new' ? photo.proof.full : photo.kind === 'none' && existing?.hasPhoto ? null : undefined,
          photoThumb: photo.kind === 'new' ? photo.proof.thumb : undefined,
          ...habits,
          mood,
          note,
        },
      });
      successHaptic();
      toast.show(
        out.counted
          ? `Counted ✦ ${out.points} points ${day === myToday ? 'today' : 'for yesterday'}`
          : 'Saved. It counts once it has a weight and its photo.'
      );
      await refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not reach Ribbon. Your log is still here, try again.');
    } finally {
      setSaving(false);
    }
  };

  const status = (() => {
    if (weightKg !== null && weightOk && hasPhoto) return { ok: true, line: `This counts: ${preview} points` };
    if (weightKg !== null && !hasPhoto) return { ok: false, line: 'Add your scale photo and this counts.' };
    if (hasPhoto && weightKg === null) return { ok: false, line: 'Type the number on the scale and this counts.' };
    return { ok: false, line: 'Weigh in and snap the scale, and today counts.' };
  })();

  // Whether their day counted comes from the server's own scoring, which knows
  // even when their weight is hidden from you.
  const currentRound = state.rounds.find((r) => r.index === state.current);
  const partnerId = state.partner?.userId;
  const partnerCounted = !!(partnerId && currentRound?.players[partnerId]?.days.find((d) => d.date === myToday)?.counted);
  const daysLeft = Math.max(0, daysBetween(state.today, state.challenge.endDate));

  return (
    <Screen keyboard>
      <DuelHeader subtitle={`Week ${state.current ?? 1} · ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} to go`} />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <Choices options={days} value={day} onChange={setDay} style={{ marginBottom: sp.lg }} />

        {partner && (
          <View style={styles.partnerLine}>
            {partnerCounted ? (
              <CheckCircle2 size={15} color={colors.positive} strokeWidth={1.75} />
            ) : (
              <Circle size={15} color={colors.inkFaint} strokeWidth={1.75} />
            )}
            <Text style={[text.caption, { flex: 1 }]} numberOfLines={1}>
              {partnerCounted ? `${partner.display_name} has weighed in today` : `${partner.display_name} has not weighed in yet today`}
            </Text>
          </View>
        )}

        <Section label="The scale">
          {thumb ? (
            <Card style={styles.proofCard}>
              <Image source={{ uri: thumb }} style={styles.proofThumb} contentFit="cover" />
              <View style={{ flex: 1, gap: sp.sm }}>
                <Text style={text.body}>Proof added ✦</Text>
                <View style={{ flexDirection: 'row', gap: sp.md }}>
                  <AppPressable onPress={() => snap('camera')} style={styles.inlineAction}>
                    <RotateCcw size={14} color={colors.accent} strokeWidth={1.75} />
                    <Text style={styles.inlineActionText}>Retake</Text>
                  </AppPressable>
                  <AppPressable onPress={() => setPhoto({ kind: 'none' })} style={styles.inlineAction}>
                    <Trash2 size={14} color={colors.inkMuted} strokeWidth={1.75} />
                    <Text style={[styles.inlineActionText, { color: colors.inkMuted }]}>Remove</Text>
                  </AppPressable>
                </View>
              </View>
            </Card>
          ) : (
            <View>
              <AppPressable onPress={() => snap('camera')} disabled={capturing} style={styles.snap}>
                <Camera size={26} color={colors.surfaceSealed} strokeWidth={1.75} />
                <Text style={[text.subtitle, { color: colors.surfaceSealed }]}>{capturing ? 'Opening…' : 'Snap your scale'}</Text>
                <Text style={[text.caption, { textAlign: 'center' }]}>Your weigh-in only counts with its photo.</Text>
              </AppPressable>
              <Pressable onPress={() => snap('library')} hitSlop={8} style={styles.libraryLink}>
                <ImagePlus size={14} color={colors.accent} strokeWidth={1.75} />
                <Text style={styles.inlineActionText}>Choose a photo instead</Text>
              </Pressable>
            </View>
          )}
          <WeightField value={weight} onChange={setWeight} unit={unit} big />
        </Section>

        <Section label="Your day">
          <Card>
            {HABITS.map((h) => (
              <YesNo key={h.key} label={h.question} value={habits[h.key]} onChange={(v) => setHabits({ ...habits, [h.key]: v })} />
            ))}
            <Text style={[text.caption, { marginTop: sp.md, marginBottom: sp.sm }]}>How are you feeling?</Text>
            <Choices
              options={MOODS.map((m, i) => ({ value: i + 1, label: m }))}
              value={mood}
              onChange={(v) => setMood(v === mood ? null : v)}
            />
          </Card>
        </Section>

        <Section label="A note to yourself">
          <TextInput
            value={note}
            onChangeText={setNote}
            multiline
            maxLength={500}
            placeholder="What helped, what did not. Only you ever see this."
            placeholderTextColor={colors.inkFaint}
            style={styles.note}
          />
        </Section>

        <View style={[styles.status, status.ok && styles.statusOk]}>
          {status.ok ? (
            <CheckCircle2 size={16} color={colors.positive} strokeWidth={1.75} />
          ) : (
            <Circle size={16} color={colors.inkFaint} strokeWidth={1.75} />
          )}
          <Text style={[text.caption, { color: colors.ink, flex: 1 }]}>{status.line}</Text>
        </View>

        <FormError message={error} />
        <PrimaryButton title={existing ? 'Update' : 'Save'} onPress={save} loading={saving} />
        <Text style={[text.caption, { textAlign: 'center', marginTop: sp.md }]}>
          {day === myToday ? shortDay(myToday, true) : `Yesterday, ${shortDay(yesterday, true)}`}
        </Text>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { padding: sp.lg, paddingBottom: sp.huge, width: '100%', maxWidth: 620, alignSelf: 'center' },
  partnerLine: { flexDirection: 'row', alignItems: 'center', gap: sp.sm, marginBottom: sp.lg },
  snap: {
    alignItems: 'center',
    gap: sp.xs,
    paddingVertical: sp.xl,
    paddingHorizontal: sp.lg,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: colors.surfaceSealed,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceRaised,
  },
  libraryLink: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: sp.xs, paddingVertical: sp.md },
  proofCard: { flexDirection: 'row', alignItems: 'center', gap: sp.base, marginBottom: sp.base, padding: sp.md },
  // Explicit pixels: expo-image on Android's New Architecture renders nothing
  // from a percentage width (see CLAUDE.md Gotchas).
  proofThumb: { width: 72, height: 72, borderRadius: radius.sm, backgroundColor: colors.hairline },
  inlineAction: { flexDirection: 'row', alignItems: 'center', gap: sp.xs },
  inlineActionText: { ...text.caption, color: colors.accent, fontWeight: '600' },
  note: {
    minHeight: 88,
    borderWidth: 1,
    borderColor: colors.hairline,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceRaised,
    padding: sp.md,
    fontFamily: font.serif,
    fontSize: 15,
    color: colors.ink,
    textAlignVertical: 'top',
    ...({ outlineStyle: 'none' } as object),
  },
  status: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.sm,
    padding: sp.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.hairline,
    marginBottom: sp.base,
  },
  statusOk: { borderColor: colors.positive },
});
