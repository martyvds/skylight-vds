import jpeg from 'jpeg-js';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import type { DiskCache } from '../src/screensaver/cache.js';
import type { AlbumListing, FetchLike } from '../src/screensaver/icloud.js';
import { MAX_PARALLEL_DOWNLOADS, PhotoUnavailableError, ScreensaverService } from '../src/screensaver/service.js';
import { mockHaWith, runtimeFor } from './mock-ha.js';

/* Generic fixtures only: fake token, fake Apple content host paths. */
const TOKEN = 'ZZexampleTokenForTests01';
const ALBUM_URL = `https://photos.icloud.com/shared/album/${TOKEN}`;
const CONTENT = 'https://cvws.icloud-content.com/B/';
const album = { form: 'shared-album' as const, token: TOKEN };

function jpegOf(w: number, h: number): Buffer {
  return jpeg.encode({ data: Buffer.alloc(w * h * 4, 128), width: w, height: h }, 80).data;
}
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
const HEIC = Buffer.from('\0\0\0\x18ftypheic\0\0\0\0\0\0\0\0', 'binary');
const THUMB_JPEG = jpegOf(240, 320);
const FULL_JPEG = jpegOf(1536, 2048);

const listing = (n: number, version = 1): AlbumListing => ({
  api: 'cloudkit',
  photos: Array.from({ length: n }, (_, i) => ({
    key: `asset-${i}`,
    w: 1536,
    h: 2048,
    full: { url: `${CONTENT}full-${i}?v=${version}`, w: 1536, h: 2048 },
    thumb: { url: `${CONTENT}thumb-${i}?v=${version}`, w: 240, h: 320 },
  })),
});

const img = (body: Buffer, type = 'image/jpeg') => new Response(body, { headers: { 'content-type': type } });
const tick = (ms = 2) => new Promise((r) => setTimeout(r, ms));

type Handler = (url: string, call: number) => Response | Promise<Response>;

/** Fake origin: counts calls per URL and tracks peak concurrency. */
function origin(handler: Handler) {
  const calls = new Map<string, number>();
  const state = { active: 0, peak: 0, total: 0 };
  const fetchImpl = vi.fn(async (url: string) => {
    const n = (calls.get(url) ?? 0) + 1;
    calls.set(url, n);
    state.total++;
    state.active++;
    state.peak = Math.max(state.peak, state.active);
    try {
      await tick();
      return await handler(url, n);
    } finally {
      state.active--;
    }
  });
  return { fetchImpl: fetchImpl as unknown as FetchLike, calls, state, spy: fetchImpl };
}

function service(o: { fetchImpl: FetchLike }, extra: Partial<ConstructorParameters<typeof ScreensaverService>[0]> = {}) {
  return new ScreensaverService({
    album,
    demo: false,
    listAlbum: async () => listing(30),
    fetchImpl: o.fetchImpl,
    log: () => undefined,
    retryDelaysMs: [0, 0],
    ...extra,
  });
}

const isJpeg = (b: Buffer) => b[0] === 0xff && b[1] === 0xd8;

describe('thumbnail burst against a flaky origin', () => {
  it('every thumbnail ends up served; concurrency <= 4; duplicate requests share one download', async () => {
    // Every third thumb fails transiently first (503, 429, network error) and then succeeds.
    const o = origin((url, call) => {
      const i = Number(/thumb-(\d+)/.exec(url)?.[1] ?? -1);
      if (i % 3 === 0 && call === 1) {
        if (i % 9 === 0) throw new TypeError('fetch failed');
        return new Response('busy', { status: i % 2 ? 429 : 503 });
      }
      return img(THUMB_JPEG);
    });
    const s = service(o);
    await s.refresh();
    const ids = s.list().photos.map((p) => p.id);
    expect(ids).toHaveLength(30);
    const results = await Promise.all([...ids, ...ids].map((id) => s.getPhoto(id, 'thumb')));
    for (let i = 0; i < 30; i++) {
      expect(results[i]!.contentType).toBe('image/jpeg');
      expect(isJpeg(results[i]!.body)).toBe(true);
      expect(results[i + 30]).toBe(results[i]); // deduped in flight
    }
    expect(o.state.peak).toBeLessThanOrEqual(MAX_PARALLEL_DOWNLOADS);
    expect(o.state.peak).toBeGreaterThan(1);
    for (const [url, n] of o.calls) {
      const i = Number(/thumb-(\d+)/.exec(url)![1]);
      expect(n).toBe(i % 3 === 0 ? 2 : 1);
    }
    expect([...o.calls.keys()].every((u) => u.includes('thumb-'))).toBe(true);
  });

  it('over HTTP: 30 concurrent thumb requests all answer 200 image/jpeg', async () => {
    const o = origin((url, call) => (call === 1 && /thumb-(1|5|9)\?/.test(url) ? new Response('', { status: 502 }) : img(THUMB_JPEG)));
    const config = runtimeFor(normalizeConfig({ screensaver_album_url: ALBUM_URL }));
    const s = service(o);
    await s.refresh();
    const app = createApp({ config, ha: mockHaWith([]), screensaver: s });
    const ids = s.list().photos.map((p) => p.id);
    const res = await Promise.all(ids.map((id) => request(app).get(`/api/screensaver/photo/${id}?size=thumb`).buffer(true)));
    for (const r of res) {
      expect(r.status).toBe(200);
      expect(r.headers['content-type']).toBe('image/jpeg');
      expect(isJpeg(r.body)).toBe(true);
    }
    expect(o.state.peak).toBeLessThanOrEqual(MAX_PARALLEL_DOWNLOADS);
  });

  it('gives up after 2 extra attempts with the configured backoff', async () => {
    const sleeps: number[] = [];
    const o = origin(() => new Response('', { status: 500 }));
    const s = service(o, { listAlbum: async () => listing(1), retryDelaysMs: [300, 900], sleep: async (ms) => void sleeps.push(ms) });
    await s.refresh();
    const id = s.list().photos[0]!.id;
    await expect(s.getPhoto(id, 'full')).rejects.toMatchObject({ kind: 'unavailable' });
    expect(o.calls.get(`${CONTENT}full-0?v=1`)).toBe(3);
    expect(sleeps).toEqual([300, 900]);
    // Not transient: no retry.
    const o2 = origin(() => new Response('', { status: 413 }));
    const s2 = service(o2, { listAlbum: async () => listing(1) });
    await s2.refresh();
    await expect(s2.getPhoto(s2.list().photos[0]!.id, 'full')).rejects.toBeInstanceOf(PhotoUnavailableError);
    expect(o2.state.total).toBe(1);
  });
});

describe('expired asset URLs', () => {
  it('a burst of 410/403s refreshes the listing once and retries with the fresh URLs', async () => {
    let version = 1;
    const list = vi.fn(async () => listing(10, version));
    const o = origin((url) => (url.endsWith('?v=1') ? new Response('', { status: url.includes('-1?') ? 403 : 410 }) : img(THUMB_JPEG)));
    const s = service(o, { listAlbum: list });
    await s.refresh();
    version = 2;
    const ids = s.list().photos.map((p) => p.id);
    const out = await Promise.all(ids.map((id) => s.getPhoto(id, 'thumb')));
    expect(out.every((x) => x && x.contentType === 'image/jpeg')).toBe(true);
    expect(list).toHaveBeenCalledTimes(2);
    expect([...o.calls.keys()].filter((u) => u.endsWith('?v=2'))).toHaveLength(10);
  });

  it('a refresh that happened moments ago does not skip the retry', async () => {
    const list = vi.fn(async () => listing(3));
    // Each URL fails once with 403, then works (same URL after the refresh).
    const o = origin((_url, call) => (call === 1 ? new Response('', { status: 403 }) : img(THUMB_JPEG)));
    let t = 1_000;
    const s = service(o, { listAlbum: list, now: () => t });
    await s.refresh();
    const [a, b, c] = s.list().photos.map((p) => p.id);
    expect((await s.getPhoto(a!, 'thumb'))?.contentType).toBe('image/jpeg');
    expect(list).toHaveBeenCalledTimes(2);
    t += 5_000; // within the stale-refresh window: no new refresh, but still one retry
    expect((await s.getPhoto(b!, 'thumb'))?.contentType).toBe('image/jpeg');
    expect(list).toHaveBeenCalledTimes(2);
    t += 120_000;
    expect((await s.getPhoto(c!, 'thumb'))?.contentType).toBe('image/jpeg');
    expect(list).toHaveBeenCalledTimes(3);
  });

  it('a photo removed from the album by the refresh is a 404, not an error', async () => {
    let n = 2;
    const list = vi.fn(async () => listing(n));
    const o = origin(() => new Response('', { status: 404 }));
    const s = service(o, { listAlbum: list });
    await s.refresh();
    const id = s.list().photos[1]!.id;
    n = 1;
    await expect(s.getPhoto(id, 'full')).rejects.toMatchObject({ kind: 'gone' });
  });
});

describe('thumbnail fallback to the full derivative', () => {
  it('thumb origin failing -> resized from the full derivative', async () => {
    const o = origin((url) => (url.includes('thumb-') ? new Response('', { status: 500 }) : img(FULL_JPEG)));
    const s = service(o, { listAlbum: async () => listing(1) });
    await s.refresh();
    const id = s.list().photos[0]!.id;
    const t = await s.getPhoto(id, 'thumb');
    expect(t!.contentType).toBe('image/jpeg');
    const d = jpeg.decode(t!.body);
    expect(Math.max(d.width, d.height)).toBe(320);
    const blur = await s.getPhoto(id, 'blur');
    expect(Math.max(jpeg.decode(blur!.body).height, jpeg.decode(blur!.body).width)).toBe(48);
    // The full image was fetched once and reused.
    expect(o.calls.get(`${CONTENT}full-0?v=1`)).toBe(1);
  });

  it('thumb is HEIC or not an image -> resized from the full JPEG', async () => {
    const o = origin((url) => (url.includes('thumb-0') ? img(HEIC, 'image/heic') : url.includes('thumb-1') ? img(Buffer.from('<html>busy</html>'), 'text/html') : img(FULL_JPEG)));
    const s = service(o, { listAlbum: async () => listing(2) });
    await s.refresh();
    for (const p of s.list().photos) {
      const t = await s.getPhoto(p.id, 'thumb');
      expect(isJpeg(t!.body)).toBe(true);
      expect(Math.max(jpeg.decode(t!.body).width, jpeg.decode(t!.body).height)).toBe(320);
    }
    expect(s.list().photos).toHaveLength(2);
  });

  it('PNG full passes through (also as the thumb when the thumb fails) with its content type', async () => {
    const o = origin((url) => (url.includes('thumb-') ? new Response('', { status: 503 }) : img(PNG, 'image/png')));
    const s = service(o, { listAlbum: async () => listing(1) });
    await s.refresh();
    const id = s.list().photos[0]!.id;
    const full = await s.getPhoto(id, 'full');
    expect(full!.contentType).toBe('image/png');
    expect(full!.body.equals(PNG)).toBe(true);
    const thumb = await s.getPhoto(id, 'thumb');
    expect(thumb!.contentType).toBe('image/png');
    expect(thumb!.body.equals(PNG)).toBe(true);
    const blur = await s.getPhoto(id, 'blur'); // can't blur PNG: the PNG itself
    expect(blur!.contentType).toBe('image/png');
  });
});

describe('failures', () => {
  it('are 503 + Retry-After + no-store, never image bytes, and never cached', async () => {
    let down = true;
    const o = origin(() => (down ? new Response('', { status: 500 }) : img(THUMB_JPEG)));
    const disk = { get: vi.fn(async () => null), set: vi.fn(async () => undefined) };
    const s = service(o, { listAlbum: async () => listing(1), disk: disk as unknown as DiskCache });
    await s.refresh();
    const config = runtimeFor(normalizeConfig({ screensaver_album_url: ALBUM_URL }));
    const app = createApp({ config, ha: mockHaWith([]), screensaver: s });
    const id = s.list().photos[0]!.id;
    const r = await request(app).get(`/api/screensaver/photo/${id}?size=thumb`);
    expect(r.status).toBe(503);
    expect(r.headers['retry-after']).toBe('2');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['content-type']).toMatch(/json/);
    expect(disk.set).not.toHaveBeenCalled();
    expect(s.list().photos).toHaveLength(1); // transient: still listed
    down = false;
    const ok = await request(app).get(`/api/screensaver/photo/${id}?size=thumb`).buffer(true);
    expect(ok.status).toBe(200);
    expect(ok.headers['content-type']).toBe('image/jpeg');
    expect(disk.set).toHaveBeenCalledTimes(1);
  });

  it('a 200 with non-image bytes is never served as an image', async () => {
    const o = origin(() => img(Buffer.from('<html>rate limited</html>'), 'text/html'));
    const s = service(o, { listAlbum: async () => listing(1) });
    await s.refresh();
    const config = runtimeFor(normalizeConfig({ screensaver_album_url: ALBUM_URL }));
    const app = createApp({ config, ha: mockHaWith([]), screensaver: s });
    const id = s.list().photos[0]!.id;
    for (const q of ['', '?size=thumb']) {
      const r = await request(app).get(`/api/screensaver/photo/${id}${q}`);
      expect(r.status).toBe(503);
    }
  });

  it('HEIC-only photos are 415 and dropped from the list for the session', async () => {
    const o = origin((url) => (url.includes('-1?') ? img(HEIC, 'image/heic') : img(THUMB_JPEG)));
    const s = service(o, { listAlbum: async () => listing(3) });
    await s.refresh();
    const config = runtimeFor(normalizeConfig({ screensaver_album_url: ALBUM_URL }));
    const app = createApp({ config, ha: mockHaWith([]), screensaver: s });
    const ids = s.list().photos.map((p) => p.id);
    const r = await request(app).get(`/api/screensaver/photo/${ids[1]}?size=thumb`);
    expect(r.status).toBe(415);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(s.list().photos.map((p) => p.id)).toEqual([ids[0], ids[2]]);
    await s.refresh();
    expect(s.list().photos).toHaveLength(2);
  });
});

describe('disk cache hits', () => {
  it('serves valid image hits and refetches corrupt ones', async () => {
    const o = origin(() => img(THUMB_JPEG));
    const s0 = service(o, { listAlbum: async () => listing(2) });
    await s0.refresh();
    const [a, b] = s0.list().photos.map((p) => p.id);
    const files = new Map<string, Buffer>([
      [`${a}-thumb`, PNG],
      [`${b}-thumb`, Buffer.from('not an image')],
    ]);
    const disk = {
      get: vi.fn(async (k: string) => files.get(k) ?? null),
      set: vi.fn(async (k: string, v: Buffer) => void files.set(k, v)),
    };
    const s = service(o, { listAlbum: async () => listing(2), disk: disk as unknown as DiskCache });
    await s.refresh();
    const x = await s.getPhoto(a!, 'thumb');
    expect(x!.contentType).toBe('image/png');
    expect(o.state.total).toBe(0);
    const y = await s.getPhoto(b!, 'thumb');
    expect(y!.contentType).toBe('image/jpeg');
    expect(o.state.total).toBe(1);
    expect(isJpeg(files.get(`${b}-thumb`)!)).toBe(true);
  });
});

describe('thumbnail pre-warm', () => {
  it('fetches thumbnails in the background after a refresh, within the download limit', async () => {
    const o = origin(() => img(THUMB_JPEG));
    const s = service(o, { listAlbum: async () => listing(12), prewarm: true, prewarmDelayMs: 0 });
    await s.refresh();
    await vi.waitFor(() => expect(o.state.total).toBe(12));
    expect(o.state.peak).toBeLessThanOrEqual(MAX_PARALLEL_DOWNLOADS);
    await tick(10);
    for (const p of s.list().photos) await s.getPhoto(p.id, 'thumb');
    expect(o.state.total).toBe(12); // all served from memory
  });

  it('is off unless enabled, and stops with the service', async () => {
    const o = origin(() => img(THUMB_JPEG));
    const s = service(o, { listAlbum: async () => listing(5) });
    await s.refresh();
    await tick(20);
    expect(o.state.total).toBe(0);
    const s2 = service(o, { listAlbum: async () => listing(5), prewarm: true, prewarmDelayMs: 5 });
    await s2.refresh();
    s2.stop();
    await tick(30);
    expect(o.state.total).toBe(0);
  });
});
