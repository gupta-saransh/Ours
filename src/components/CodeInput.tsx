import React from 'react';
import { Platform, StyleSheet, TextInput } from 'react-native';
import { colors, radius, sp, text } from '@/theme';

const WEB = Platform.OS === 'web';

/**
 * The four-digit secret code field.
 *
 * On web this must NOT be a password input. To a browser, a password field means
 * a login form, so iOS offered to fill in an email and a saved password over the
 * number pad. It is a plain numeric field whose digits are hidden by styling
 * instead, and `one-time-code` tells the browser it is nobody's saved login.
 */
export function CodeInput({
  value,
  onChange,
  autoFocus,
  label,
}: {
  value: string;
  onChange: (digits: string) => void;
  autoFocus?: boolean;
  label: string;
}) {
  return (
    <TextInput
      value={value}
      onChangeText={(t) => onChange(t.replace(/\D/g, '').slice(0, 4))}
      placeholder="••••"
      placeholderTextColor={colors.inkFaint}
      keyboardType="number-pad"
      secureTextEntry={!WEB}
      autoComplete="one-time-code"
      textContentType="oneTimeCode"
      autoCorrect={false}
      accessibilityLabel={label}
      autoFocus={autoFocus}
      style={styles.input}
    />
  );
}

const styles = StyleSheet.create({
  input: {
    ...text.title,
    color: colors.ink,
    textAlign: 'center',
    letterSpacing: 12,
    // Compensate for the trailing letter-spacing so four dots sit optically
    // centred rather than pushed left.
    paddingLeft: 12,
    paddingVertical: sp.md,
    borderWidth: 1,
    borderColor: colors.hairline,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceRaised,
    marginBottom: sp.base,
    ...(WEB ? ({ outlineStyle: 'none', WebkitTextSecurity: 'disc' } as any) : null),
  },
});
