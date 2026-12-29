import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import jpeg from 'jpeg-js';
import { afterEach, describe, expect, it } from 'vitest';
import { DiskCache, LruCache, resolveCacheDir } from '../src/screensaver/cache.js';
import {
  DEMO_PHOTO_COUNT,
  fitSize,
  generateDemoPhoto,
  ImageError,
  jpegOrientation,
  orientPixels,
  processImage,
  resizePixels,
  sniffType,
} from '../src/screensaver/image.js';

describe('LruCache', () => {
  const mk = (maxEntries: number, maxBytes: number, evicted: string[] = []) =>
    new LruCache<Buffer>({ maxEntries, maxBytes, sizeOf: (b) => b.length, onEvict: (k) => evicted.push(k) });

  it('evicts the least recently used entry past maxEntries', () => {
    const evicted: string[] = [];
    const c = mk(3, 1e6, evicted);
    c.set('a', Buffer.alloc(1));
    c.set('b', Buffer.alloc(1));
    c.set('c', Buffer.alloc(1));
    c.get('a'); // a is now most recent
    c.set('d', Buffer.alloc(1));
    expect(evicted).toEqual(['b']);
    expect(c.keys()).toEqual(['c', 'a', 'd']);
    expect(c.size).toBe(3);
  });

  it('is bounded by total bytes and skips single entries larger than the cap', () => {
    const evicted: string[] = [];
    const c = mk(100, 10, evicted);
    c.set('a', Buffer.alloc(4));
    c.set('b', Buffer.alloc(4));
    c.set('c', Buffer.alloc(4)); // 12 > 10 → evict a
    expect(evicted).toEqual(['a']);
    expect(c.bytes).toBe(8);
    c.set('huge', Buffer.alloc(11));
    expect(c.has('huge')).toBe(false);
    expect(c.bytes).toBe(8); // nothing flushed for it
    c.set('b', Buffer.alloc(2)); // replacing updates the byte count
    expect(c.bytes).toBe(6);
    expect(c.delete('b')).toBe(true);
    expect(c.bytes).toBe(4);
  });
});

describe('DiskCache', () => {
  const dirs: string[] = [];
  const tmp = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-cache-test-'));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('stores, reads back and LRU-evicts files within the limits', async () => {
    const dir = tmp();
    const c = new DiskCache(dir, { maxEntries: 2, maxBytes: 1000 });
    await c.set('aaaa-full', Buffer.from('one'));
    await c.set('bbbb-full', Buffer.from('two'));
    expect((await c.get('aaaa-full'))?.toString()).toBe('one'); // touch a
    await c.set('cccc-full', Buffer.from('three'));
    await new Promise((r) => setTimeout(r, 20)); // unlink is async
    expect(await c.get('bbbb-full')).toBeNull();
    expect(fs.readdirSync(dir).sort()).toEqual(['aaaa-full.bin', 'cccc-full.bin']);
    expect(c.entries).toBe(2);
  });

  it('rebuilds its index from disk on restart and enforces the byte bound', async () => {
    const dir = tmp();
    const first = new DiskCache(dir, { maxEntries: 10, maxBytes: 10_000 });
    for (const k of ['k1', 'k2', 'k3']) await first.set(k, Buffer.alloc(400));
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(path.join(dir, 'k1.bin'), old, old);
    fs.writeFileSync(path.join(dir, 'junk.tmp'), 'x');
    const second = new DiskCache(dir, { maxEntries: 10, maxBytes: 900 });
    await second.init();
    await new Promise((r) => setTimeout(r, 20));
    expect(second.bytes).toBeLessThanOrEqual(900);
    expect(fs.existsSync(path.join(dir, 'k1.bin'))).toBe(false); // oldest went first
    expect(fs.existsSync(path.join(dir, 'junk.tmp'))).toBe(false);
  });

  it('ignores unsafe keys', async () => {
    const dir = tmp();
    const c = new DiskCache(dir, { maxEntries: 10, maxBytes: 1000 });
    await c.set('../escape', Buffer.from('x'));
    expect(await c.get('../escape')).toBeNull();
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('cache dir: env override, /data in the add-on, else tmpdir', () => {
    const none = { exists: () => false, writable: () => false };
    expect(resolveCacheDir({ SCREENSAVER_CACHE_DIR: '/x/y' }, none)).toBe('/x/y');
    expect(resolveCacheDir({}, { exists: (p) => p === '/data/options.json', writable: () => false })).toBe('/data/screensaver-cache');
    expect(resolveCacheDir({}, { exists: (p) => p === '/data', writable: () => true })).toBe('/data/screensaver-cache');
    expect(resolveCacheDir({}, { exists: (p) => p === '/data', writable: () => false })).toBe(
      path.join(os.tmpdir(), 'skylight-screensaver-cache'),
    );
    expect(resolveCacheDir({}, none)).toBe(path.join(os.tmpdir(), 'skylight-screensaver-cache'));
  });
});

/* ------------------------------------------------------------------ */

function solidJpeg(w: number, h: number, quad = false): Buffer {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      // quad: top-left red, rest dark (to check orientation)
      const red = quad && x < w / 2 && y < h / 2;
      data[o] = red ? 250 : 20;
      data[o + 1] = 20;
      data[o + 2] = 20;
      data[o + 3] = 255;
    }
  }
  return jpeg.encode({ data, width: w, height: h }, 90).data;
}

/** Insert an EXIF APP1 segment with the given orientation right after SOI. */
function withOrientation(jpg: Buffer, orientation: number): Buffer {
  const tiff = Buffer.alloc(8 + 2 + 12 + 4);
  tiff.write('II', 0, 'ascii');
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x0112, 10);
  tiff.writeUInt16LE(3, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt16LE(orientation, 18);
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'binary'), tiff]);
  const seg = Buffer.alloc(4);
  seg[0] = 0xff;
  seg[1] = 0xe1;
  seg.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([jpg.subarray(0, 2), seg, payload, jpg.subarray(2)]);
}

describe('image pipeline (pure JS)', () => {
  it('sniffs formats', () => {
    expect(sniffType(solidJpeg(4, 4))).toBe('jpeg');
    expect(sniffType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('png');
    expect(sniffType(Buffer.from('\0\0\0\x18ftypheic\0\0\0\0', 'binary'))).toBe('heic');
    expect(sniffType(Buffer.from('hello'))).toBeNull();
  });

  it('fitSize never upscales and keeps the aspect ratio', () => {
    expect(fitSize(1536, 2048, 1280)).toEqual({ w: 960, h: 1280 });
    expect(fitSize(4032, 3024, 320)).toEqual({ w: 320, h: 240 });
    expect(fitSize(800, 600, 1280)).toEqual({ w: 800, h: 600 });
  });

  it('area-average resize keeps flat colors and averages detail', () => {
    const src = new Uint8Array([0, 0, 0, 255, 255, 255, 0, 0, 0, 255, 255, 255]); // 2×2 RGB checker
    const out = resizePixels(src, 2, 2, 3, 1, 1);
    expect(Math.abs(out[0]! - 128)).toBeLessThanOrEqual(1);
    expect(out[3]).toBe(255);
  });

  it('resizes JPEGs to <= 1280 (full), ~320 (thumb) and a tiny blurred fill', () => {
    const src = solidJpeg(1600, 1200);
    const full = processImage(src, 'full');
    expect(full).toMatchObject({ contentType: 'image/jpeg', w: 1280, h: 960 });
    expect(jpeg.decode(full.body).width).toBe(1280);
    const thumb = processImage(src, 'thumb');
    expect([thumb.w, thumb.h]).toEqual([320, 240]);
    const blur = processImage(src, 'blur');
    expect(Math.max(blur.w, blur.h)).toBe(48);
  });

  it('passes small, unrotated JPEGs through untouched', () => {
    const src = solidJpeg(300, 200);
    const out = processImage(src, 'full');
    expect(out.body).toBe(src);
  });

  it('applies EXIF orientation (6 = rotate 90° clockwise)', () => {
    const src = withOrientation(solidJpeg(400, 200, true), 6);
    expect(jpegOrientation(src)).toBe(6);
    const out = processImage(src, 'full');
    expect([out.w, out.h]).toEqual([200, 400]);
    const d = jpeg.decode(out.body);
    // Red top-left quadrant moves to the top-right after a CW rotation.
    const px = (x: number, y: number) => d.data[(y * d.width + x) * 4]!;
    expect(px(150, 50)).toBeGreaterThan(180);
    expect(px(50, 50)).toBeLessThan(80);
    expect(jpegOrientation(solidJpeg(4, 4))).toBe(1);
  });

  it('orientPixels handles all 8 orientations (5–8 swap axes)', () => {
    const src = new Uint8Array(2 * 1 * 4).fill(255);
    for (let o = 1; o <= 8; o++) {
      const r = orientPixels(src, 2, 1, o);
      expect([r.w, r.h], `orientation ${o}`).toEqual(o >= 5 ? [1, 2] : [2, 1]);
    }
  });

  it('PNG passes through; HEIC and garbage are rejected', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    expect(processImage(png, 'thumb')).toMatchObject({ contentType: 'image/png', body: png });
    expect(() => processImage(Buffer.from('\0\0\0\x18ftypheic\0\0\0\0', 'binary'), 'full')).toThrow(ImageError);
    expect(() => processImage(Buffer.from('nope'), 'full')).toThrow(ImageError);
    expect(() => processImage(Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01]), 'full')).toThrow(ImageError);
  });

  it('generates generic demo photos (landscape and portrait)', () => {
    expect(DEMO_PHOTO_COUNT).toBeGreaterThanOrEqual(8);
    const a = jpeg.decode(generateDemoPhoto(0));
    const b = jpeg.decode(generateDemoPhoto(1));
    expect(a.width).toBeGreaterThan(a.height);
    expect(b.height).toBeGreaterThan(b.width);
  });
});
