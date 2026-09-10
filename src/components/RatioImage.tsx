import React, { useState } from 'react';
import { ActivityIndicator, StyleProp, StyleSheet, View, ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import { clampPhotoRatio, PHOTO_FALLBACK_RATIO } from '@/lib/photoRatio';
import { logEvent } from '@/lib/log';
import { colors } from '@/theme';

/**
 * A photo that takes its own shape, and actually renders on Android.
 *
 * WHY THIS EXISTS, because it looks like pointless indirection until you know.
 *
 * `<Image style={{ width: '100%', aspectRatio: r }} />` is the obvious way to
 * write this and it renders NOTHING on the Android New Architecture build
 * (`newArchEnabled: true`): the view lays out and paints its background, so you
 * get a plain coloured rectangle where the photo should be. It works perfectly
 * on web, which is why it shipped twice.
 *
 * The evidence for the fix came from inside this codebase rather than from
 * guessing: chat photos DO render on the same device, and the one thing they do
 * differently is pass expo-image an explicit pixel width and height
 * (`bubbleImageSize`) instead of a percentage plus a ratio. So that is what this
 * does. A plain View owns the ratio (Views lay out percentages and aspectRatio
 * correctly), `onLayout` reports what that came to in real pixels, and the image
 * is handed those numbers.
 *
 * Rules for anything that renders a photo:
 *   - never give expo-image a percentage width or a bare aspectRatio
 *   - never give expo-image a partial border radius (top corners only); Android
 *     skips drawing the bitmap under one. Round a wrapper instead.
 *   - pass `recyclingKey` in a list, or a recycled row can show blank.
 */
export function RatioImage({
  uri,
  ratio,
  clamp = clampPhotoRatio,
  onRatio,
  recyclingKey,
  contentFit = 'cover',
  style,
  event,
}: {
  uri: string | null;
  /** Known shape. Omit and it is measured from the image as it decodes. */
  ratio?: number | null;
  /**
   * Bounds for a measured shape. The feed's default keeps a tall photo from
   * taking over the column; the viewer passes `clampViewerRatio` instead, since
   * cropping is exactly what someone opening a photo does not want.
   */
  clamp?: (ratio: number) => number;
  /** Called with the clamped shape, for callers that want to remember it. */
  onRatio?: (ratio: number) => void;
  recyclingKey?: string;
  contentFit?: 'cover' | 'contain';
  style?: StyleProp<ViewStyle>;
  /** Names this surface in the failure log, e.g. 'timeline'. */
  event?: string;
}) {
  const [measured, setMeasured] = useState<number | null>(null);
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);
  const shape = ratio ?? measured ?? PHOTO_FALLBACK_RATIO;

  return (
    <View
      style={[style, { aspectRatio: shape }]}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        if (!width || !height) return;
        // Only on a real change, or setState here would loop with the relayout
        // it causes.
        setBox((prev) =>
          prev && Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
            ? prev
            : { width, height }
        );
      }}
    >
      {uri && box ? (
        <Image
          source={{ uri }}
          style={{ width: box.width, height: box.height }}
          contentFit={contentFit}
          recyclingKey={recyclingKey}
          onLoad={(e) => {
            const { width, height } = e.source ?? {};
            if (!width || !height) return;
            const r = clamp(width / height);
            setMeasured(r);
            onRatio?.(r);
          }}
          // If a photo ever fails to decode again, the next run says so from
          // the device instead of leaving us guessing at a blank rectangle.
          // Ids and reasons only, never content (see the privacy rule).
          onError={(err) => {
            logEvent('image.render_failed', {
              surface: event ?? 'unknown',
              id: recyclingKey ?? null,
              reason: String(err?.error ?? 'unknown').slice(0, 120),
            });
          }}
        />
      ) : (
        <View style={styles.loading}>
          <ActivityIndicator size="small" color={colors.accent} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  loading: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
});
