import jpeg from 'jpeg-js';

/**
 * Pure-JS image pipeline (jpeg-js + a small area-average resampler), so the
 * add-on image needs no native modules on amd64 or aarch64 (musl).
 *
 * - JPEG in: decoded, EXIF orientation applied, downscaled to the requested
 *   long edge, re-encoded as baseline JPEG. A JPEG that already fits and has
 *   no orientation flag is passed through untouched.
 * - PNG / WebP / GIF in: passed through unchanged (no decoder here); these
 *   are rare in shared albums, whose derivatives are JPEG.
 * - Anything else (HEIC, unknown): rejected with ImageError, and the route
 *   answers 415. Shared album derivatives are JPEG, so in practice this
 *   only affects odd uploads.
 */

export type PhotoSize = 'full' | 'thumb' | 'blur';

export const SIZE_EDGE: Record<PhotoSize, number> = { full: 1280, thumb: 320, blur: 48 };
const QUALITY: Record<PhotoSize, number> = { full: 82, thumb: 74, blur: 70 };

export class ImageError extends Error {}

export interface ProcessedImage {
  contentType: string;
  body: Buffer;
  w: number;
  h: number;
}

export function sniffType(b: Uint8Array): 'jpeg' | 'png' | 'gif' | 'webp' | 'heic' | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'gif';
  if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return 'webp';
  if (b.length >= 12 && ascii(b, 4, 4) === 'ftyp' && /^(heic|heix|hevc|mif1|msf1|heim|heis|avif)$/.test(ascii(b, 8, 4))) {
    return 'heic';
  }
  return null;
}

function ascii(b: Uint8Array, off: number, len: number): string {
  let s = '';
  for (let i = off; i < off + len && i < b.length; i++) s += String.fromCharCode(b[i]!);
  return s;
}

/** EXIF orientation (1–8) from a JPEG's APP1 segment; 1 when absent or unreadable. */
export function jpegOrientation(b: Uint8Array): number {
  if (sniffType(b) !== 'jpeg') return 1;
  let p = 2;
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) return 1;
    const marker = b[p + 1]!;
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      p += 2;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) return 1; // start of scan: no more metadata
    const len = (b[p + 2]! << 8) | b[p + 3]!;
    if (len < 2) return 1;
    if (marker === 0xe1 && ascii(b, p + 4, 6) === 'Exif\0\0') return exifOrientation(b, p + 10, p + 2 + len);
    p += 2 + len;
  }
  return 1;
}

function exifOrientation(b: Uint8Array, tiff: number, end: number): number {
  const le = ascii(b, tiff, 2) === 'II';
  if (!le && ascii(b, tiff, 2) !== 'MM') return 1;
  const u16 = (o: number) => (o + 2 > end ? -1 : le ? b[o]! | (b[o + 1]! << 8) : (b[o]! << 8) | b[o + 1]!);
  const u32 = (o: number) =>
    o + 4 > end
      ? -1
      : le
        ? (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0
        : ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0;
  const ifd = u32(tiff + 4);
  if (ifd < 0) return 1;
  const count = u16(tiff + ifd);
  if (count < 0 || count > 512) return 1;
  for (let i = 0; i < count; i++) {
    const e = tiff + ifd + 2 + i * 12;
    if (u16(e) === 0x0112) {
      const v = u16(e + 8);
      return v >= 1 && v <= 8 ? v : 1;
    }
  }
  return 1;
}

/** Output size for a long edge of at most `maxEdge` (never upscales). */
export function fitSize(w: number, h: number, maxEdge: number): { w: number; h: number } {
  const long = Math.max(w, h);
  if (long <= maxEdge) return { w, h };
  const s = maxEdge / long;
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}

interface Taps {
  start: Int32Array;
  len: Int32Array;
  w: Float32Array;
  stride: number;
}

/** Area-average (box) weights mapping `src` samples onto `dst` (dst <= src). */
function taps(src: number, dst: number): Taps {
  const scale = src / dst;
  const stride = Math.ceil(scale) + 2;
  const start = new Int32Array(dst);
  const len = new Int32Array(dst);
  const w = new Float32Array(dst * stride);
  for (let d = 0; d < dst; d++) {
    const s0 = d * scale;
    const s1 = Math.min(src, (d + 1) * scale);
    const i0 = Math.floor(s0);
    const i1 = Math.min(src, Math.ceil(s1));
    start[d] = i0;
    let n = 0;
    for (let i = i0; i < i1 && n < stride; i++, n++) {
      w[d * stride + n] = (Math.min(i + 1, s1) - Math.max(i, s0)) / (s1 - s0);
    }
    len[d] = n;
  }
  return { start, len, w, stride };
}

/**
 * Downscale an RGB(A) buffer with area averaging (good quality for large
 * reductions). Returns RGBA (what jpeg-js encodes).
 */
export function resizePixels(
  src: Uint8Array,
  sw: number,
  sh: number,
  channels: 3 | 4,
  dw: number,
  dh: number,
): Uint8Array {
  const hx = taps(sw, dw);
  const vy = taps(sh, dh);
  // Horizontal pass → float RGB rows of width dw.
  const mid = new Float32Array(dw * sh * 3);
  for (let y = 0; y < sh; y++) {
    const row = y * sw * channels;
    for (let x = 0; x < dw; x++) {
      let r = 0,
        g = 0,
        b = 0;
      const s = hx.start[x]!;
      const n = hx.len[x]!;
      for (let k = 0; k < n; k++) {
        const wt = hx.w[x * hx.stride + k]!;
        const p = row + (s + k) * channels;
        r += src[p]! * wt;
        g += src[p + 1]! * wt;
        b += src[p + 2]! * wt;
      }
      const o = (y * dw + x) * 3;
      mid[o] = r;
      mid[o + 1] = g;
      mid[o + 2] = b;
    }
  }
  const out = new Uint8Array(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const s = vy.start[y]!;
    const n = vy.len[y]!;
    for (let x = 0; x < dw; x++) {
      let r = 0,
        g = 0,
        b = 0;
      for (let k = 0; k < n; k++) {
        const wt = vy.w[y * vy.stride + k]!;
        const p = ((s + k) * dw + x) * 3;
        r += mid[p]! * wt;
        g += mid[p + 1]! * wt;
        b += mid[p + 2]! * wt;
      }
      const o = (y * dw + x) * 4;
      out[o] = r + 0.5;
      out[o + 1] = g + 0.5;
      out[o + 2] = b + 0.5;
      out[o + 3] = 255;
    }
  }
  return out;
}

/** Apply EXIF orientation to an RGBA buffer. Orientations 5–8 swap width and height. */
export function orientPixels(
  src: Uint8Array,
  w: number,
  h: number,
  orientation: number,
): { data: Uint8Array; w: number; h: number } {
  if (orientation <= 1 || orientation > 8) return { data: src, w, h };
  const swap = orientation >= 5;
  const ow = swap ? h : w;
  const oh = swap ? w : h;
  const out = new Uint8Array(ow * oh * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let dx: number, dy: number;
      switch (orientation) {
        case 2: dx = w - 1 - x; dy = y; break; // prettier-ignore
        case 3: dx = w - 1 - x; dy = h - 1 - y; break; // prettier-ignore
        case 4: dx = x; dy = h - 1 - y; break; // prettier-ignore
        case 5: dx = y; dy = x; break; // prettier-ignore
        case 6: dx = h - 1 - y; dy = x; break; // prettier-ignore
        case 7: dx = h - 1 - y; dy = w - 1 - x; break; // prettier-ignore
        default: dx = y; dy = w - 1 - x; // 8
      }
      const si = (y * w + x) * 4;
      const di = (dy * ow + dx) * 4;
      out[di] = src[si]!;
      out[di + 1] = src[si + 1]!;
      out[di + 2] = src[si + 2]!;
      out[di + 3] = 255;
    }
  }
  return { data: out, w: ow, h: oh };
}

/** In-place separable box blur (3 passes ≈ gaussian) on RGBA. */
export function boxBlur(data: Uint8Array, w: number, h: number, radius: number, passes = 3): void {
  const tmp = new Uint8Array(data.length);
  const pass = (src: Uint8Array, dst: Uint8Array, horizontal: boolean) => {
    const lines = horizontal ? h : w;
    const n = horizontal ? w : h;
    for (let l = 0; l < lines; l++) {
      for (let c = 0; c < 3; c++) {
        let acc = 0;
        const at = (i: number) => {
          const j = i < 0 ? 0 : i >= n ? n - 1 : i;
          return (horizontal ? l * w + j : j * w + l) * 4 + c;
        };
        for (let i = -radius; i <= radius; i++) acc += src[at(i)]!;
        for (let i = 0; i < n; i++) {
          dst[at(i)] = acc / (2 * radius + 1);
          acc += src[at(i + radius + 1)]! - src[at(i - radius)]!;
        }
      }
    }
  };
  for (let p = 0; p < passes; p++) {
    pass(data, tmp, true);
    pass(tmp, data, false);
  }
}

export function encodeJpeg(rgba: Uint8Array, w: number, h: number, quality: number): Buffer {
  return jpeg.encode({ data: rgba, width: w, height: h }, quality).data;
}

/** Resize source bytes for `size`. Throws ImageError for formats we can't serve. */
export function processImage(input: Buffer, size: PhotoSize): ProcessedImage {
  const kind = sniffType(input);
  if (kind === 'png' || kind === 'gif' || kind === 'webp') {
    if (size === 'blur') throw new ImageError(`cannot blur ${kind}`);
    return { contentType: `image/${kind}`, body: input, w: 0, h: 0 };
  }
  if (kind !== 'jpeg') throw new ImageError(kind ? `unsupported image type ${kind}` : 'unknown image type');
  const orientation = jpegOrientation(input);
  let decoded;
  try {
    decoded = jpeg.decode(input, {
      useTArray: true,
      formatAsRGBA: false,
      tolerantDecoding: true,
      maxResolutionInMP: 60,
      maxMemoryUsageInMB: 384,
    });
  } catch (err) {
    throw new ImageError(`JPEG decode failed: ${(err as Error).message}`);
  }
  const { width: sw, height: sh } = decoded;
  const edge = SIZE_EDGE[size];
  const fit = fitSize(sw, sh, edge);
  if (size !== 'blur' && fit.w === sw && fit.h === sh && orientation === 1) {
    return { contentType: 'image/jpeg', body: input, w: sw, h: sh };
  }
  let px = resizePixels(decoded.data, sw, sh, 3, fit.w, fit.h);
  const o = orientPixels(px, fit.w, fit.h, orientation);
  px = o.data;
  if (size === 'blur') boxBlur(px, o.w, o.h, 2);
  return { contentType: 'image/jpeg', body: encodeJpeg(px, o.w, o.h, QUALITY[size]), w: o.w, h: o.h };
}

/* ------------------------------------------------------------------ */
/* Demo images                                                          */
/* ------------------------------------------------------------------ */

type RGB = [number, number, number];

interface DemoSpec {
  w: number;
  h: number;
  sky: [RGB, RGB];
  sun: RGB;
  hills: [RGB, RGB];
  seed: number;
}

const DEMO_SPECS: DemoSpec[] = [
  { w: 1280, h: 853, sky: [[255, 179, 120], [255, 112, 140]], sun: [255, 236, 180], hills: [[120, 70, 120], [60, 40, 90]], seed: 1 },
  { w: 853, h: 1280, sky: [[110, 180, 255], [200, 230, 255]], sun: [255, 250, 220], hills: [[70, 150, 100], [40, 100, 70]], seed: 2 },
  { w: 1280, h: 720, sky: [[20, 30, 80], [90, 60, 140]], sun: [235, 235, 255], hills: [[30, 40, 90], [15, 20, 50]], seed: 3 },
  { w: 1024, h: 1024, sky: [[255, 220, 150], [255, 160, 90]], sun: [255, 250, 230], hills: [[200, 120, 60], [140, 80, 40]], seed: 4 },
  { w: 1280, h: 960, sky: [[140, 220, 230], [60, 150, 200]], sun: [255, 255, 240], hills: [[40, 120, 140], [20, 80, 110]], seed: 5 },
  { w: 720, h: 1280, sky: [[250, 200, 220], [170, 140, 220]], sun: [255, 240, 245], hills: [[110, 90, 160], [70, 60, 120]], seed: 6 },
  { w: 1280, h: 800, sky: [[255, 140, 90], [120, 60, 120]], sun: [255, 210, 140], hills: [[60, 40, 70], [30, 20, 40]], seed: 7 },
  { w: 960, h: 1280, sky: [[180, 230, 200], [100, 190, 160]], sun: [250, 255, 235], hills: [[60, 130, 90], [30, 90, 60]], seed: 8 },
  { w: 1280, h: 853, sky: [[200, 210, 230], [120, 140, 180]], sun: [255, 255, 255], hills: [[220, 230, 240], [160, 175, 200]], seed: 9 },
  { w: 1280, h: 720, sky: [[255, 200, 100], [240, 120, 60]], sun: [255, 245, 200], hills: [[100, 60, 40], [60, 35, 25]], seed: 10 },
  { w: 1080, h: 1080, sky: [[90, 120, 220], [160, 120, 220]], sun: [255, 230, 250], hills: [[60, 60, 140], [40, 30, 90]], seed: 11 },
  { w: 800, h: 1200, sky: [[255, 230, 200], [250, 180, 170]], sun: [255, 255, 245], hills: [[210, 140, 120], [160, 100, 90]], seed: 12 },
];

export const DEMO_PHOTO_COUNT = DEMO_SPECS.length;

export function demoPhotoSize(i: number): { w: number; h: number } {
  const s = DEMO_SPECS[i % DEMO_SPECS.length]!;
  return { w: s.w, h: s.h };
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** A generic generated landscape (gradient sky, sun, two hill layers) as JPEG. */
export function generateDemoPhoto(i: number): Buffer {
  const s = DEMO_SPECS[i % DEMO_SPECS.length]!;
  const { w, h, seed } = s;
  const data = new Uint8Array(w * h * 4);
  const sunX = w * (0.25 + ((seed * 0.37) % 0.5));
  const sunY = h * (0.3 + ((seed * 0.13) % 0.2));
  const sunR = Math.min(w, h) * 0.09;
  const ridge = (x: number, layer: number) => {
    const f = x / w;
    const base = layer === 0 ? 0.62 : 0.76;
    return h * (base + 0.06 * Math.sin(f * (3 + layer) * Math.PI + seed) + 0.025 * Math.sin(f * 11 * Math.PI + seed * 2));
  };
  const r0 = new Float32Array(w);
  const r1 = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    r0[x] = ridge(x, 0);
    r1[x] = ridge(x, 1);
  }
  for (let y = 0; y < h; y++) {
    const t = y / h;
    for (let x = 0; x < w; x++) {
      let c: RGB = [mix(s.sky[0][0], s.sky[1][0], t), mix(s.sky[0][1], s.sky[1][1], t), mix(s.sky[0][2], s.sky[1][2], t)];
      const d = Math.hypot(x - sunX, y - sunY);
      if (d < sunR) c = s.sun;
      else if (d < sunR * 2.4) {
        const g = 0.35 * (1 - (d - sunR) / (sunR * 1.4));
        c = [mix(c[0], s.sun[0], g), mix(c[1], s.sun[1], g), mix(c[2], s.sun[2], g)];
      }
      if (y > r0[x]!) c = s.hills[0];
      if (y > r1[x]!) c = s.hills[1];
      const o = (y * w + x) * 4;
      data[o] = c[0];
      data[o + 1] = c[1];
      data[o + 2] = c[2];
      data[o + 3] = 255;
    }
  }
  return encodeJpeg(data, w, h, 85);
}
