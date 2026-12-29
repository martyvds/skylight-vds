import { useEffect, useMemo } from 'react';
import { clearCache, type StorageLike } from './cache';
import { demoCalendar } from './demo';
import type { CalendarData, UiConfig } from './types';
import { useResource, type Resource } from './useResource';

/** Calendar view refresh interval (also refetches on calendar entity changes and on reconnect). */
export const CALENDAR_REFRESH_MS = 5 * 60_000;

/** How many fetched ranges keep a localStorage cache entry (most recent first). */
export const MAX_CACHED_RANGES = 8;
const RANGES_KEY = 'skylight.calendarRanges';

/** BFF path for a range. Bounds are absolute instants (local midnights as ISO). */
export function calendarRangePath(start: Date, end: Date): string {
  const q = new URLSearchParams({ start: start.toISOString(), end: end.toISOString() });
  return `api/calendar?${q.toString()}`;
}

/** Move `path` to the front of the LRU list; returns the new list and the evicted paths. */
export function touchRange(list: readonly string[], path: string, max = MAX_CACHED_RANGES): { list: string[]; evicted: string[] } {
  const next = [path, ...list.filter((p) => p !== path)];
  return { list: next.slice(0, max), evicted: next.slice(max) };
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/** Record that `path` was used and drop the cache of ranges that fell off the list. */
export function rememberRange(path: string, storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    let list: string[] = [];
    const raw: unknown = JSON.parse(storage.getItem(RANGES_KEY) ?? '[]');
    if (Array.isArray(raw)) list = raw.filter((x): x is string => typeof x === 'string');
    const r = touchRange(list, path);
    storage.setItem(RANGES_KEY, JSON.stringify(r.list));
    for (const p of r.evicted) clearCache(p, storage);
  } catch {
    /* best effort */
  }
}

/** Events for [start, end), cached per range and refreshed periodically. */
export function useCalendarRange(config: UiConfig, start: Date, end: Date): Resource<CalendarData> {
  const path = calendarRangePath(start, end);
  useEffect(() => rememberRange(path), [path]);
  const s = start.getTime();
  const e = end.getTime();
  const fallback = useMemo(() => () => demoCalendar(new Date(s), new Date(e)), [s, e]);
  return useResource<CalendarData>(path, {
    intervalMs: CALENDAR_REFRESH_MS,
    entities: config.calendars.map((c) => c.entity_id),
    fallback,
  });
}
