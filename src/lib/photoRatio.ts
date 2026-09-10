/**
 * How wide a photo is allowed to be relative to its height, in the feed.
 *
 * WHY THIS EXISTS. Every memory photo used to render at a hardcoded 16:10, so
 * the feed cropped each picture to a letterbox regardless of its real shape.
 * Two things were wrong with that. It treated the photo as decoration sized to
 * fit the card, which is the inverse of how a feed should work (the photo IS
 * the post, and LinkedIn, Facebook and Instagram all let it keep its shape).
 * And in practice it cut the top off anything portrait, which is most photos of
 * people, in an app whose photos are almost entirely of two people.
 *
 * Nothing in the schema records a photo's dimensions, so the card takes them
 * from the decoded image and follows it. These bounds keep that from going
 * wrong at the extremes: an unclamped 9:16 phone screenshot would push
 * everything else off the page, and an unclamped panorama would render as an
 * unreadable slit. The limits are Instagram's, which are well-tested shapes for
 * exactly this problem.
 */

/** Tallest allowed: 4:5 portrait. */
export const PHOTO_MIN_RATIO = 0.8;

/** Widest allowed: 1.91:1, the standard wide crop. */
export const PHOTO_MAX_RATIO = 1.91;

/**
 * Held before the first frame decodes, so a card reserves roughly the right
 * space instead of collapsing to nothing and making the feed jump as photos
 * arrive. 4:3 is the most common photo shape and sits inside the bounds.
 */
export const PHOTO_FALLBACK_RATIO = 4 / 3;

/**
 * Clamp a measured width/height into the allowed range.
 *
 * Anything unusable (zero, negative, NaN, Infinity, a missing dimension) falls
 * back rather than propagating: a non-finite aspectRatio makes React Native lay
 * the image out at zero height, so the photo would silently vanish.
 */
export function clampPhotoRatio(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return PHOTO_FALLBACK_RATIO;
  return Math.min(PHOTO_MAX_RATIO, Math.max(PHOTO_MIN_RATIO, ratio));
}

/**
 * The same idea for the full viewer, with far looser bounds.
 *
 * The feed clamps hard because a card is one item in a column and a tall photo
 * there pushes everything else off the page. The viewer is the opposite: the
 * photo IS the screen, it scrolls, and cropping is exactly what someone
 * opening a photo does not want. So this only stops the genuinely unusable
 * extremes, a 3:1 panorama and a 1:2 tall strip, and otherwise shows the
 * picture at the shape it was taken.
 */
export const VIEWER_MIN_RATIO = 0.5;
export const VIEWER_MAX_RATIO = 3;

export function clampViewerRatio(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return PHOTO_FALLBACK_RATIO;
  return Math.min(VIEWER_MAX_RATIO, Math.max(VIEWER_MIN_RATIO, ratio));
}
