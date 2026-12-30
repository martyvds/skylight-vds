/**
 * Which wall screen this browser is. The kiosk start URL carries
 * `?screen=<id>`; it is saved to localStorage so later reloads without the
 * parameter keep it. Without either, the screen is "default". An id that is
 * not configured in the add-on's `screens` option falls back to "default"
 * (the saved value is kept, so it works once that screen is configured).
 */
export const SCREEN_KEY = 'skylight-dashboard:screen';
export const DEFAULT_SCREEN = 'default';
export const SCREEN_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

interface StorageLike {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

export interface ResolvedScreen {
  /** Effective screen id (configured, or "default"). */
  id: string;
  /** What the URL / localStorage asked for (null = nothing). */
  requested: string | null;
  /** The requested id is not configured, so "default" is used. */
  fellBack: boolean;
}

export function resolveScreen(opts: {
  search: string;
  storage: StorageLike | null;
  /** Configured ids; undefined = not known yet (trust the request). */
  configured?: readonly string[];
}): ResolvedScreen {
  const q = new URLSearchParams(opts.search).get('screen');
  let requested: string | null = null;
  if (q !== null && SCREEN_ID_RE.test(q)) {
    requested = q;
    try {
      opts.storage?.setItem(SCREEN_KEY, q);
    } catch {
      /* private mode / quota */
    }
  } else {
    try {
      const saved = opts.storage?.getItem(SCREEN_KEY) ?? null;
      if (saved !== null && SCREEN_ID_RE.test(saved)) requested = saved;
    } catch {
      /* ignore */
    }
  }
  const want = requested ?? DEFAULT_SCREEN;
  if (opts.configured && !opts.configured.includes(want)) {
    return { id: DEFAULT_SCREEN, requested, fellBack: requested !== null };
  }
  return { id: want, requested, fellBack: false };
}

function safeStorage(): StorageLike | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function currentScreen(configured?: readonly string[]): ResolvedScreen {
  return resolveScreen({ search: window.location.search, storage: safeStorage(), configured });
}
