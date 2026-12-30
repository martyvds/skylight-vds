import jpeg from 'jpeg-js';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { DEMO_DASHBOARD_RAW, loadConfig, normalizeConfig, publicConfig, type RuntimeConfig } from '../src/config.js';
import { DemoHaClient } from '../src/ha/demo.js';
import { AlbumError, type AlbumListing, type FetchLike } from '../src/screensaver/icloud.js';
import { ScreensaverService } from '../src/screensaver/service.js';
import { mockHaWith, runtimeFor } from './mock-ha.js';

const TOKEN = 'ZZexampleTokenForTests01';
const ALBUM = `https://photos.icloud.com/shared/album/${TOKEN}`;
const CONTENT = 'https://cvws.icloud-content.com/B/';

function demoRuntime(raw: Record<string, unknown> = DEMO_DASHBOARD_RAW): RuntimeConfig {
  return {
    dashboard: normalizeConfig(raw),
    demo: true,
    ha: { mode: 'demo', restBase: '', wsUrl: '', token: '' },
    port: 0,
    host: '127.0.0.1',
    webDist: null,
    source: 'test',
    house3d: { path: '', allowedRoots: ['/share', '/homeassistant', '/config'], demoModel: false },
  };
}

function jpegOf(w: number, h: number): Buffer {
  return jpeg.encode({ data: Buffer.alloc(w * h * 4, 128), width: w, height: h }, 80).data;
}

const listing = (n: number): AlbumListing => ({
  api: 'cloudkit',
  photos: Array.from({ length: n }, (_, i) => ({
    key: `asset-${i}`,
    w: 1536,
    h: 2048,
    full: { url: `${CONTENT}full-${i}`, w: 1536, h: 2048 },
    thumb: { url: `${CONTENT}thumb-${i}`, w: 360, h: 480 },
  })),
});

const imageFetch = (() =>
  vi.fn(async () => new Response(jpegOf(600, 800), { headers: { 'content-type': 'image/jpeg' } }))) as () => FetchLike &
  ReturnType<typeof vi.fn>;

describe('config: screensaver options', () => {
  it('defaults', () => {
    const s = normalizeConfig({}).screensaver;
    expect(s).toEqual({
      album: null,
      idleMinutes: 5,
      intervalSeconds: 15,
      quietStart: '22:00',
      quietEnd: '06:00',
      quietMode: 'clock',
      warnings: [],
    });
  });

  it('parses both album link forms and the other options', () => {
    const s = normalizeConfig({
      screensaver_album_url: `https://www.icloud.com/sharedalbum/#B0aBcDeFgHiJkLm`,
      screensaver_idle_minutes: 0,
      screensaver_interval_seconds: 30,
      screensaver_quiet_start: '7:30',
      screensaver_quiet_end: '23:15',
      screensaver_quiet_mode: 'dim',
    }).screensaver;
    expect(s).toMatchObject({
      album: { form: 'sharedalbum', token: 'B0aBcDeFgHiJkLm' },
      idleMinutes: 0,
      intervalSeconds: 30,
      quietStart: '07:30',
      quietEnd: '23:15',
      quietMode: 'dim',
    });
    expect(normalizeConfig({ screensaver_album_url: ALBUM }).screensaver.album).toEqual({ form: 'shared-album', token: TOKEN });
  });

  it('an invalid album link or time only warns (photos off / default time), never throws', () => {
    const s = normalizeConfig({
      screensaver_album_url: 'https://example.com/not-an-album',
      screensaver_quiet_start: '25:00',
    }).screensaver;
    expect(s.album).toBeNull();
    expect(s.quietStart).toBe('22:00');
    expect(s.warnings).toHaveLength(2);
    expect(s.warnings.join(' ')).not.toContain('not-an-album');
    expect(() => normalizeConfig({ screensaver_quiet_mode: 'disco' })).toThrow(/screensaver_quiet_mode/);
    expect(() => normalizeConfig({ screensaver_interval_seconds: 1 })).toThrow(/screensaver_interval_seconds/);
  });

  it('SCREENSAVER_ALBUM_URL env overrides the config (local testing)', () => {
    const rc = loadConfig({ env: { DEMO: '1', SCREENSAVER_ALBUM_URL: ALBUM }, fileExists: () => false });
    expect(rc.dashboard.screensaver.album?.token).toBe(TOKEN);
  });

  it('publicConfig exposes settings but never the album link or token', () => {
    const rc = runtimeFor(normalizeConfig({ screensaver_album_url: ALBUM }));
    const pub = publicConfig(rc);
    expect(pub.screensaver).toEqual({
      enabled: true,
      idleMinutes: 5,
      intervalSeconds: 15,
      quiet: { start: '22:00', end: '06:00', mode: 'clock' },
    });
    expect(JSON.stringify(pub)).not.toContain(TOKEN);
    expect(publicConfig(runtimeFor(normalizeConfig({}))).screensaver.enabled).toBe(false);
  });

  it('photos is a local-only view id', () => {
    expect(normalizeConfig({ defaultView: 'photos' }).defaultView).toBe('photos');
  });
});

describe('ScreensaverService', () => {
  it('keeps the last good list when a refresh fails', async () => {
    const log = vi.fn();
    const list = vi.fn<(...a: unknown[]) => Promise<AlbumListing>>().mockResolvedValueOnce(listing(3));
    list.mockRejectedValueOnce(new AlbumError('down', 503));
    const s = new ScreensaverService({ album: { form: 'shared-album', token: TOKEN }, demo: false, listAlbum: list, log });
    await s.refresh();
    const first = s.list();
    expect(first.photos).toHaveLength(3);
    expect(first.error).toBeNull();
    await s.refresh();
    expect(s.list().photos).toEqual(first.photos);
    expect(s.list().error).toBe('unreachable');
    const logged = log.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toContain('3 photos');
    expect(logged).toMatch(/refresh failed \(HTTP 503\); keeping 3 photos/);
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain('icloud-content');
  });

  it('ids are opaque and stable; sizes are the served (<= 1280) size', async () => {
    const mk = () => new ScreensaverService({ album: { form: 'shared-album', token: TOKEN }, demo: false, listAlbum: async () => listing(2), log: () => undefined });
    const a = mk();
    const b = mk();
    await a.refresh();
    await b.refresh();
    expect(a.list().photos).toEqual(b.list().photos);
    for (const p of a.list().photos) {
      expect(p.id).toMatch(/^[a-f0-9]{16}$/);
      expect([p.w, p.h]).toEqual([960, 1280]);
    }
  });

  it('caches resized images (memory) and dedupes concurrent requests', async () => {
    const f = imageFetch();
    const s = new ScreensaverService({ album: { form: 'shared-album', token: TOKEN }, demo: false, listAlbum: async () => listing(1), fetchImpl: f, log: () => undefined });
    await s.refresh();
    const id = s.list().photos[0]!.id;
    const [x, y] = await Promise.all([s.getPhoto(id, 'thumb'), s.getPhoto(id, 'thumb')]);
    expect(x).toBe(y);
    expect([x!.w, x!.h]).toEqual([240, 320]);
    await s.getPhoto(id, 'thumb');
    expect(f).toHaveBeenCalledTimes(1);
    expect(String(f.mock.calls[0]![0])).toBe(`${CONTENT}thumb-0`);
    await s.getPhoto(id, 'full');
    expect(String(f.mock.calls[1]![0])).toBe(`${CONTENT}full-0`);
    expect(await s.getPhoto('0000000000000000', 'full')).toBeNull();
  });

  it('refetches the list once when an Apple URL has expired', async () => {
    let n = 0;
    const f = vi.fn(async (_url: string) => {
      n++;
      return n === 1 ? new Response('', { status: 403 }) : new Response(jpegOf(100, 100), { headers: { 'content-type': 'image/jpeg' } });
    });
    let t = 0;
    const list = vi.fn(async () => listing(1));
    const s = new ScreensaverService({ album: { form: 'shared-album', token: TOKEN }, demo: false, listAlbum: list, fetchImpl: f as unknown as FetchLike, log: () => undefined, now: () => t });
    await s.refresh();
    t = 120_000;
    const img = await s.getPhoto(s.list().photos[0]!.id, 'full');
    expect(img?.contentType).toBe('image/jpeg');
    expect(list).toHaveBeenCalledTimes(2);
  });
});

describe('GET /api/screensaver + photo proxy', () => {
  it('demo mode: generated photos, no Apple URLs, servable full/thumb/blur', async () => {
    const config = demoRuntime();
    const app = createApp({ config, ha: new DemoHaClient(config.dashboard) });
    const r = await request(app).get('/api/screensaver');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      demo: true,
      enabled: true,
      source: 'demo',
      interval: 15,
      idleMinutes: 5,
      quiet: { start: '22:00', end: '06:00', mode: 'clock' },
      error: null,
    });
    expect(r.body.photos.length).toBeGreaterThanOrEqual(8);
    expect(JSON.stringify(r.body)).not.toMatch(/icloud|https?:/);
    const p = r.body.photos.find((x: { w: number; h: number }) => x.h > x.w);
    const full = await request(app).get(`/api/screensaver/photo/${p.id}`).buffer(true);
    expect(full.status).toBe(200);
    expect(full.headers['content-type']).toBe('image/jpeg');
    expect(full.headers['cache-control']).toBe('private, max-age=86400');
    const d = jpeg.decode(full.body);
    expect([d.width, d.height]).toEqual([p.w, p.h]);
    expect(Math.max(d.width, d.height)).toBeLessThanOrEqual(1280);
    const thumb = await request(app).get(`/api/screensaver/photo/${p.id}?size=thumb`).buffer(true);
    expect(Math.max(jpeg.decode(thumb.body).width, jpeg.decode(thumb.body).height)).toBe(320);
    const blur = await request(app).get(`/api/screensaver/photo/${p.id}?size=blur`).buffer(true);
    expect(Math.max(jpeg.decode(blur.body).width, jpeg.decode(blur.body).height)).toBe(48);
  }, 20_000);

  it('unknown or malformed ids are 404', async () => {
    const config = demoRuntime();
    const app = createApp({ config, ha: new DemoHaClient(config.dashboard) });
    expect((await request(app).get('/api/screensaver/photo/0123456789abcdef')).status).toBe(404);
    expect((await request(app).get('/api/screensaver/photo/..%2F..%2Fetc')).status).toBe(404);
  });

  it('no album configured (not demo): photos disabled, empty list', async () => {
    const config = runtimeFor(normalizeConfig({}));
    const app = createApp({ config, ha: mockHaWith([]) });
    const r = await request(app).get('/api/screensaver');
    expect(r.body).toMatchObject({ enabled: false, source: 'none', photos: [] });
  });

  it('album unreachable: enabled with zero photos and an error flag (no crash)', async () => {
    const config = runtimeFor(normalizeConfig({ screensaver_album_url: ALBUM }));
    const screensaver = new ScreensaverService({
      album: config.dashboard.screensaver.album,
      demo: false,
      listAlbum: async () => {
        throw new AlbumError('down', 0);
      },
      log: () => undefined,
    });
    await screensaver.refresh();
    const app = createApp({ config, ha: mockHaWith([]), screensaver });
    const r = await request(app).get('/api/screensaver');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ enabled: true, source: 'album', photos: [], error: 'unreachable' });
    expect(JSON.stringify(r.body)).not.toContain(TOKEN);
  });

  it('album photos are proxied by opaque id; upstream failures are 503, odd formats 415', async () => {
    const config = runtimeFor(normalizeConfig({ screensaver_album_url: ALBUM }));
    let body: Buffer = jpegOf(1600, 1200);
    const f = vi.fn(async () => new Response(body, { headers: { 'content-type': 'image/jpeg' } }));
    const screensaver = new ScreensaverService({
      album: config.dashboard.screensaver.album,
      demo: false,
      listAlbum: async () => listing(3),
      fetchImpl: f as unknown as FetchLike,
      log: () => undefined,
      retryDelaysMs: [0, 0],
    });
    await screensaver.refresh();
    const app = createApp({ config, ha: mockHaWith([]), screensaver });
    const r = await request(app).get('/api/screensaver');
    expect(r.body.photos).toHaveLength(3);
    expect(JSON.stringify(r.body)).not.toMatch(/icloud-content|asset-|https?:/);
    const ok = await request(app).get(`/api/screensaver/photo/${r.body.photos[0].id}`).buffer(true);
    expect(ok.status).toBe(200);
    expect(jpeg.decode(ok.body).width).toBe(1280);

    body = Buffer.from('\0\0\0\x18ftypheic\0\0\0\0', 'binary');
    expect((await request(app).get(`/api/screensaver/photo/${r.body.photos[1].id}`)).status).toBe(415);
    f.mockImplementation(async () => new Response('', { status: 500 }));
    const failed = await request(app).get(`/api/screensaver/photo/${r.body.photos[2].id}`);
    expect(failed.status).toBe(503);
    expect(failed.headers['retry-after']).toBe('2');
    expect(failed.headers['cache-control']).toBe('no-store');
  });
});
