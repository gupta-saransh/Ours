import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import { X } from 'lucide-react-native';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { tapHaptic } from '@/lib/haptics';
import { Card, ErrorState, Skeleton, SubScreenHeader } from '@/components/kit';
import { colors, font, radius, sp, text } from '@/theme';
import { formatDay } from '@/lib/format';
import { PHOTO_FALLBACK_RATIO } from '@/lib/photoRatio';

/**
 * The Book. See PRD-the-book.md.
 *
 *   page = a day, chapter = a week, section = a month.
 *
 * THE BOOK NEVER BREAKS, and that governs every word on this screen. A quiet
 * week is a blank page, not a failure, so empty day cells are plain outlines
 * rather than anything red, the count is phrased as weeks with a page rather
 * than a streak at risk, and long dormant stretches collapse to one calm line
 * instead of rendering as hundreds of empty boxes.
 *
 * Nothing here is stored server-side: a page exists because content exists on
 * that day. Sections load lazily, one month at a time, so a couple with years
 * of history still opens this instantly.
 */

const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

interface Consistency {
  weeksWritten: number;
  runWeeks: number;
  thisWeekStart: string;
  thisWeekDays: string[];
  thisWeekWritten: string[];
  forgiving: boolean;
}

type IndexEntry =
  | { type: 'section'; month: string; writtenDays: number; items: number }
  | { type: 'quiet'; from: string; to: string; months: number };

interface SectionData {
  month: string;
  chapters: {
    start: string;
    cover: string | null;
    days: { date: string; inSection: boolean; items: number }[];
  }[];
}

interface PageData {
  date: string;
  memories: { id: string; author_id: string; thumb_data: string | null; has_photo: boolean; note: string }[];
  notes: { id: string; author_id: string; pinned: boolean; body: string }[];
  prompt: { text: string; answers: { author_id: string; text: string }[] } | null;
  wishes: { id: string; title: string }[];
  dates: { id: string; title: string; rating: number | null; reflection: string }[];
  milestones: { date: string; id: string; title: string; kind: string }[];
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function monthLabel(month: string): string {
  const y = month.slice(0, 4);
  const m = Number(month.slice(5, 7));
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

export default function BookScreen() {
  const { status, user, partner } = useAuth();
  const router = useRouter();
  const [index, setIndex] = useState<IndexEntry[] | null>(null);
  const [consistency, setConsistency] = useState<Consistency | null>(null);
  const [failed, setFailed] = useState(false);
  const [openMonth, setOpenMonth] = useState<string | null>(null);
  const [section, setSection] = useState<SectionData | null>(null);
  const [page, setPage] = useState<PageData | null>(null);
  const [pageLoading, setPageLoading] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    const d = await api<{ index: IndexEntry[]; consistency: Consistency; firstDay: string | null }>('/api/book');
    setIndex(d.index);
    setConsistency(d.consistency);
    // Open the newest section by default: the book should land you where you
    // are now, not at the beginning of a story you already know.
    const newest = [...d.index].reverse().find((e) => e.type === 'section');
    if (newest && newest.type === 'section') openSection(newest.month);
  }, []);

  useEffect(() => {
    load().catch(() => setFailed(true));
  }, [load]);

  const openSection = (month: string) => {
    setOpenMonth(month);
    setSection(null);
    api<SectionData>(`/api/book?month=${month}`)
      .then(setSection)
      .catch(() => setSection(null));
  };

  const toggleSection = (month: string) => {
    tapHaptic();
    if (openMonth === month) {
      setOpenMonth(null);
      setSection(null);
      return;
    }
    openSection(month);
  };

  const openPage = (date: string) => {
    tapHaptic();
    setPageLoading(true);
    setPage(null);
    api<PageData>(`/api/book?day=${date}`)
      .then(setPage)
      .catch(() => setPage(null))
      .finally(() => setPageLoading(false));
  };

  if (status === 'loading') return null;
  if (status !== 'signedIn') return <Redirect href="/welcome" />;

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'bottom']}>
      <SubScreenHeader title="Your book" onBack={() => router.back()} />
      <ScrollView contentContainerStyle={styles.body}>
        {failed && <ErrorState onRetry={() => load().catch(() => setFailed(true))} />}

        {!failed && !index && (
          <>
            <Skeleton height={110} />
            <View style={{ height: sp.lg }} />
            <Skeleton height={200} />
          </>
        )}

        {consistency && <ThisChapter consistency={consistency} onOpenPage={openPage} />}

        {index && index.length === 0 && (
          <Card style={{ marginTop: sp.lg }}>
            <Text style={styles.emptyLine}>Your book starts the moment you keep something.</Text>
            <Text style={[text.caption, { marginTop: sp.sm }]}>
              A photo, a note, a question you both answer. Every day you do becomes a page.
            </Text>
          </Card>
        )}

        {index?.map((entry) =>
          entry.type === 'quiet' ? (
            <View key={`q-${entry.from}`} style={styles.quiet}>
              <View style={styles.quietRule} />
              <Text style={styles.quietText}>
                {entry.months === 1 ? 'A quiet month' : `A quiet stretch, ${entry.months} months`}
              </Text>
              <View style={styles.quietRule} />
            </View>
          ) : (
            <View key={entry.month} style={styles.section}>
              <Pressable onPress={() => toggleSection(entry.month)} style={styles.sectionHeader}>
                <Text style={styles.sectionTitle}>{monthLabel(entry.month)}</Text>
                <Text style={text.caption}>
                  {entry.writtenDays} {entry.writtenDays === 1 ? 'page' : 'pages'}
                </Text>
              </Pressable>
              {openMonth === entry.month &&
                (section && section.month === entry.month ? (
                  <SectionBody section={section} onOpenPage={openPage} />
                ) : (
                  <Skeleton height={160} />
                ))}
            </View>
          )
        )}
      </ScrollView>

      <Modal visible={pageLoading || !!page} animationType="slide" onRequestClose={() => setPage(null)}>
        <SafeAreaView style={styles.pageScreen} edges={['top', 'bottom']}>
          <View style={styles.pageHeader}>
            <Pressable onPress={() => setPage(null)} hitSlop={10}>
              <X size={22} color={colors.ink} strokeWidth={1.75} />
            </Pressable>
          </View>
          {pageLoading || !page ? (
            <View style={styles.pageLoading}>
              <ActivityIndicator color={colors.accent} />
            </View>
          ) : (
            <PageBody page={page} myId={user?.id} partnerName={partner?.display_name} />
          )}
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

/**
 * This week, as seven slots.
 *
 * The empty slots are the whole mechanic: you can see the ones that are still
 * blank. Deliberately no warning colour and no "don't lose it" language, since
 * the run forgives a quiet week anyway and a keepsake should not nag.
 */
function ThisChapter({
  consistency,
  onOpenPage,
}: {
  consistency: Consistency;
  onOpenPage: (date: string) => void;
}) {
  const written = new Set(consistency.thisWeekWritten);
  const today = new Date().toISOString().slice(0, 10);
  return (
    <Card>
      <Text style={text.micro}>This chapter</Text>
      <View style={styles.weekRow}>
        {consistency.thisWeekDays.map((date, i) => {
          const has = written.has(date);
          const future = date > today;
          return (
            <Pressable
              key={date}
              disabled={!has}
              onPress={() => onOpenPage(date)}
              style={[styles.dayCell, has && styles.dayCellFull, future && styles.dayCellFuture]}
            >
              <Text style={[styles.dayCellDow, has && styles.dayCellDowFull]}>{WEEKDAYS[i]}</Text>
              <Text style={[styles.dayCellNum, has && styles.dayCellNumFull]}>{Number(date.slice(8))}</Text>
            </Pressable>
          );
        })}
      </View>
      <Text style={styles.runLine}>
        {consistency.runWeeks === 0
          ? 'Keep one small thing and this week becomes a page.'
          : consistency.runWeeks === 1
            ? 'One week with a page in it.'
            : `${consistency.runWeeks} weeks in a row with a page.`}
      </Text>
      {consistency.forgiving && (
        <Text style={[text.caption, { marginTop: sp.xs }]}>
          One quiet week is already forgiven. Your book keeps going.
        </Text>
      )}
    </Card>
  );
}

function SectionBody({
  section,
  onOpenPage,
}: {
  section: SectionData;
  onOpenPage: (date: string) => void;
}) {
  const cover = section.chapters.find((c) => c.cover)?.cover ?? null;
  const today = new Date().toISOString().slice(0, 10);
  return (
    <Card style={styles.sectionCard}>
      {cover && <Image source={{ uri: cover }} style={styles.sectionCover} contentFit="cover" />}
      {section.chapters.map((chapter) => (
        <View key={chapter.start} style={styles.weekRow}>
          {chapter.days.map((d, i) => {
            const has = d.items > 0 && d.inSection;
            const future = d.date > today;
            return (
              <Pressable
                key={d.date}
                disabled={!has}
                onPress={() => onOpenPage(d.date)}
                style={[
                  styles.dayCell,
                  !d.inSection && styles.dayCellOutside,
                  has && styles.dayCellFull,
                  future && d.inSection && styles.dayCellFuture,
                ]}
              >
                <Text style={[styles.dayCellDow, has && styles.dayCellDowFull]}>{WEEKDAYS[i]}</Text>
                <Text style={[styles.dayCellNum, has && styles.dayCellNumFull]}>
                  {Number(d.date.slice(8))}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ))}
    </Card>
  );
}

/** One day, read as a page. */
function PageBody({
  page,
  myId,
  partnerName,
}: {
  page: PageData;
  myId?: string;
  partnerName?: string;
}) {
  const who = (id: string) => (id === myId ? 'You' : partnerName ?? 'Them');
  const empty =
    page.memories.length === 0 &&
    page.notes.length === 0 &&
    !page.prompt &&
    page.wishes.length === 0 &&
    page.dates.length === 0 &&
    page.milestones.length === 0;

  return (
    <ScrollView contentContainerStyle={styles.pageBody}>
      <Text style={styles.pageDate}>{formatDay(page.date)}</Text>

      {page.milestones.map((m) => (
        <Text key={m.id} style={styles.marker}>
          {m.title}
        </Text>
      ))}

      {empty && <Text style={styles.emptyLine}>Nothing was kept on this day.</Text>}

      {page.memories.map((m) => (
        <View key={m.id} style={styles.pageBlock}>
          {m.thumb_data && (
            <Image source={{ uri: m.thumb_data }} style={styles.pagePhoto} contentFit="cover" />
          )}
          {!!m.note && <Text style={styles.pageProse}>{m.note}</Text>}
          <Text style={text.caption}>{who(m.author_id)}</Text>
        </View>
      ))}

      {page.notes.map((n) => (
        <View key={n.id} style={styles.pageBlock}>
          <Text style={styles.pageProse}>{n.body}</Text>
          <Text style={text.caption}>{who(n.author_id)}</Text>
        </View>
      ))}

      {page.prompt && (
        <View style={styles.pageBlock}>
          <Text style={styles.pageQuestion}>{page.prompt.text}</Text>
          {page.prompt.answers.map((a, i) => (
            <View key={i} style={{ marginTop: sp.sm }}>
              <Text style={text.micro}>{who(a.author_id)}</Text>
              <Text style={styles.pageProse}>{a.text}</Text>
            </View>
          ))}
        </View>
      )}

      {page.dates.map((d) => (
        <View key={d.id} style={styles.pageBlock}>
          <Text style={styles.pageProse}>{d.title}</Text>
          {d.rating ? <Text style={styles.marker}>{'♥︎'.repeat(d.rating)}</Text> : null}
          {!!d.reflection && <Text style={styles.pageProse}>{d.reflection}</Text>}
        </View>
      ))}

      {page.wishes.map((w) => (
        <Text key={w.id} style={styles.marker}>
          {w.title}, come true
        </Text>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  body: { padding: sp.lg, paddingBottom: sp.huge, width: '100%', maxWidth: 620, alignSelf: 'center' },

  section: { marginTop: sp.xl },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    marginBottom: sp.sm,
  },
  sectionTitle: { ...text.subtitle, fontFamily: font.display },
  sectionCard: { padding: sp.md },
  sectionCover: {
    alignSelf: 'stretch',
    marginHorizontal: -sp.md,
    marginTop: -sp.md,
    marginBottom: sp.md,
    aspectRatio: PHOTO_FALLBACK_RATIO,
    borderTopLeftRadius: radius.md,
    borderTopRightRadius: radius.md,
    backgroundColor: colors.blushSoft,
  },

  weekRow: { flexDirection: 'row', gap: sp.xs, marginTop: sp.xs },
  dayCell: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: sp.sm,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  // A day with a page. Filled, never a tick or a flame: this is a book.
  dayCellFull: { backgroundColor: colors.surfaceSealed, borderColor: colors.surfaceSealed },
  // Days from the neighbouring month, kept so a chapter is always seven days.
  dayCellOutside: { opacity: 0.35 },
  // Not here yet. Quiet, never a warning.
  dayCellFuture: { opacity: 0.5 },
  dayCellDow: { ...text.micro, color: colors.inkFaint },
  dayCellDowFull: { color: colors.onSealed, opacity: 0.7 },
  dayCellNum: { ...text.caption, color: colors.inkMuted },
  dayCellNumFull: { color: colors.onSealed, fontWeight: '600' },

  runLine: { ...text.body, marginTop: sp.md },

  quiet: { flexDirection: 'row', alignItems: 'center', gap: sp.md, marginTop: sp.xl },
  quietRule: { flex: 1, height: 1, backgroundColor: colors.hairline },
  quietText: { ...text.caption, color: colors.inkFaint },

  emptyLine: { ...text.bodySerif, fontStyle: 'italic' },

  pageScreen: { flex: 1, backgroundColor: colors.surface },
  pageHeader: { paddingHorizontal: sp.lg, paddingVertical: sp.md, alignItems: 'flex-end' },
  pageLoading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  pageBody: { padding: sp.lg, paddingBottom: sp.huge, width: '100%', maxWidth: 620, alignSelf: 'center' },
  pageDate: { ...text.title, fontFamily: font.display, marginBottom: sp.lg },
  pageBlock: { marginBottom: sp.xl },
  pagePhoto: {
    width: '100%',
    aspectRatio: PHOTO_FALLBACK_RATIO,
    borderRadius: radius.sm,
    marginBottom: sp.sm,
    backgroundColor: colors.blushSoft,
  },
  pageProse: { ...text.bodySerif, marginBottom: sp.xs },
  pageQuestion: { ...text.bodySerif, fontStyle: 'italic', color: colors.inkMuted },
  marker: { ...text.caption, color: colors.accent, marginBottom: sp.sm },
});
