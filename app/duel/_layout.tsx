import React from 'react';
import { View } from 'react-native';
import { Redirect, Tabs } from 'expo-router';
import { LineChart, Scale, SlidersHorizontal, Swords } from 'lucide-react-native';
import { useAuth } from '@/lib/auth';
import { DuelProvider, useDuel } from '@/lib/duel';
import { tapHaptic } from '@/lib/haptics';
import { useSafeBottom } from '@/lib/safeArea';
import { ErrorState, Screen, Skeleton } from '@/components/kit';
import { DuelHeader } from '@/components/duel/DuelKit';
import { DuelLobby } from '@/components/duel/DuelLobby';
import { colors, sp, text } from '@/theme';

/**
 * Weight Duel is its own little world inside Ribbon, with its own tab bar
 * (Today, Duel, Insights, Setup), reached from Explore > Challenges or Home's
 * pill. Everything below reads ONE DuelProvider, so switching tabs never
 * refetches.
 *
 * backBehavior "none": back (the header chevron, or Android's back button)
 * leaves the duel in one step and returns you to Ribbon, instead of walking
 * back through the tabs you happened to tap.
 *
 * Until both of you have joined there is nothing to log or compare, so the
 * layout shows the lobby (start / join / waiting) in place of the tabs.
 */

const TAB_BAR_CONTENT_HEIGHT = 58;

export default function DuelLayout() {
  const { status } = useAuth();
  if (status === 'loading') return null;
  if (status === 'signedOut') return <Redirect href="/welcome" />;
  return (
    <DuelProvider>
      <DuelGate />
    </DuelProvider>
  );
}

function DuelGate() {
  const { state, failed, refresh } = useDuel();
  const safeBottom = useSafeBottom();

  if (!state) {
    return (
      <Screen>
        <DuelHeader />
        {failed ? (
          <ErrorState onRetry={refresh} />
        ) : (
          <View style={{ padding: sp.lg, gap: sp.lg, width: '100%', maxWidth: 620, alignSelf: 'center' }}>
            <Skeleton height={120} />
            <Skeleton height={220} />
          </View>
        )}
      </Screen>
    );
  }

  if (state.challenge?.status !== 'active' || !state.me) return <DuelLobby />;

  const icon =
    (Glyph: typeof Scale) =>
    ({ focused }: { focused: boolean }) => (
      <Glyph size={22} strokeWidth={1.75} color={focused ? colors.surfaceSealed : colors.inkMuted} />
    );

  return (
    <Tabs
      backBehavior="none"
      screenListeners={{ tabPress: () => tapHaptic() }}
      screenOptions={{
        headerShown: false,
        tabBarStyle: {
          backgroundColor: colors.surface,
          borderTopColor: colors.hairline,
          borderTopWidth: 1,
          height: TAB_BAR_CONTENT_HEIGHT + safeBottom,
          paddingBottom: safeBottom,
          paddingTop: 6,
        },
        tabBarActiveTintColor: colors.surfaceSealed,
        tabBarInactiveTintColor: colors.inkMuted,
        tabBarLabelStyle: { ...text.micro, textTransform: 'none', lineHeight: 14 },
        tabBarAllowFontScaling: false,
        sceneStyle: { backgroundColor: colors.surface },
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'Today', tabBarIcon: icon(Scale) }} />
      <Tabs.Screen name="board" options={{ title: 'Duel', tabBarIcon: icon(Swords) }} />
      <Tabs.Screen name="insights" options={{ title: 'Insights', tabBarIcon: icon(LineChart) }} />
      <Tabs.Screen name="setup" options={{ title: 'Setup', tabBarIcon: icon(SlidersHorizontal) }} />
    </Tabs>
  );
}
