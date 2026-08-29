/**
 * Generates the PWA / Apple touch icons as real PNG files, with no image
 * library dependency (sharp fails to install cleanly on some Windows setups).
 * A tiny hand-rolled PNG encoder draws the brand mark: the Ribbon bow in
 * oxblood on the parchment ground, with a gold knot. Re-run with
 * `npx tsx scripts/generate-icons.ts` if the brand colors or the mark change.
 * Output lands in public/icons + public/favicon.png so `expo export` copies
 * them into dist/ verbatim.
 *
 * THE CURVES ARE THE SAME ONES src/components/RibbonMark.tsx DRAWS, on the same
 * 24x24 grid. There is no shared renderer (one side is SVG, this side is raw
 * pixels), so the coordinates below are duplicated on purpose; change one and
 * you must change the other, or the app icon stops matching the wordmark.
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Brand colors (kept in sync with src/theme.ts by hand; placeholders are fine).
const PARCHMENT: [number, number, number] = [0xf4, 0xec, 0xdd];
const OXBLOOD: [number, number, number] = [0x7e, 0x38, 0x2c];
const GOLD: [number, number, number] = [0xb8, 0x86, 0x2f];

type Pt = { x: number; y: number };

/** One cubic bezier, sampled into points we can measure distance against. */
function cubic(p0: Pt, p1: Pt, p2: Pt, p3: Pt, steps: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    out.push({
      x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
      y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
    });
  }
  return out;
}

const P = (x: number, y: number): Pt => ({ x, y });

/**
 * The mark, as polylines on the 24x24 grid. Two loops crossing at the knot,
 * then two tails falling out of it. Mirrors RibbonMark.tsx's path data.
 */
const STROKES: Pt[][] = [
  // left loop: out from the knot, round, and back to it
  [
    ...cubic(P(12, 10), P(11.4, 5.4), P(2.6, 5.6), P(2.6, 10), 48),
    ...cubic(P(2.6, 10), P(2.6, 14.2), P(11.4, 14.4), P(12, 10), 48),
  ],
  // right loop: the mirror
  [
    ...cubic(P(12, 10), P(12.6, 5.4), P(21.4, 5.6), P(21.4, 10), 48),
    ...cubic(P(21.4, 10), P(21.4, 14.2), P(12.6, 14.4), P(12, 10), 48),
  ],
  cubic(P(10.9, 11.9), P(10.2, 15.2), P(8.6, 18.2), P(6.4, 21.2), 36),
  cubic(P(13.1, 11.9), P(13.8, 15.2), P(15.4, 18.2), P(17.6, 21.2), 36),
];

const STROKE_WIDTH = 1.9; // grid units, same as the SVG
const KNOT = P(12, 10);
const KNOT_R = 1.7;

/** Squared distance from a point to a line segment. */
function distSqToSegment(px: number, py: number, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq === 0 ? 0 : ((px - a.x) * dx + (py - a.y) * dy) / lenSq;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const cx = a.x + t * dx;
  const cy = a.y + t * dy;
  return (px - cx) * (px - cx) + (py - cy) * (py - cy);
}

/**
 * What colour a grid point is, or null for the background. Sampled per pixel
 * (with 2x2 supersampling by the caller) rather than filled by a scanline
 * rasteriser, which is far simpler and fast enough for five one-off icons.
 */
function markColorAt(gx: number, gy: number): [number, number, number] | null {
  const knotDx = gx - KNOT.x;
  const knotDy = gy - KNOT.y;
  if (knotDx * knotDx + knotDy * knotDy <= KNOT_R * KNOT_R) return GOLD;

  const half = STROKE_WIDTH / 2;
  const halfSq = half * half;
  for (const poly of STROKES) {
    for (let i = 1; i < poly.length; i++) {
      if (distSqToSegment(gx, gy, poly[i - 1], poly[i]) <= halfSq) return OXBLOOD;
    }
  }
  return null;
}

/** The mark scaled into a `size` px square, with a little breathing room. */
function pixelColor(px: number, py: number, size: number): [number, number, number] {
  // 2x2 supersample, then pick the majority: cheap antialiasing that keeps the
  // curve edges from looking like staircases at 48px.
  let ox = 0;
  let gold = 0;
  const inset = 0.11; // margin so the bow does not touch the icon edge
  for (const [sx, sy] of [
    [0.25, 0.25],
    [0.75, 0.25],
    [0.25, 0.75],
    [0.75, 0.75],
  ]) {
    const gx = (((px + sx) / size - inset) / (1 - 2 * inset)) * 24;
    const gy = (((py + sy) / size - inset) / (1 - 2 * inset)) * 24;
    const c = markColorAt(gx, gy);
    if (c === GOLD) gold++;
    else if (c === OXBLOOD) ox++;
  }
  if (gold >= 2) return GOLD;
  if (ox + gold >= 2) return OXBLOOD;
  return PARCHMENT;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(size: number): Buffer {
  // Raw RGBA scanlines, each prefixed with a 0 (no-filter) byte.
  const raw = Buffer.alloc(size * (size * 4 + 1));
  let o = 0;
  for (let y = 0; y < size; y++) {
    raw[o++] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b] = pixelColor(x, y, size);
      raw[o++] = r;
      raw[o++] = g;
      raw[o++] = b;
      raw[o++] = 0xff;
    }
  }

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const root = join(__dirname, '..');
const iconsDir = join(root, 'public', 'icons');
mkdirSync(iconsDir, { recursive: true });

for (const size of [152, 180, 192, 512]) {
  writeFileSync(join(iconsDir, `icon-${size}.png`), encodePng(size));
  console.log(`wrote public/icons/icon-${size}.png`);
}
writeFileSync(join(root, 'public', 'favicon.png'), encodePng(48));
console.log('wrote public/favicon.png');
