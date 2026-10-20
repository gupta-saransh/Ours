import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, type StyleProp, type ViewStyle } from 'react-native';
import { useNavigation, useRouter } from 'expo-router';
import { AlertTriangle, ChevronLeft, ChevronRight, Leaf, Mountain, Sprout } from 'lucide-react-native';
import { Sheet } from '@/components/Sheet';
import { AppPressable } from '@/components/kit';
import { tapHaptic } from '@/lib/haptics';
import { fromKg, type TargetCheck, type Unit } from '@/lib/duelMath';
import { colors, font, radius, sp, text } from '@/theme';

/* --------------------------------- header ---------------------------------- */

/**
 * The duel's own header. Its back chevron leaves the WHOLE duel and returns to
 * wherever you came from in Ribbon (Explore, or Home's pill), rather than
 * stepping back through the duel's tabs one at a time: the duel is one place
 * you visit, not a trail of pages.
 */
export function DuelHeader({ subtitle }: { subtitle?: string | null }) {
  const navigation = useNavigation();
  const router = useRouter();
  const leave = () => {
    const parent = navigation.getParent();
    if (parent?.canGoBack()) parent.goBack();
    else if (navigation.canGoBack()) navigation.goBack();
    else router.replace('/explore');
  };
  return (
    <View style={styles.header}>
      <Pressable onPress={leave} hitSlop={10} style={styles.headerSide} accessibilityLabel="Back to Ribbon">
        <ChevronLeft size={24} color={colors.ink} strokeWidth={1.75} />
      </Pressable>
      <View style={{ flex: 1, alignItems: 'center' }}>
        <Text style={styles.headerTitle} numberOfLines={1}>
          Weight Duel
        </Text>
        {subtitle ? (
          <Text style={styles.headerSubtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      <View style={styles.headerSide} />
    </View>
  );
}

/* ------------------------------- target nudge ------------------------------ */

/**
 * What a target looks like at this pace, in plain words. "Unrealistic" is the
 * one the server refuses, so it always arrives with both ways out, ready to tap.
 */
export function TargetNudge({
  check,
  unit,
  onUseWeeks,
  onUseTarget,
}: {
  check: TargetCheck | null;
  unit: Unit;
  onUseWeeks?: (weeks: number) => void;
  onUseTarget?: (kg: number) => void;
}) {
  if (!check) return null;
  const pace = `${fromKg(check.weeklyKg, unit)} ${unit} a week`;
  const gaining = check.direction === 'gain';
  const copy: Record<TargetCheck['verdict'], { line: string; tone: string; Icon: typeof Leaf }> = {
    maintain: {
      line: 'Holding steady. Stay within half a kilo of it and every week’s progress points are yours.',
      tone: colors.positive,
      Icon: Leaf,
    },
    gentle: { line: `A gentle pace, about ${pace}. Very doable.`, tone: colors.positive, Icon: Sprout },
    steady: {
      line: `A steady, healthy pace: about ${pace}${gaining ? ' gained' : ''}.`,
      tone: colors.positive,
      Icon: Sprout,
    },
    ambitious: {
      line: `Ambitious: about ${pace}. Possible, but it will ask a lot of you.`,
      tone: colors.accent,
      Icon: Mountain,
    },
    unrealistic: {
      line: `That is about ${pace}, faster than a body can safely go. Let’s make it one you can actually win.`,
      tone: colors.danger,
      Icon: AlertTriangle,
    },
  };
  const c = copy[check.verdict];
  return (
    <View style={[styles.nudge, { borderColor: c.tone }]}>
      <View style={{ flexDirection: 'row', gap: sp.sm, alignItems: 'flex-start' }}>
        <c.Icon size={16} color={c.tone} strokeWidth={1.75} style={{ marginTop: 2 }} />
        <Text style={[text.caption, { color: colors.ink, flex: 1 }]}>{c.line}</Text>
      </View>
      {check.verdict === 'unrealistic' && (
        <View style={styles.nudgeFixes}>
          {onUseWeeks && check.suggestedWeeks ? (
            <AppPressable onPress={() => onUseWeeks(check.suggestedWeeks!)} style={styles.fix}>
              <Text style={styles.fixText}>Make it {check.suggestedWeeks} weeks</Text>
            </AppPressable>
          ) : null}
          {onUseTarget && check.suggestedTargetKg !== null ? (
            <AppPressable onPress={() => onUseTarget(check.suggestedTargetKg!)} style={styles.fix}>
              <Text style={styles.fixText}>
                Aim for {fromKg(check.suggestedTargetKg, unit)} {unit}
              </Text>
            </AppPressable>
          ) : null}
        </View>
      )}
    </View>
  );
}

/* ---------------------------------- inputs --------------------------------- */

/** Keeps a weight to digits and one decimal point as it is typed. */
export function cleanWeight(raw: string): string {
  let v = raw.replace(',', '.').replace(/[^0-9.]/g, '');
  const dot = v.indexOf('.');
  if (dot >= 0) v = v.slice(0, dot + 1) + v.slice(dot + 1).replace(/\./g, '').slice(0, 1);
  return v.slice(0, 5);
}

export function WeightField({
  label,
  value,
  onChange,
  unit,
  big = false,
}: {
  label?: string;
  value: string;
  onChange: (v: string) => void;
  unit: Unit;
  big?: boolean;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ marginBottom: sp.base }}>
      {label ? <Text style={styles.fieldLabel}>{label}</Text> : null}
      <View style={[styles.weightBox, big && styles.weightBoxBig, focused && { borderColor: colors.accent }]}>
        <TextInput
          value={value}
          onChangeText={(v) => onChange(cleanWeight(v))}
          placeholder="--.-"
          placeholderTextColor={colors.inkFaint}
          keyboardType="decimal-pad"
          inputMode="decimal"
          maxLength={5}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          accessibilityLabel={label ?? `Weight in ${unit}`}
          style={[styles.weightInput, big && styles.weightInputBig]}
        />
        <Text style={styles.weightUnit}>{unit}</Text>
      </View>
    </View>
  );
}

/** A row of small exclusive choices: units, ranges, days. */
export function Choices<T extends string | number>({
  options,
  value,
  onChange,
  style,
}: {
  options: { value: T; label: string }[];
  value: T | null;
  onChange: (v: T) => void;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.choices, style]}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={String(o.value)}
            onPress={() => {
              tapHaptic();
              onChange(o.value);
            }}
            accessibilityRole="radio"
            accessibilityState={{ selected: on }}
            style={[styles.choice, on && styles.choiceOn]}
          >
            <Text style={[styles.choiceText, on && styles.choiceTextOn]} numberOfLines={1}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Yes / No, where tapping the chosen one again clears it. */
export function YesNo({ label, value, onChange }: { label: string; value: boolean | null; onChange: (v: boolean | null) => void }) {
  const opt = (name: string, v: boolean) => {
    const on = value === v;
    return (
      <Pressable
        onPress={() => {
          tapHaptic();
          onChange(on ? null : v);
        }}
        accessibilityRole="radio"
        accessibilityLabel={`${label}: ${name}`}
        accessibilityState={{ selected: on }}
        style={[styles.yn, on && (v ? styles.ynYes : styles.ynNo)]}
      >
        <Text style={[styles.ynText, on && { color: v ? colors.onSealed : colors.ink }]}>{name}</Text>
      </Pressable>
    );
  };
  return (
    <View style={styles.ynRow}>
      <Text style={[text.body, { flex: 1 }]} numberOfLines={2}>
        {label}
      </Text>
      {opt('Yes', true)}
      {opt('No', false)}
    </View>
  );
}

/* --------------------------------- journey --------------------------------- */

/** How far along the road someone is. The partner-safe view: never a number of kilos. */
export function JourneyBar({ percent, tone = colors.surfaceSealed }: { percent: number | null; tone?: string }) {
  const p = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  return (
    <View style={styles.track}>
      <View style={[styles.fill, { width: `${p}%`, backgroundColor: tone }]} />
    </View>
  );
}

/* ------------------------------ end date sheet ----------------------------- */

const pad = (n: number) => String(n).padStart(2, '0');
const WEEK_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

/** A month grid for the duel's finish line, limited to the days that are allowed. */
export function EndDateSheet({
  visible,
  value,
  min,
  max,
  onPick,
  onClose,
}: {
  visible: boolean;
  value: string;
  min: string;
  max: string;
  onPick: (date: string) => void;
  onClose: () => void;
}) {
  const [year, setYear] = useState(2026);
  const [month, setMonth] = useState(0);

  useEffect(() => {
    if (!visible) return;
    const [y, m] = value.split('-').map(Number);
    setYear(y);
    setMonth(m - 1);
  }, [visible, value]);

  const shift = (delta: number) => {
    tapHaptic();
    const d = new Date(year, month + delta, 1);
    setYear(d.getFullYear());
    setMonth(d.getMonth());
  };

  const firstWeekday = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: (number | null)[] = [
    ...Array.from({ length: firstWeekday }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
  ];
  const monthName = new Date(year, month, 1).toLocaleString('en', { month: 'long' });

  return (
    <Sheet visible={visible} onClose={onClose} title="When does it end?">
      <View style={styles.calHeader}>
        <Pressable onPress={() => shift(-1)} hitSlop={10} style={styles.calArrow}>
          <ChevronLeft size={18} color={colors.ink} strokeWidth={1.75} />
        </Pressable>
        <Text style={text.subtitle}>
          {monthName} {year}
        </Text>
        <Pressable onPress={() => shift(1)} hitSlop={10} style={styles.calArrow}>
          <ChevronRight size={18} color={colors.ink} strokeWidth={1.75} />
        </Pressable>
      </View>
      <View style={styles.grid}>
        {WEEK_LETTERS.map((l, i) => (
          <View key={`h${i}`} style={styles.cell}>
            <Text style={[text.caption, { color: colors.inkFaint }]}>{l}</Text>
          </View>
        ))}
        {cells.map((day, i) => {
          if (day === null) return <View key={`b${i}`} style={styles.cell} />;
          const key = `${year}-${pad(month + 1)}-${pad(day)}`;
          const allowed = key >= min && key <= max;
          const chosen = key === value;
          return (
            <Pressable
              key={key}
              disabled={!allowed}
              onPress={() => onPick(key)}
              style={({ pressed }) => [
                styles.cell,
                chosen && styles.cellChosen,
                pressed && allowed && !chosen && { backgroundColor: colors.blushSoft },
              ]}
            >
              <Text style={[text.caption, { color: chosen ? colors.onSealed : allowed ? colors.ink : colors.inkFaint }]}>{day}</Text>
            </Pressable>
          );
        })}
      </View>
    </Sheet>
  );
}

/* ---------------------------------- styles --------------------------------- */

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: sp.lg,
    paddingTop: sp.sm,
    paddingBottom: sp.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
  },
  headerSide: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { ...text.subtitle, fontFamily: font.displayMedium },
  headerSubtitle: { ...text.caption, color: colors.inkMuted },
  nudge: {
    borderWidth: 1,
    borderRadius: radius.md,
    padding: sp.md,
    marginBottom: sp.base,
    backgroundColor: colors.surfaceRaised,
  },
  nudgeFixes: { flexDirection: 'row', flexWrap: 'wrap', gap: sp.sm, marginTop: sp.md },
  fix: {
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.surfaceSealed,
    paddingVertical: sp.xs + 2,
    paddingHorizontal: sp.md,
  },
  fixText: { ...text.caption, color: colors.surfaceSealed, fontWeight: '600' },
  fieldLabel: { ...text.caption, marginBottom: sp.sm },
  weightBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.sm,
    borderWidth: 1,
    borderColor: colors.hairline,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceRaised,
    paddingHorizontal: sp.base,
    height: 52,
  },
  weightBoxBig: { height: 76, justifyContent: 'center' },
  weightInput: {
    flex: 1,
    fontFamily: font.displayMedium,
    fontSize: 22,
    color: colors.ink,
    paddingVertical: 0,
    ...({ outlineStyle: 'none' } as object),
  },
  weightInputBig: { fontSize: 38, textAlign: 'center' },
  weightUnit: { ...text.body, color: colors.accent, fontWeight: '600' },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: sp.sm },
  choice: {
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.hairline,
    paddingVertical: sp.xs + 2,
    paddingHorizontal: sp.md,
    backgroundColor: colors.surfaceRaised,
  },
  choiceOn: { backgroundColor: colors.surfaceSealed, borderColor: colors.surfaceSealed },
  choiceText: { ...text.caption, color: colors.ink, fontWeight: '600' },
  choiceTextOn: { color: colors.onSealed },
  ynRow: { flexDirection: 'row', alignItems: 'center', gap: sp.sm, paddingVertical: sp.sm },
  yn: {
    minWidth: 56,
    height: 36,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.hairline,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: sp.md,
  },
  ynYes: { backgroundColor: colors.surfaceSealed, borderColor: colors.surfaceSealed },
  ynNo: { backgroundColor: colors.hairline, borderColor: colors.hairline },
  ynText: { ...text.caption, color: colors.inkMuted, fontWeight: '600' },
  track: {
    height: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.hairline,
    overflow: 'hidden',
  },
  fill: { height: '100%', borderRadius: radius.pill },
  calHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: sp.md },
  calArrow: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: {
    width: `${100 / 7}%`,
    aspectRatio: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
  },
  cellChosen: { backgroundColor: colors.surfaceSealed },
});
