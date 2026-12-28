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

/**
 * Fetch a BFF resource with stale-while-revalidate semantics backed by
 * localStorage: cached data renders instantly (marked stale), and keeps
 * rendering (marked offline) if the BFF can't be reached.
 */
export function useResource<T>(path: string, opts: Options<T> = {}): Resource<T> {
  const { intervalMs = 60_000, entities = [], fallback, enabled = true } = opts;
  const cached = useRef(readCache<T>(path));
  const [data, setData] = useState<T | null>(cached.current?.data ?? null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(cached.current?.savedAt ?? null);
  const [status, setStatus] = useState<ResourceStatus>(cached.current ? 'stale' : 'loading');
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
      setData(fresh);
      setUpdatedAt(now);
      setStatus('live');
      setError(null);
      writeCache(path, fresh, undefined, now);
      reportFetch(true);
    } catch (err) {
      if (ticket !== inflight.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      reportFetch(false);
      if (dataRef.current === null && fallbackRef.current) {
        setData(fallbackRef.current());
        setUpdatedAt(Date.now());
      }
      setStatus('offline');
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
      setData((prev) => {
        if (prev === null) return prev;
        const next = updater(prev);
        writeCache(path, next);
        return next;
      });
    },
    [path],
  );

  return { data, status, updatedAt, error, refresh: () => void load(), mutate };
}
