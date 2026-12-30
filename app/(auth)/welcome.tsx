import React from 'react';
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { useAuth } from '@/lib/auth';
import Svg, { Circle, Path } from 'react-native-svg';
import { Lock } from 'lucide-react-native';
import { Card, PrimaryButton, Screen, SecondaryButton } from '@/components/kit';
import { RibbonMark, RibbonWordmark } from '@/components/RibbonMark';
import { colors, font, sp, text } from '@/theme';

const FEATURES = [
  {
    glyph: '✧',
    title: 'A calendar of you two',
    line: 'Tap any day and keep a photo and a few lines. Days you have lived together fill up with hearts.',
  },
  {
    glyph: '♥︎',
    title: 'Notes that arrive instantly',
    line: 'Leave a note on your shared wall and it lands on their screen the moment you send it. Seal one as a time capsule for a future day.',
  },
  {
    glyph: '◷',
    title: 'Days counted, dates kept',
    line: 'A running count of your days together, a daily question you both answer, countdowns, and a little list of things you still want to do.',
  },
];

/**
 * The tie: two ends drawn into one knot.
 *
 * The whole page hangs off the name, so the name is shown rather than
 * explained. Two dots at the outer edges (the two people), one band running
 * between them, and a gold knot where they meet. The through-line is
 * deliberately ONE continuous path from end to end: a ribbon drawn as two
 * halves that merely touch would say the opposite of what the app is for.
 */
function RibbonTie() {
  return (
    <View style={styles.tieWrap} pointerEvents="none">
      <Svg width="100%" height={110} viewBox="0 0 400 100" fill="none" preserveAspectRatio="xMidYMid meet">
        {/* the single band, end to end, dipping through the knot */}
        <Path
          d="M18 50 C 70 50, 96 20, 130 32 C 168 45, 176 50, 200 50 C 224 50, 232 45, 270 32 C 304 20, 330 50, 382 50"
          stroke={colors.surfaceSealed}
          strokeWidth={3}
          strokeLinecap="round"
        />
        {/* the two loops of the bow, folded back under the knot */}
        <Path
          d="M130 32 C 96 44, 80 64, 110 76 C 140 88, 178 62, 200 50"
          stroke={colors.surfaceSealed}
          strokeWidth={3}
          strokeLinecap="round"
          opacity={0.5}
        />
        <Path
          d="M270 32 C 304 44, 320 64, 290 76 C 260 88, 222 62, 200 50"
          stroke={colors.surfaceSealed}
          strokeWidth={3}
          strokeLinecap="round"
          opacity={0.5}
        />
        <Circle cx={18} cy={50} r={7} fill={colors.surfaceSealed} />
        <Circle cx={382} cy={50} r={7} fill={colors.surfaceSealed} />
        <Circle cx={200} cy={50} r={9} fill={colors.accent} />
      </Svg>
    </View>
  );
}

/** The public landing page: what Ribbon is, then sign in or start. */
export default function Welcome() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const wide = width >= 760;
  const { signedOutReason } = useAuth();

  // They have an account and did not choose to leave it: straight to signing
  // back in (which says why), not to the page that explains what Ribbon is.
  if (signedOutReason) return <Redirect href="/sign-in" />;

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.body}>
        <View style={styles.nav}>
          <RibbonWordmark size={24} />
          <SecondaryButton title="Sign in" onPress={() => router.push('/sign-in')} style={styles.navButton} />
        </View>

        <View style={styles.hero}>
          <RibbonMark size={wide ? 84 : 68} />
          <Text style={styles.heroKicker}>For you and your favorite person</Text>
          <Text style={[styles.heroTitle, wide && { fontSize: 58, lineHeight: 64 }]}>
            Two ends,{'\n'}one ribbon
          </Text>
          <Text style={styles.heroLine}>
            Ribbon is a private space for you and your person. No feed, no followers, no audience.
            Just your memories, your notes, your days counted.
          </Text>
          <View style={[styles.heroActions, wide && { flexDirection: 'row', gap: sp.md }]}>
            <PrimaryButton title="Start your space" onPress={() => router.push('/sign-up')} style={wide ? { minWidth: 220 } : undefined} />
            {!wide && (
              <SecondaryButton title="I already have one" onPress={() => router.push('/sign-in')} style={{ marginTop: sp.md }} />
            )}
          </View>
          <View style={styles.lockLine}>
            <Lock size={13} color={colors.inkMuted} strokeWidth={1.75} />
            <Text style={text.caption}>Everything you write is encrypted at rest. Your story stays yours.</Text>
          </View>
        </View>

        <RibbonTie />
        <Text style={styles.tieCaption}>
          One ribbon, tied in the middle. Everything you keep lives on it.
        </Text>

        <View style={[styles.features, wide && styles.featuresWide]}>
          {FEATURES.map((f) => (
            <Card key={f.title} style={wide ? { flex: 1 } : undefined}>
              <Text style={styles.featureGlyph}>{f.glyph}</Text>
              <Text style={[text.title, { marginBottom: sp.sm }]}>{f.title}</Text>
              <Text style={[text.body, { color: colors.inkMuted }]}>{f.line}</Text>
            </Card>
          ))}
        </View>

        <View style={styles.closing}>
          <Text style={styles.closingLine}>
            You do not need a partner to begin. Start alone, add your memories, and share your invite
            code whenever you are ready. The other end of the ribbon can be picked up any time.
          </Text>
          <PrimaryButton title="Create your account" onPress={() => router.push('/sign-up')} style={{ alignSelf: 'center', minWidth: 260 }} />
        </View>

        <Text style={styles.footer}>Ribbon · theribbonapp.com</Text>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: {
    paddingHorizontal: sp.xl,
    paddingBottom: sp.xxxl,
    width: '100%',
    maxWidth: 1040,
    alignSelf: 'center',
  },
  nav: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: sp.base,
  },
  navButton: { height: 40, paddingHorizontal: sp.lg },
  hero: {
    alignItems: 'center',
    paddingTop: sp.xxl,
    paddingBottom: sp.huge,
  },
  heroKicker: {
    ...text.section,
    marginTop: sp.lg,
    marginBottom: sp.base,
  },
  heroTitle: {
    fontFamily: font.display,
    fontSize: 40,
    lineHeight: 48,
    color: colors.ink,
    textAlign: 'center',
    letterSpacing: -0.5,
  },
  heroLine: {
    ...text.bodySerif,
    fontSize: 18,
    lineHeight: 28,
    color: colors.inkMuted,
    textAlign: 'center',
    maxWidth: 560,
    marginTop: sp.lg,
    marginBottom: sp.xxl,
  },
  heroActions: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    alignItems: 'stretch',
    justifyContent: 'center',
  },
  lockLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.sm,
    marginTop: sp.lg,
  },
  tieWrap: { width: '100%', alignItems: 'center', maxWidth: 620, alignSelf: 'center' },
  tieCaption: {
    ...text.bodySerif,
    fontStyle: 'italic',
    color: colors.inkMuted,
    textAlign: 'center',
    marginTop: sp.md,
  },
  features: { gap: sp.lg, paddingVertical: sp.xl },
  featuresWide: { flexDirection: 'row', gap: sp.lg },
  featureGlyph: { fontSize: 24, color: colors.surfaceSealed, marginBottom: sp.md },
  closing: {
    alignItems: 'center',
    paddingVertical: sp.xxxl,
    gap: sp.xl,
  },
  closingLine: {
    ...text.bodySerif,
    fontStyle: 'italic',
    fontSize: 18,
    lineHeight: 28,
    color: colors.inkMuted,
    textAlign: 'center',
    maxWidth: 540,
  },
  footer: {
    ...text.caption,
    textAlign: 'center',
    paddingTop: sp.lg,
  },
});
