import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { StorageLike } from './cache';
import type { CalendarEvent } from './types';

/**
 * Device-local calendar visibility. The *hidden* set is stored (not the
 * visible one) so calendars added later, e.g. by calendars_auto, default to
 * visible. Ids not in the current calendar list are kept but ignored, so a
 * calendar that is briefly missing (HA restart, failed discovery) keeps its
 * hidden state when it comes back.
 */
export const HIDDEN_CALENDARS_KEY = 'skylight.hiddenCalendars';

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/** Parse the stored value. Anything that isn't a JSON array of strings yields []. */
export function parseHidden(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    const out: string[] = [];
    for (const x of v) {
      if (typeof x === 'string' && x.length > 0 && !out.includes(x)) out.push(x);
    }
    return out;
  } catch {
    return [];
  }
}

export function loadHidden(storage: StorageLike | null = defaultStorage()): string[] {
  if (!storage) return [];
  try {
    return parseHidden(storage.getItem(HIDDEN_CALENDARS_KEY));
  } catch {
    return [];
  }
}

/** Persist the hidden set; an empty set removes the key. Storage errors are ignored. */
export function saveHidden(hidden: readonly string[], storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    if (hidden.length === 0) storage.removeItem(HIDDEN_CALENDARS_KEY);
    else storage.setItem(HIDDEN_CALENDARS_KEY, JSON.stringify(hidden));
  } catch {
    /* quota exceeded / private mode: keep the in-memory state */
  }
}

/** Return a new hidden list with `id` toggled. */
export function toggleHidden(hidden: readonly string[], id: string): string[] {
  return hidden.includes(id) ? hidden.filter((x) => x !== id) : [...hidden, id];
}

/** Hidden ids that belong to a currently known calendar (unknown ids are ignored). */
export function activeHidden(hidden: readonly string[], known: readonly { entity_id: string }[]): string[] {
  return hidden.filter((id) => known.some((c) => c.entity_id === id));
}

/** Drop events from hidden calendars. Returns the input array when nothing is hidden. */
export function filterEvents<T extends Pick<CalendarEvent, 'calendar'>>(events: T[], hidden: readonly string[]): T[] {
  if (hidden.length === 0) return events;
  const set = new Set(hidden);
  return events.filter((ev) => !set.has(ev.calendar));
}

interface CalendarFilterValue {
  hidden: string[];
  isHidden: (id: string) => boolean;
  toggle: (id: string) => void;
  showAll: () => void;
}

const CalendarFilterCtx = createContext<CalendarFilterValue>({
  hidden: [],
  isHidden: () => false,
  toggle: () => undefined,
  showAll: () => undefined,
});

/** Shares the hidden set between the Home calendar card and the Calendar view. */
export function CalendarFilterProvider({ children }: { children: ReactNode }) {
  const [hidden, setHidden] = useState<string[]>(() => loadHidden());

  const update = useCallback((fn: (prev: string[]) => string[]) => {
    setHidden((prev) => {
      const next = fn(prev);
      saveHidden(next);
      return next;
    });
  }, []);

  // Another tab or window of the dashboard changed the selection.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === HIDDEN_CALENDARS_KEY || e.key === null) setHidden(loadHidden());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const toggle = useCallback((id: string) => update((prev) => toggleHidden(prev, id)), [update]);
  const showAll = useCallback(() => update(() => []), [update]);

  const value = useMemo<CalendarFilterValue>(
    () => ({ hidden, isHidden: (id) => hidden.includes(id), toggle, showAll }),
    [hidden, toggle, showAll],
  );
  return <CalendarFilterCtx.Provider value={value}>{children}</CalendarFilterCtx.Provider>;
}

export function useCalendarFilter(): CalendarFilterValue {
  return useContext(CalendarFilterCtx);
}
