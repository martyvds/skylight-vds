import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { readCache, writeCache } from './cache';
import { useEntityChanges } from './LiveContext';
import { reportFetch } from './connectivity';

export type ResourceStatus = 'loading' | 'live' | 'stale' | 'offline';

export interface Resource<T> {
  data: T | null;
  status: ResourceStatus;
  /** Epoch ms of the data currently shown. */
  updatedAt: number | null;
  error: string | null;
  refresh: () => void;
  /** Local (optimistic) update; also persisted to the cache. */
  mutate: (updater: (prev: T) => T) => void;
}

interface Options<T> {
  /** Poll interval in ms (fallback when live events are unavailable). */
  intervalMs?: number;
  /** HA entities whose changes should trigger a refetch. */
  entities?: string[];
  /** Used when the BFF is unreachable and nothing is cached. */
  fallback?: () => T;
  enabled?: boolean;
}

interface State<T> {
  path: string;
  data: T | null;
  updatedAt: number | null;
  status: ResourceStatus;
}

function initialState<T>(path: string): State<T> {
  const cached = readCache<T>(path);
  return { path, data: cached?.data ?? null, updatedAt: cached?.savedAt ?? null, status: cached ? 'stale' : 'loading' };
}

/**
 * Fetch a BFF resource with stale-while-revalidate semantics backed by
 * localStorage: cached data renders instantly (marked stale), and keeps
 * rendering (marked offline) if the BFF can't be reached.
 */
export function useResource<T>(path: string, opts: Options<T> = {}): Resource<T> {
  const { intervalMs = 60_000, entities = [], fallback, enabled = true } = opts;
  const [state, setState] = useState(() => initialState<T>(path));
  // The path changed (e.g. the Calendar view moved to another range): show
  // that path's cache (or nothing) right away instead of the old path's data.
  // Adjusting state during render avoids one frame of mismatched data.
  let current = state;
  if (state.path !== path) {
    current = initialState<T>(path);
    setState(current);
  }
  const { data, updatedAt, status } = current;
  const [error, setError] = useState<string | null>(null);
  const inflight = useRef(0);
  const fallbackRef = useRef(fallback);
  fallbackRef.current = fallback;
  const dataRef = useRef(data);
  dataRef.current = data;

  const load = useCallback(async () => {
    if (!enabled) return;
    const ticket = ++inflight.current;
    try {
      const fresh = await api.get<T>(path);
      if (ticket !== inflight.current) return; // a newer request superseded this one
      const now = Date.now();
      setState({ path, data: fresh, updatedAt: now, status: 'live' });
      setError(null);
      writeCache(path, fresh, undefined, now);
      reportFetch(true);
    } catch (err) {
      if (ticket !== inflight.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      reportFetch(false);
      const fb = dataRef.current === null && fallbackRef.current ? fallbackRef.current() : null;
      setState((s) =>
        s.path !== path
          ? s
          : fb !== null
            ? { path, data: fb, updatedAt: Date.now(), status: 'offline' }
            : { ...s, status: 'offline' },
      );
    }
  }, [path, enabled]);

  useEffect(() => {
    void load();
    if (!enabled) return;
    const t = window.setInterval(() => void load(), intervalMs);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load, intervalMs, enabled]);

  useEntityChanges(entities, () => void load());

  const mutate = useCallback(
    (updater: (prev: T) => T) => {
      setState((s) => {
        if (s.data === null || s.path !== path) return s;
        const next = updater(s.data);
        writeCache(path, next);
        return { ...s, data: next };
      });
    },
    [path],
  );

  return { data, status, updatedAt, error, refresh: () => void load(), mutate };
}
