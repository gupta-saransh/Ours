import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { colors, font } from '@/theme';

/**
 * The Ribbon mark: a bow, drawn as one unbroken band.
 *
 * WHY A BOW. The name has to mean something, and the thing a ribbon does is
 * tie two ends together, which is the whole app in one shape. The two loops
 * are the two people, the knot is where they meet, and it is drawn as a SINGLE
 * continuous stroke rather than two touching shapes, because a ribbon you could
 * pull apart into halves would be the wrong idea entirely.
 *
 * The geometry is shared with scripts/generate-icons.ts, which rasterises the
 * same curves into the PWA icons. Change one, change the other, or the app
 * icon stops matching the wordmark.
 *
 * react-native-svg is already a dependency (lucide renders through it), so this
 * costs nothing new.
 */

/** The two loops: one path, crossing itself at the knot. */
const LOOPS =
  'M12 10 C 11.4 5.4, 2.6 5.6, 2.6 10 C 2.6 14.2, 11.4 14.4, 12 10 ' +
  'C 12.6 5.4, 21.4 5.6, 21.4 10 C 21.4 14.2, 12.6 14.4, 12 10 Z';
/** The tails, falling out of the knot. */
const TAIL_LEFT = 'M10.9 11.9 C 10.2 15.2, 8.6 18.2, 6.4 21.2';
const TAIL_RIGHT = 'M13.1 11.9 C 13.8 15.2, 15.4 18.2, 17.6 21.2';

export function RibbonMark({
  size = 28,
  color = colors.surfaceSealed,
  /** The knot dot. Gold by default, the app's own flourish colour. */
  knotColor = colors.accent,
}: {
  size?: number;
  color?: string;
  knotColor?: string;
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d={LOOPS} stroke={color} strokeWidth={1.9} strokeLinejoin="round" />
      <Path d={TAIL_LEFT} stroke={color} strokeWidth={1.9} strokeLinecap="round" />
      <Path d={TAIL_RIGHT} stroke={color} strokeWidth={1.9} strokeLinecap="round" />
      <Circle cx={12} cy={10} r={1.7} fill={knotColor} />
    </Svg>
  );
}

/**
 * Mark plus wordmark, the lockup used in the top nav and on the landing page.
 * Kept together so the spacing between them is defined once.
 */
export function RibbonWordmark({
  size = 26,
  color = colors.ink,
  markColor = colors.surfaceSealed,
}: {
  size?: number;
  color?: string;
  markColor?: string;
}) {
  return (
    <View style={styles.lockup}>
      <RibbonMark size={size * 1.15} color={markColor} />
      <Text style={[styles.word, { fontSize: size, color }]}>Ribbon</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  lockup: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  word: { fontFamily: font.display, letterSpacing: -0.3 },
});
