/** Tiny localStorage cache so the dashboard can show last-known data when offline. */

export interface CacheEntry<T> {
  data: T;
  savedAt: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

// Bump when BFF response shapes change so stale caches from older builds are ignored.
const PREFIX = 'skylight-dashboard:v2:';

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function readCache<T>(key: string, storage: StorageLike | null = defaultStorage()): CacheEntry<T> | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CacheEntry<T>;
    if (!parsed || typeof parsed.savedAt !== 'number' || !('data' in parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeCache<T>(
  key: string,
  data: T,
  storage: StorageLike | null = defaultStorage(),
  now: number = Date.now(),
): void {
  if (!storage) return;
  try {
    storage.setItem(PREFIX + key, JSON.stringify({ data, savedAt: now } satisfies CacheEntry<T>));
  } catch {
    // Quota exceeded or private mode: caching is best-effort.
  }
}

export function clearCache(key: string, storage: StorageLike | null = defaultStorage()): void {
  try {
    storage?.removeItem(PREFIX + key);
  } catch {
    /* ignore */
  }
}

/** Human-friendly age, e.g. "just now", "5 min ago", "2 h ago". */
export function formatAge(savedAt: number, now: number = Date.now()): string {
  const s = Math.max(0, Math.round((now - savedAt) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}
