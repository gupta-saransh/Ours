import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useCoupleEvent } from '@/lib/realtime';
import { fromKg, type TargetCheck, type Unit } from '@/lib/duelMath';

/**
 * The app side of Weight Duel: the shape of GET /api/duel, one provider that
 * every duel tab reads from (so switching tabs never refetches), and the
 * scale-photo capture.
 */

export interface DuelDay {
  date: string;
  points: number;
  counted: boolean;
}

export interface RoundPlayer {
  total: number;
  effort: number;
  progress: number;
  counted: number;
  days: DuelDay[];
  journey: number | null;
  /** A weight, so null for a partner who keeps theirs private. */
  avgKg: number | null;
}

export interface DuelRound {
  index: number;
  start: string;
  end: string;
  final: boolean;
  winner: string | 'tie' | null;
  leader: string | 'tie' | null;
  players: Record<string, RoundPlayer>;
}

export interface MeView {
  userId: string;
  unit: Unit;
  startKg: number;
  targetKg: number;
  baselineKg: number;
  latestKg: number | null;
  shareWeight: boolean;
  journey: number | null;
  paceKg: number | null;
  check: TargetCheck;
}

/** Weights appear here only when the partner chose to share them. */
export interface PartnerView {
  userId: string;
  joined: boolean;
  unit?: Unit;
  shareWeight?: boolean;
  journey?: number | null;
  startKg?: number;
  targetKg?: number;
  baselineKg?: number;
  latestKg?: number | null;
}

export interface MyEntry {
  id: string;
  date: string;
  weightKg: number | null;
  hasPhoto: boolean;
  thumb: string | null;
  ate: boolean | null;
  moved: boolean | null;
  slept: boolean | null;
  intent: boolean | null;
  mood: number | null;
  note: string;
}

export interface PartnerEntry {
  id: string;
  date: string;
  hasPhoto: boolean;
  ate: boolean | null;
  moved: boolean | null;
  slept: boolean | null;
  intent: boolean | null;
  weightKg: number | null;
  thumb: string | null;
}

export interface PastDuel {
  id: string;
  startDate: string;
  endDate: string;
  result: { wins: Record<string, number>; ties: number; champion: string | 'tie' | null } | null;
}

export interface DuelState {
  today: string;
  challenge: {
    id: string;
    status: 'pending' | 'active' | 'ended';
    createdBy: string;
    startDate: string | null;
    endDate: string;
    weeksTotal: number | null;
  } | null;
  me: MeView | null;
  partner: PartnerView | null;
  rounds: DuelRound[];
  wins: Record<string, number>;
  ties: number;
  current: number | null;
  entries: { myToday: string; mine: MyEntry[]; partner: PartnerEntry[] } | null;
  past: PastDuel[];
}

interface DuelContextValue {
  state: DuelState | null;
  failed: boolean;
  refresh: () => Promise<void>;
  /** For the routes that answer with a fresh state (start, join, settings, end). */
  setState: (s: DuelState) => void;
}

const DuelContext = createContext<DuelContextValue>({
  state: null,
  failed: false,
  refresh: async () => {},
  setState: () => {},
});

export function DuelProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [state, setState] = useState<DuelState | null>(null);
  const [failed, setFailed] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const next = await api<DuelState>('/api/duel');
      setState(next);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Your partner weighed in, changed a setting, joined or ended it: refetch.
  // Your own changes already come back in the response that made them.
  useCoupleEvent('duel.updated', (data: { by?: string }) => {
    if (data?.by && data.by === user?.id) return;
    refresh();
  });

  return <DuelContext.Provider value={{ state, failed, refresh, setState }}>{children}</DuelContext.Provider>;
}

export function useDuel() {
  return useContext(DuelContext);
}

/* --------------------------------- helpers --------------------------------- */

/** "72.4 kg", in the viewer's own unit. */
export function formatKg(kg: number | null | undefined, unit: Unit): string {
  if (kg === null || kg === undefined || !Number.isFinite(kg)) return '–';
  return `${fromKg(kg, unit)} ${unit}`;
}

/** The device's zone, so the server knows which day "today" is for you. */
export function deviceTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Mon 12 Jan" from a YYYY-MM-DD, without ever touching a timestamp parser. */
export function shortDay(date: string, withWeekday = false): string {
  const [y, m, d] = date.split('-').map(Number);
  const base = `${d} ${MONTHS[m - 1]}`;
  if (!withWeekday) return base;
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${WEEKDAYS[dow]} ${base}`;
}

export interface ProofPhoto {
  /** ~1024px JPEG data URL: the proof itself, fetched only when someone opens it. */
  full: string;
  /** ~320px JPEG data URL: what the log and the board show. */
  thumb: string;
}

/**
 * Take (or pick) the scale photo and shrink it on the phone before it ever
 * leaves: the digits only need to stay legible, so a 1024px JPEG at 0.6 (about
 * 100 to 250 KB) proves as much as the 4 MB original would. Re-encoding also
 * drops the photo's EXIF block, location included. Same Expo pipeline chat and
 * dates already use, so it behaves the same on iOS, Android and web.
 *
 * Returns null when the person cancels; throws only on a real failure.
 */
export async function captureProof(source: 'camera' | 'library'): Promise<ProofPhoto | null> {
  if (source === 'camera') {
    const perm = await ImagePicker.requestCameraPermissionsAsync().catch(() => null);
    // Web grants through the file input itself, so a missing answer is not a no.
    if (perm && !perm.granted && perm.canAskAgain === false) throw new Error('camera-denied');
  }
  const result =
    source === 'camera'
      ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.9 })
      : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.9 });
  if (result.canceled || !result.assets?.[0]) return null;
  const asset = result.assets[0];

  const shrink = (width: number, compress: number) =>
    ImageManipulator.manipulateAsync(asset.uri, asset.width && asset.width > width ? [{ resize: { width } }] : [], {
      compress,
      format: ImageManipulator.SaveFormat.JPEG,
      base64: true,
    });

  let [full, thumb] = await Promise.all([shrink(1024, 0.6), shrink(320, 0.5)]);
  // A busy, high-detail shot can still come out large: one more, smaller pass
  // keeps it under the server's cap rather than failing the save.
  if ((full.base64?.length ?? 0) > 520_000) full = await shrink(860, 0.45);
  if (!full.base64 || !thumb.base64) throw new Error('compress-failed');
  return {
    full: `data:image/jpeg;base64,${full.base64}`,
    thumb: `data:image/jpeg;base64,${thumb.base64}`,
  };
}
