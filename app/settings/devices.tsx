import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { Monitor, Smartphone } from 'lucide-react-native';
import { useAuth } from '@/lib/auth';
import { api } from '@/lib/api';
import { formatDay, parseTimestamp } from '@/lib/format';
import {
  AppPressable,
  Card,
  ErrorState,
  FormError,
  PrimaryButton,
  Screen,
  SecondaryButton,
  SubScreenHeader,
} from '@/components/kit';
import { colors, sp, text } from '@/theme';

interface Device {
  id: string;
  device: string;
  place: string | null;
  created_at: string;
  last_seen_at: string;
  current: boolean;
}

function lastActive(d: Device): string {
  if (d.current) return 'Active now';
  const minutes = Math.floor((Date.now() - parseTimestamp(d.last_seen_at).getTime()) / 60_000);
  // "Last seen" is only written every ten minutes, so do not claim finer.
  if (minutes < 15) return 'Active in the last few minutes';
  if (minutes < 60) return 'Active in the last hour';
  if (minutes < 24 * 60) return `Active ${Math.floor(minutes / 60)}h ago`;
  return `Last active ${formatDay(d.last_seen_at)}`;
}

/** Everywhere this account is signed in, and a way to end any of it. */
export default function DevicesSettings() {
  const { status } = useAuth();
  const router = useRouter();
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Which sign-out is being confirmed: a device's id, or all the others.
  const [confirming, setConfirming] = useState<string | 'others' | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setDevices((await api<{ sessions: Device[] }>('/api/auth/sessions')).sessions);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    if (status === 'signedIn') void load();
  }, [status, load]);

  if (status === 'loading') return null;
  if (status !== 'signedIn') return <Redirect href="/welcome" />;

  const end = async (which: string | 'others') => {
    setBusy(true);
    setError(null);
    try {
      if (which === 'others') await api('/api/auth/sessions', { method: 'POST', body: { action: 'end-others' } });
      else await api(`/api/auth/sessions?id=${which}`, { method: 'DELETE' });
    } catch (err: any) {
      setError(err?.message ?? 'Something went wrong');
    }
    setConfirming(null);
    setBusy(false);
    await load();
  };

  const others = devices?.filter((d) => !d.current) ?? [];

  return (
    <Screen>
      <SubScreenHeader title="Signed-in devices" onBack={() => router.back()} />
      <ScrollView contentContainerStyle={styles.body}>
        <FormError message={error} />
        {failed ? (
          <ErrorState onRetry={load} />
        ) : devices ? (
          <>
            <Card>
              {devices.map((d, i) => {
                const Glyph = /^(Windows|Mac|Linux|Chromebook)/.test(d.device) ? Monitor : Smartphone;
                return (
                  <View key={d.id} style={[styles.row, i > 0 && styles.rowBorder]}>
                    <Glyph size={18} color={colors.inkMuted} strokeWidth={1.75} style={{ marginTop: 3 }} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={text.body}>{d.device}</Text>
                      <Text style={[text.caption, d.current && { color: colors.positive }]}>
                        {d.current ? 'This device' : lastActive(d)}
                      </Text>
                      <Text style={text.caption}>
                        {d.place ? `Near ${d.place}. ` : ''}Signed in {formatDay(d.created_at)}
                      </Text>
                      {confirming === d.id && (
                        <View style={styles.confirm}>
                          <PrimaryButton title="Sign it out" onPress={() => end(d.id)} loading={busy} />
                          <SecondaryButton title="Leave it" onPress={() => setConfirming(null)} style={{ marginTop: sp.sm }} />
                        </View>
                      )}
                    </View>
                    {!d.current && confirming !== d.id && (
                      <AppPressable onPress={() => setConfirming(d.id)}>
                        <Text style={styles.signOut}>Sign out</Text>
                      </AppPressable>
                    )}
                  </View>
                );
              })}
            </Card>
            <Text style={[text.caption, styles.help]}>
              See one you do not know? Sign it out, then change your password. Places are a rough guess from the
              network, so the wrong nearby city is normal. Only you can see this list.
            </Text>
            {others.length > 0 &&
              (confirming === 'others' ? (
                <Card>
                  <Text style={[text.body, { marginBottom: sp.base }]}>
                    Sign out everywhere except this device?
                  </Text>
                  <PrimaryButton title="Yes, sign them all out" onPress={() => end('others')} loading={busy} />
                  <SecondaryButton title="Never mind" onPress={() => setConfirming(null)} style={{ marginTop: sp.sm }} />
                </Card>
              ) : (
                <SecondaryButton title="Sign out everywhere else" onPress={() => setConfirming('others')} />
              ))}
          </>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { padding: sp.lg, paddingBottom: sp.huge, width: '100%', maxWidth: 620, alignSelf: 'center' },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: sp.md, paddingVertical: sp.md },
  rowBorder: { borderTopWidth: 1, borderTopColor: colors.hairline },
  signOut: { ...text.caption, color: colors.danger, fontWeight: '600', paddingVertical: sp.xs },
  confirm: { marginTop: sp.md },
  help: { marginTop: sp.md, marginBottom: sp.lg },
});
