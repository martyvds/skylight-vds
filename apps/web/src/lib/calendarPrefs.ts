/**
 * Calendar view preferences and idle reset. Device-local like the hidden
 * calendar set (see calendarFilter.tsx).
 */
import type { StorageLike } from './cache';
import { CALENDAR_MODES, type CalendarMode } from './calendarDates';

/** localStorage key of the chosen Day / Week / Month mode. */
export const CALENDAR_MODE_KEY = 'skylight.calendarView';
export const DEFAULT_CALENDAR_MODE: CalendarMode = 'week';

/** Default idle reset (minutes); the add-on option calendar_idle_reset_minutes overrides it. */
export const DEFAULT_IDLE_RESET_MINUTES = 5;

/** Interactions that count as "someone is using the screen". */
export const ACTIVITY_EVENTS = ['pointerdown', 'touchstart', 'mousedown', 'keydown', 'wheel'] as const;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function toCalendarMode(v: unknown): CalendarMode | null {
  return typeof v === 'string' && (CALENDAR_MODES as readonly string[]).includes(v) ? (v as CalendarMode) : null;
}

export function loadCalendarMode(storage: StorageLike | null = defaultStorage()): CalendarMode {
  try {
    return toCalendarMode(storage?.getItem(CALENDAR_MODE_KEY)) ?? DEFAULT_CALENDAR_MODE;
  } catch {
    return DEFAULT_CALENDAR_MODE;
  }
}

export function saveCalendarMode(mode: CalendarMode, storage: StorageLike | null = defaultStorage()): void {
  try {
    storage?.setItem(CALENDAR_MODE_KEY, mode);
  } catch {
    /* private mode / quota: keep the in-memory choice */
  }
}

/** Configured idle timeout in ms; 0 = disabled. Missing or invalid values use the default. */
export function idleTimeoutMs(minutes: number | null | undefined): number {
  const m = typeof minutes === 'number' && Number.isFinite(minutes) && minutes >= 0 ? minutes : DEFAULT_IDLE_RESET_MINUTES;
  return Math.round(m * 60_000);
}

export interface IdleTimerOptions {
  /** 0 or less disables the timer. */
  timeoutMs: number;
  onIdle: () => void;
  /** Where activity is observed (default: window). */
  target?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/** Dispose function; `poke()` counts as activity (restarts the countdown). */
export type IdleTimerHandle = (() => void) & { poke: () => void };

/**
 * Calls `onIdle` once after `timeoutMs` without activity, then waits for the
 * next interaction before arming again. Returns a dispose function.
 */
export function startIdleTimer({
  timeoutMs,
  onIdle,
  target = window,
  setTimer = (fn, ms) => window.setTimeout(fn, ms),
  clearTimer = (h) => window.clearTimeout(h as number),
}: IdleTimerOptions): IdleTimerHandle {
  if (!(timeoutMs > 0)) return Object.assign(() => undefined, { poke: () => undefined });
  let handle: unknown = null;
  const arm = () => {
    if (handle !== null) clearTimer(handle);
    handle = setTimer(() => {
      handle = null;
      onIdle();
    }, timeoutMs);
  };
  const opts: AddEventListenerOptions = { capture: true, passive: true };
  for (const t of ACTIVITY_EVENTS) target.addEventListener(t, arm, opts);
  arm();
  let stopped = false;
  const stop = () => {
    stopped = true;
    for (const t of ACTIVITY_EVENTS) target.removeEventListener(t, arm, opts);
    if (handle !== null) clearTimer(handle);
    handle = null;
  };
  // Activity the target can't observe (e.g. inside a same-origin iframe).
  return Object.assign(stop, { poke: () => (stopped ? undefined : arm()) });
}
