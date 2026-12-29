import { createHash } from 'node:crypto';
import type { AlbumRef } from './album.js';
import { DiskCache, LruCache } from './cache.js';
import { AlbumError, downloadImage, fetchAlbum, type AlbumListing, type AlbumPhoto, type FetchLike } from './icloud.js';
import {
  DEMO_PHOTO_COUNT,
  demoPhotoSize,
  fitSize,
  generateDemoPhoto,
  ImageError,
  processImage,
  SIZE_EDGE,
  sniffType,
  type PhotoSize,
  type ProcessedImage,
} from './image.js';

export const ALBUM_REFRESH_MS = 30 * 60_000;
/** After an image URL fails (Apple URLs expire), refetch the list at most this often. */
const STALE_URL_REFRESH_MS = 60_000;
const MAX_PARALLEL_DOWNLOADS = 4;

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
  private lastRefreshAttempt = 0;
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

  constructor(private readonly opts: ScreensaverServiceOptions) {
    this.source = opts.album ? 'album' : opts.demo ? 'demo' : 'none';
    this.fetchImpl = opts.fetchImpl ?? ((u, i) => fetch(u, i));
    this.listAlbum = opts.listAlbum ?? fetchAlbum;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((m) => console.warn(m));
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
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Refetch the album list. On failure the last good list is kept. */
  refresh(): Promise<void> {
    const album = this.opts.album;
    if (!album) return Promise.resolve();
    this.refreshing ??= (async () => {
      this.lastRefreshAttempt = this.now();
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
      } catch (err) {
        const status = err instanceof AlbumError ? err.status : 0;
        this.error = status === 404 ? 'not_found' : 'unreachable';
        this.log(
          `[screensaver] album refresh failed (${status ? `HTTP ${status}` : 'network'}); keeping ${this.entries.length} photos`,
        );
      } finally {
        this.refreshing = null;
      }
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
      photos: this.entries.map(({ id, w, h }) => ({ id, w, h })),
      updatedAt: this.updatedAt,
      error: this.error,
    };
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  /** Resized image for a known id, or null for unknown ids. */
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
      const kind = sniffType(cached);
      const img = { contentType: `image/${kind ?? 'jpeg'}`, body: cached, w: 0, h: 0 };
      this.memory.set(key, img);
      return img;
    }
    const source = await this.sourceBytes(id, size);
    const img = await this.onCpu(() => processImage(source, size));
    this.memory.set(key, img);
    if (disk) await disk.set(key, img.body);
    return img;
  }

  private async sourceBytes(id: string, size: PhotoSize): Promise<Buffer> {
    const entry = this.byId.get(id);
    if (!entry) throw new ImageError('photo no longer in the album');
    if (entry.demoIndex !== undefined) {
      const i = entry.demoIndex;
      return this.onCpu(() => generateDemoPhoto(i));
    }
    try {
      return await this.download(entry, size);
    } catch (err) {
      // Apple's asset URLs expire: refetch the list once and retry.
      const status = err instanceof AlbumError ? err.status : 0;
      if ((status === 401 || status === 403 || status === 404 || status === 410) && this.now() - this.lastRefreshAttempt > STALE_URL_REFRESH_MS) {
        await this.refresh();
        const fresh = this.byId.get(id);
        if (fresh) return this.download(fresh, size);
      }
      throw err;
    }
  }

  private async download(entry: Entry, size: PhotoSize): Promise<Buffer> {
    const d = size === 'full' ? entry.src!.full : entry.src!.thumb;
    await this.acquire();
    try {
      return (await downloadImage(d.url, this.fetchImpl)).body;
    } finally {
      this.release();
    }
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
