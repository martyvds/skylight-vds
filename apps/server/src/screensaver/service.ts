import { createHash } from 'node:crypto';
import type { AlbumRef } from './album.js';
import { DiskCache, LruCache } from './cache.js';
import { AlbumError, downloadImage, fetchAlbum, type AlbumListing, type AlbumPhoto, type FetchLike } from './icloud.js';
import {
  DEMO_PHOTO_COUNT,
  demoPhotoSize,
  fitSize,
  generateDemoPhoto,
  processImage,
  SIZE_EDGE,
  sniffType,
  type PhotoSize,
  type ProcessedImage,
} from './image.js';

export const ALBUM_REFRESH_MS = 30 * 60_000;
/** Expired image URLs trigger at most one listing refresh per this window (the retry still happens). */
const STALE_URL_REFRESH_MS = 60_000;
export const MAX_PARALLEL_DOWNLOADS = 4;
/** Backoff before the extra attempts after a transient origin failure (network, timeout, 429, 5xx). */
export const RETRY_DELAYS_MS = [300, 900];
/** Thumbnail pre-warm after each album refresh: bounded, in the background. */
const PREWARM_MAX = 120;
const PREWARM_WORKERS = 2;
const PREWARM_DELAY_MS = 1_500;

/**
 * Why a photo can't be served right now. `unsupported` is permanent (e.g.
 * HEIC with no JPEG derivative); `unavailable` is transient (origin
 * errors, try again); `gone` means it left the album mid-request.
 */
export class PhotoUnavailableError extends Error {
  constructor(readonly kind: 'unsupported' | 'unavailable' | 'gone') {
    super(`photo ${kind}`);
  }
}
class TransientError extends Error {}
class UnsupportedError extends Error {}
class PhotoGoneError extends Error {}

/** Formats a browser can render directly. */
export function renderableType(b: Uint8Array): 'jpeg' | 'png' | 'gif' | 'webp' | null {
  const t = sniffType(b);
  return t === 'heic' ? null : t;
}

function isTransient(err: unknown): boolean {
  if (err instanceof TransientError) return true;
  if (!(err instanceof AlbumError)) return false;
  return err.status === 0 || err.status === 408 || err.status === 429 || err.status >= 500;
}

export type PhotoSource = 'album' | 'demo' | 'none';

export interface ServedPhoto {
  /** Opaque id (hash), never an Apple URL or guid. */
  id: string;
  /** Size of the full image as served (long edge <= 1280). */
  w: number;
  h: number;
}

interface Entry extends ServedPhoto {
  src?: AlbumPhoto;
  demoIndex?: number;
}

export interface ScreensaverServiceOptions {
  album: AlbumRef | null;
  demo: boolean;
  fetchImpl?: FetchLike;
  /** Injected album lister (tests). */
  listAlbum?: (ref: AlbumRef, fetchImpl: FetchLike) => Promise<AlbumListing>;
  disk?: DiskCache | null;
  memory?: { maxEntries: number; maxBytes: number };
  refreshMs?: number;
  now?: () => number;
  log?: (m: string) => void;
  /** Fetch thumbnails in the background after each album refresh (off by default; on in index.ts). */
  prewarm?: boolean;
  /** Backoff between origin retries (tests use [0, 0]). */
  retryDelaysMs?: number[];
  sleep?: (ms: number) => Promise<void>;
  prewarmDelayMs?: number;
}

export interface PhotoList {
  source: PhotoSource;
  photos: ServedPhoto[];
  /** Epoch ms of the last successful list fetch (null = never). */
  updatedAt: number | null;
  /** Short reason when the album couldn't be read (null = fine). */
  error: string | null;
}

export function photoId(scope: string, key: string): string {
  return createHash('sha256').update(`skylight-ss:${scope}:${key}`).digest('hex').slice(0, 16);
}

export const PHOTO_ID_RE = /^[a-f0-9]{16}$/;

export class ScreensaverService {
  readonly source: PhotoSource;
  private entries: Entry[] = [];
  private byId = new Map<string, Entry>();
  private updatedAt: number | null = null;
  private error: string | null = null;
  private refreshing: Promise<void> | null = null;
  /** Bumped after every refresh attempt (success or not). */
  private listGen = 0;
  private lastStaleRefresh: number | null = null;
  /** Ids that failed permanently (unsupported format): hidden from the list this session. */
  private readonly unservable = new Set<string>();
  private stopped = false;
  private timer: NodeJS.Timeout | null = null;
  private readonly memory: LruCache<ProcessedImage>;
  private readonly inflight = new Map<string, Promise<ProcessedImage>>();
  private cpu: Promise<unknown> = Promise.resolve();
  private downloads = 0;
  private readonly waiters: Array<() => void> = [];
  private readonly fetchImpl: FetchLike;
  private readonly listAlbum: (ref: AlbumRef, fetchImpl: FetchLike) => Promise<AlbumListing>;
  private readonly now: () => number;
  private readonly log: (m: string) => void;
  private readonly retryDelays: number[];
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly opts: ScreensaverServiceOptions) {
    this.source = opts.album ? 'album' : opts.demo ? 'demo' : 'none';
    this.fetchImpl = opts.fetchImpl ?? ((u, i) => fetch(u, i));
    this.listAlbum = opts.listAlbum ?? fetchAlbum;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((m) => console.warn(m));
    this.retryDelays = opts.retryDelaysMs ?? RETRY_DELAYS_MS;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.memory = new LruCache<ProcessedImage>({
      ...(opts.memory ?? { maxEntries: 300, maxBytes: 48 * 1024 * 1024 }),
      sizeOf: (p) => p.body.length + 64,
    });
    if (this.source === 'demo') {
      for (let i = 0; i < DEMO_PHOTO_COUNT; i++) {
        const s = demoPhotoSize(i);
        const fit = fitSize(s.w, s.h, SIZE_EDGE.full);
        this.entries.push({ id: photoId('demo', String(i)), w: fit.w, h: fit.h, demoIndex: i });
      }
      this.byId = new Map(this.entries.map((e) => [e.id, e]));
      this.updatedAt = this.now();
    }
  }

  get enabled(): boolean {
    return this.source !== 'none';
  }

  /** Initial fetch + periodic refresh (album only). */
  start(): void {
    if (this.source !== 'album' || this.timer) return;
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), this.opts.refreshMs ?? ALBUM_REFRESH_MS);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Refetch the album list. On failure the last good list is kept. */
  refresh(): Promise<void> {
    const album = this.opts.album;
    if (!album) return Promise.resolve();
    this.refreshing ??= (async () => {
      let ok = false;
      try {
        const listing = await this.listAlbum(album, this.fetchImpl);
        const next: Entry[] = [];
        const seen = new Set<string>();
        for (const p of listing.photos) {
          const id = photoId(album.token, p.key);
          if (seen.has(id)) continue;
          seen.add(id);
          const fit = fitSize(p.w, p.h, SIZE_EDGE.full);
          next.push({ id, w: fit.w, h: fit.h, src: p });
        }
        this.entries = next;
        this.byId = new Map(next.map((e) => [e.id, e]));
        this.updatedAt = this.now();
        this.error = null;
        this.log(`[screensaver] album: ${next.length} photos (${listing.api})`);
        ok = true;
      } catch (err) {
        const status = err instanceof AlbumError ? err.status : 0;
        this.error = status === 404 ? 'not_found' : 'unreachable';
        this.log(
          `[screensaver] album refresh failed (${status ? `HTTP ${status}` : 'network'}); keeping ${this.entries.length} photos`,
        );
      } finally {
        this.listGen++;
        this.refreshing = null;
      }
      if (ok) this.prewarm();
    })();
    return this.refreshing;
  }

  /** Wait for the first refresh (tests / first request). */
  async ready(): Promise<void> {
    if (this.refreshing) await this.refreshing;
  }

  list(): PhotoList {
    return {
      source: this.source,
      photos: this.entries.filter((e) => !this.unservable.has(e.id)).map(({ id, w, h }) => ({ id, w, h })),
      updatedAt: this.updatedAt,
      error: this.error,
    };
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  /**
   * Resized image for a known id, or null for unknown ids. Throws
   * PhotoUnavailableError ('unsupported' = permanent, 'unavailable' =
   * transient, try again soon). Failures are never cached.
   */
  async getPhoto(id: string, size: PhotoSize): Promise<ProcessedImage | null> {
    if (!PHOTO_ID_RE.test(id) || !this.byId.has(id)) return null;
    const key = `${id}-${size}`;
    const hit = this.memory.get(key);
    if (hit) return hit;
    let p = this.inflight.get(key);
    if (!p) {
      p = this.produce(id, size, key).finally(() => this.inflight.delete(key));
      this.inflight.set(key, p);
    }
    return p;
  }

  private async produce(id: string, size: PhotoSize, key: string): Promise<ProcessedImage> {
    const disk = this.opts.disk ?? null;
    const cached = disk ? await disk.get(key) : null;
    if (cached) {
      const kind = renderableType(cached);
      // A cache file that isn't an image (truncated, corrupt) is ignored and refetched.
      if (kind) {
        const img = { contentType: `image/${kind}`, body: cached, w: 0, h: 0 };
        this.memory.set(key, img);
        return img;
      }
    }
    let img: ProcessedImage;
    try {
      img = await this.processFrom(id, size, size);
    } catch (err) {
      if (size === 'full' || err instanceof PhotoGoneError) throw this.classify(id, err);
      // Thumb / blur: fall back to the full derivative and resize it here.
      try {
        img = await this.fallbackFromFull(id, size);
      } catch (err2) {
        throw this.classify(id, err2, err);
      }
    }
    this.memory.set(key, img);
    if (disk) await disk.set(key, img.body);
    return img;
  }

  /** Download the `from` derivative and process it to `size`. */
  private async processFrom(id: string, from: PhotoSize, size: PhotoSize): Promise<ProcessedImage> {
    const source = await this.sourceBytes(id, from);
    const kind = sniffType(source);
    if (kind === 'heic') throw new UnsupportedError('unsupported image type heic');
    try {
      return await this.onCpu(() => processImage(source, size));
    } catch (err) {
      // Decode failures (truncated download) are worth retrying; other formats are not.
      throw kind === 'jpeg' ? new TransientError(`decode failed`) : new UnsupportedError(String((err as Error).message));
    }
  }

  private async fallbackFromFull(id: string, size: PhotoSize): Promise<ProcessedImage> {
    const full = await this.getPhoto(id, 'full');
    if (!full) throw new PhotoGoneError();
    try {
      const img = await this.onCpu(() => processImage(full.body, size));
      if (renderableType(img.body)) return img;
    } catch {
      // fall through: serve the full image as-is when the browser can render it
    }
    const kind = renderableType(full.body);
    if (!kind) throw new TransientError('full derivative is not an image');
    return { contentType: `image/${kind}`, body: full.body, w: full.w, h: full.h };
  }

  /** Map an internal error to PhotoUnavailableError; remembers permanent failures for the list. */
  private classify(id: string, err: unknown, earlier?: unknown): PhotoUnavailableError {
    if (err instanceof PhotoGoneError) return new PhotoUnavailableError('gone');
    if (err instanceof PhotoUnavailableError && err.kind === 'gone') return err;
    const unsupported = (e: unknown) =>
      e instanceof UnsupportedError || (e instanceof PhotoUnavailableError && e.kind === 'unsupported');
    // Permanent only when every attempt said "unsupported format".
    const permanent = unsupported(err) && (earlier === undefined || unsupported(earlier));
    if (permanent) {
      this.unservable.add(id);
      return new PhotoUnavailableError('unsupported');
    }
    return new PhotoUnavailableError('unavailable');
  }

  private async sourceBytes(id: string, size: PhotoSize): Promise<Buffer> {
    const entry = this.byId.get(id);
    if (!entry) throw new PhotoGoneError();
    if (entry.demoIndex !== undefined) {
      const i = entry.demoIndex;
      return this.onCpu(() => generateDemoPhoto(i));
    }
    const gen = this.listGen;
    try {
      return await this.download(entry, size);
    } catch (err) {
      const status = err instanceof AlbumError ? err.status : 0;
      if (status !== 401 && status !== 403 && status !== 404 && status !== 410) throw err;
      // Apple's asset URLs expire: get a fresh listing (coalesced) and retry once.
      await this.refreshForStaleUrl(gen);
      const fresh = this.byId.get(id);
      if (!fresh) throw new PhotoGoneError();
      return this.download(fresh, size);
    }
  }

  /**
   * Refresh after an expired URL. Joins a running refresh; otherwise starts
   * one unless the listing already changed since the failed download began
   * or a stale-URL refresh ran in the last STALE_URL_REFRESH_MS. A burst of
   * failures therefore causes at most one refresh, and every failure still
   * retries once with whatever URL the listing now has.
   */
  private async refreshForStaleUrl(genAtStart: number): Promise<void> {
    if (this.refreshing) {
      await this.refreshing;
      return;
    }
    if (this.listGen !== genAtStart) return;
    if (this.lastStaleRefresh !== null && this.now() - this.lastStaleRefresh < STALE_URL_REFRESH_MS) return;
    this.lastStaleRefresh = this.now();
    await this.refresh();
  }

  /** One origin download, with retries + backoff for transient failures. */
  private async download(entry: Entry, size: PhotoSize): Promise<Buffer> {
    const d = size === 'full' ? entry.src!.full : entry.src!.thumb;
    for (let attempt = 0; ; attempt++) {
      let err: unknown;
      await this.acquire();
      try {
        const body = (await downloadImage(d.url, this.fetchImpl)).body;
        const kind = sniffType(body);
        if (kind === 'heic' || renderableType(body)) return body;
        // An error page answered with 200 (rate limiting, captive proxy…).
        err = new TransientError('origin returned non-image bytes');
      } catch (e) {
        err = e;
      } finally {
        this.release();
      }
      const delay = this.retryDelays[attempt];
      if (delay === undefined || !isTransient(err)) throw err;
      await this.sleep(delay);
    }
  }

  /**
   * Background: fetch thumbnails for the current listing (bounded), so the
   * Photos grid finds them cached. Shares the download limit and in-flight
   * dedupe with real requests; never throws.
   */
  private prewarm(): void {
    if (!this.opts.prewarm || this.source !== 'album') return;
    const gen = this.listGen;
    const ids = this.entries.slice(0, PREWARM_MAX).map((e) => e.id);
    let i = 0;
    const worker = async (): Promise<void> => {
      while (i < ids.length && gen === this.listGen && !this.stopped) {
        const id = ids[i++]!;
        if (this.memory.has(`${id}-thumb`)) continue;
        await this.getPhoto(id, 'thumb').catch(() => undefined);
      }
    };
    const t = setTimeout(() => {
      for (let w = 0; w < PREWARM_WORKERS; w++) void worker();
    }, this.opts.prewarmDelayMs ?? PREWARM_DELAY_MS);
    t.unref?.();
  }

  private acquire(): Promise<void> {
    if (this.downloads < MAX_PARALLEL_DOWNLOADS) {
      this.downloads++;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next) next();
    else this.downloads--;
  }

  /** Decode/encode runs one at a time, so a burst of thumbnails can't stall the event loop for long. */
  private onCpu<T>(fn: () => T): Promise<T> {
    const run = this.cpu.then(
      () => new Promise<T>((resolve, reject) => setImmediate(() => {
        try {
          resolve(fn());
        } catch (err) {
          reject(err);
        }
      })),
    );
    this.cpu = run.catch(() => undefined);
    return run;
  }
}
