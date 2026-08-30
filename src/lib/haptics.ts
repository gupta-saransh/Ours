import { Platform } from 'react-native';
import * as Haptics from 'expo-haptics';

/** Selection tick: tab changes, segmented controls. Never on scroll or typing. */
export function tapHaptic() {
  if (Platform.OS === 'web') return;
  Haptics.selectionAsync().catch(() => {});
}

/** Success thud: submitting an answer, hearting, accepting a date, unsealing. */
export function successHaptic() {
  if (Platform.OS === 'web') return;
  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
}

/**
 * Thumb Kiss match: a small celebratory pulse, distinct from the plain
 * successHaptic thud because the moment itself is rarer. Native gets the same
 * feedback API everything else here uses; web is not a blanket no-op for this
 * one; the Vibration API works in Chrome/Android (this app already runs there
 * as a PWA) even though iOS Safari has never implemented it, so this quietly
 * does nothing on the platforms that can't.
 */
export function matchHaptic() {
  if (Platform.OS === 'web') {
    try {
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) navigator.vibrate([30, 50, 30, 50, 120]);
    } catch {}
    return;
  }
  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
}
