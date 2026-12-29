import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Bounded LRU map (by entry count and total bytes). Map iteration order is
 * insertion order, so re-inserting on access keeps the least recently used
 * entry first.
 */
export class LruCache<V> {
  private readonly map = new Map<string, V>();
  private total = 0;

  constructor(
    private readonly opts: {
      maxEntries: number;
      maxBytes: number;
      sizeOf: (v: V) => number;
      onEvict?: (key: string, v: V) => void;
    },
  ) {}

  get size(): number {
    return this.map.size;
  }
  get bytes(): number {
    return this.total;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  get(key: string): V | undefined {
    const v = this.map.get(key);
    if (v === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, v);
    return v;
  }

  set(key: string, v: V): void {
    const size = this.opts.sizeOf(v);
    if (this.map.has(key)) this.remove(key, false);
    // Too big to ever fit: don't store (and don't flush everything else for it).
    if (size > this.opts.maxBytes) return;
    this.map.set(key, v);
    this.total += size;
    while (this.map.size > this.opts.maxEntries || this.total > this.opts.maxBytes) {
      const oldest = this.map.keys().next().value as string;
      this.remove(oldest, true);
    }
  }

  delete(key: string): boolean {
    if (!this.map.has(key)) return false;
    this.remove(key, false);
    return true;
  }

  keys(): string[] {
    return [...this.map.keys()];
  }

  private remove(key: string, evicted: boolean): void {
    const v = this.map.get(key)!;
    this.map.delete(key);
    this.total -= this.opts.sizeOf(v);
    if (evicted) this.opts.onEvict?.(key, v);
  }
}

const KEY_RE = /^[a-z0-9_-]{1,80}$/;

/**
 * Bounded on-disk cache: one file per key in `dir`, LRU-evicted by count
 * and total bytes. The index is rebuilt from the directory on start (oldest
 * mtime first), so the bound holds across restarts.
 */
export class DiskCache {
  private index: LruCache<number>;
  private ready: Promise<void> | null = null;
  private disabled = false;

  constructor(
    readonly dir: string,
    readonly limits: { maxEntries: number; maxBytes: number },
    private readonly log: (m: string) => void = () => undefined,
  ) {
    this.index = new LruCache<number>({
      ...limits,
      sizeOf: (n) => n,
      onEvict: (key) => void fs.promises.unlink(this.file(key)).catch(() => undefined),
    });
  }

  get entries(): number {
    return this.index.size;
  }
  get bytes(): number {
    return this.index.bytes;
  }

  private file(key: string): string {
    return path.join(this.dir, `${key}.bin`);
  }

  init(): Promise<void> {
    this.ready ??= (async () => {
      try {
        await fs.promises.mkdir(this.dir, { recursive: true });
        const names = await fs.promises.readdir(this.dir);
        const found: Array<{ key: string; size: number; mtime: number }> = [];
        for (const n of names) {
          const full = path.join(this.dir, n);
          if (n.endsWith('.tmp')) {
            await fs.promises.unlink(full).catch(() => undefined);
            continue;
          }
          const key = n.replace(/\.bin$/, '');
          if (!n.endsWith('.bin') || !KEY_RE.test(key)) continue;
          const st = await fs.promises.stat(full).catch(() => null);
          if (st?.isFile()) found.push({ key, size: st.size, mtime: st.mtimeMs });
        }
        found.sort((a, b) => a.mtime - b.mtime);
        for (const f of found) this.index.set(f.key, f.size);
      } catch (err) {
        this.disabled = true;
        this.log(`[screensaver] disk cache disabled: ${(err as NodeJS.ErrnoException).code ?? 'error'}`);
      }
    })();
    return this.ready;
  }

  async get(key: string): Promise<Buffer | null> {
    if (!KEY_RE.test(key)) return null;
    await this.init();
    if (this.disabled || this.index.get(key) === undefined) return null;
    try {
      const buf = await fs.promises.readFile(this.file(key));
      const t = new Date();
      void fs.promises.utimes(this.file(key), t, t).catch(() => undefined);
      return buf;
    } catch {
      this.index.delete(key);
      return null;
    }
  }

  async set(key: string, body: Buffer): Promise<void> {
    if (!KEY_RE.test(key)) return;
    await this.init();
    if (this.disabled || body.length > this.limits.maxBytes) return;
    const tmp = `${this.file(key)}.${process.pid}.tmp`;
    try {
      await fs.promises.writeFile(tmp, body);
      await fs.promises.rename(tmp, this.file(key));
      this.index.set(key, body.length);
    } catch {
      await fs.promises.unlink(tmp).catch(() => undefined);
    }
  }
}

/**
 * Where the disk cache lives: SCREENSAVER_CACHE_DIR, else
 * /data/screensaver-cache inside the add-on (/data/options.json exists or
 * /data is writable), else <tmpdir>/skylight-screensaver-cache.
 */
export function resolveCacheDir(
  env: NodeJS.ProcessEnv = process.env,
  probe: { exists: (p: string) => boolean; writable: (p: string) => boolean } = {
    exists: (p) => fs.existsSync(p),
    writable: (p) => {
      try {
        fs.accessSync(p, fs.constants.W_OK);
        return true;
      } catch {
        return false;
      }
    },
  },
): string {
  if (env.SCREENSAVER_CACHE_DIR) return env.SCREENSAVER_CACHE_DIR;
  if (probe.exists('/data/options.json') || (probe.exists('/data') && probe.writable('/data'))) {
    return '/data/screensaver-cache';
  }
  return path.join(os.tmpdir(), 'skylight-screensaver-cache');
}
