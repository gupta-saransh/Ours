import { describe, expect, it } from 'vitest';
import {
  clampPhotoRatio,
  clampViewerRatio,
  PHOTO_FALLBACK_RATIO,
  PHOTO_MAX_RATIO,
  PHOTO_MIN_RATIO,
  VIEWER_MAX_RATIO,
  VIEWER_MIN_RATIO,
} from './photoRatio';

describe('clampPhotoRatio', () => {
  it('leaves an ordinary photo shape alone', () => {
    expect(clampPhotoRatio(4 / 3)).toBeCloseTo(4 / 3);
    expect(clampPhotoRatio(1)).toBe(1);
    expect(clampPhotoRatio(3 / 4)).toBeCloseTo(PHOTO_MIN_RATIO); // 0.75 is just past the cap
  });

  it('stops a tall screenshot from taking over the feed', () => {
    expect(clampPhotoRatio(9 / 16)).toBe(PHOTO_MIN_RATIO);
  });

  it('stops a panorama from rendering as a slit', () => {
    expect(clampPhotoRatio(4)).toBe(PHOTO_MAX_RATIO);
  });

  it('falls back rather than returning a non-finite ratio', () => {
    // A non-finite aspectRatio lays out at zero height, so the photo would
    // silently disappear. This is the case that actually matters.
    for (const bad of [0, -1, NaN, Infinity, -Infinity]) {
      expect(clampPhotoRatio(bad)).toBe(PHOTO_FALLBACK_RATIO);
    }
  });

  it('keeps the fallback inside its own bounds', () => {
    expect(PHOTO_FALLBACK_RATIO).toBeGreaterThanOrEqual(PHOTO_MIN_RATIO);
    expect(PHOTO_FALLBACK_RATIO).toBeLessThanOrEqual(PHOTO_MAX_RATIO);
  });
});

describe('clampViewerRatio', () => {
  it('shows an ordinary portrait photo at its real shape', () => {
    // The point of the viewer: 3:4 is cropped in the feed and must NOT be here.
    expect(clampViewerRatio(3 / 4)).toBeCloseTo(0.75);
    expect(clampViewerRatio(9 / 16)).toBeCloseTo(0.5625);
  });

  it('is looser than the feed in both directions', () => {
    expect(VIEWER_MIN_RATIO).toBeLessThan(PHOTO_MIN_RATIO);
    expect(VIEWER_MAX_RATIO).toBeGreaterThan(PHOTO_MAX_RATIO);
  });

  it('still stops the unusable extremes', () => {
    expect(clampViewerRatio(0.2)).toBe(VIEWER_MIN_RATIO);
    expect(clampViewerRatio(8)).toBe(VIEWER_MAX_RATIO);
  });

  it('falls back rather than returning a non-finite ratio', () => {
    for (const bad of [0, -1, NaN, Infinity, -Infinity]) {
      expect(clampViewerRatio(bad)).toBe(PHOTO_FALLBACK_RATIO);
    }
  });
});
