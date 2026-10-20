import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { usePathname, useRouter } from 'expo-router';
import { BellButton, ChallengesButton, NudgeButton, SettingsButton } from './HeaderActions';
import { RibbonWordmark } from './RibbonMark';
import { colors, font, sp, text } from '@/theme';

// Mirrors the bottom tab bar exactly: To-dos, Dates and Wishes are pills
// inside Plans now, not destinations of their own.
const LINKS = [
  { href: '/', label: 'Home' },
  { href: '/timeline', label: 'Timeline' },
  { href: '/plans', label: 'Plans' },
  { href: '/explore', label: 'Explore' },
] as const;

/** Top navigation bar, shown on wide (web) layouts instead of bottom tabs. */
export function TopNav() {
  const pathname = usePathname();
  const router = useRouter();

  return (
    <View style={styles.bar}>
      <View style={styles.inner}>
        <Pressable onPress={() => router.push('/')}>
          <RibbonWordmark size={22} />
        </Pressable>
        <View style={styles.links}>
          {LINKS.map((link) => {
            const active = pathname === link.href;
            return (
              <Pressable key={link.href} onPress={() => router.push(link.href)} style={styles.link}>
                <Text style={[styles.linkText, active && styles.linkActive]}>{link.label}</Text>
                <View style={[styles.underline, active && { backgroundColor: colors.accent }]} />
              </Pressable>
            );
          })}
        </View>
        <View style={styles.actions}>
          <BellButton />
          <SettingsButton />
          <NudgeButton />
          <ChallengesButton />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
  },
  inner: {
    width: '100%',
    maxWidth: 1080,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: sp.xl,
    height: 64,
  },
  wordmark: {
    fontFamily: font.display,
    fontSize: 24,
    color: colors.ink,
  },
  links: { flexDirection: 'row', gap: sp.sm },
  link: { paddingHorizontal: sp.md, paddingVertical: sp.sm, alignItems: 'center' },
  linkText: { ...text.body, color: colors.inkMuted, fontWeight: '500' },
  linkActive: { color: colors.ink, fontWeight: '600' },
  underline: {
    height: 2,
    width: 20,
    marginTop: sp.xs,
    borderRadius: 1,
    backgroundColor: 'transparent',
  },
  actions: { flexDirection: 'row', alignItems: 'center', gap: sp.md },
});
