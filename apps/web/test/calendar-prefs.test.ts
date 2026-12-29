import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StorageLike } from '../src/lib/cache';
import {
  ACTIVITY_EVENTS,
  CALENDAR_MODE_KEY,
  idleTimeoutMs,
  loadCalendarMode,
  saveCalendarMode,
  startIdleTimer,
} from '../src/lib/calendarPrefs';

function memoryStorage(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
}

describe('view persistence', () => {
  it('defaults to week and round-trips day / week / month', () => {
    const s = memoryStorage();
    expect(loadCalendarMode(s)).toBe('week');
    for (const m of ['day', 'month', 'week'] as const) {
      saveCalendarMode(m, s);
      expect(s.map.get(CALENDAR_MODE_KEY)).toBe(m);
      expect(loadCalendarMode(s)).toBe(m);
    }
  });

  it('ignores unknown values and broken storage', () => {
    const s = memoryStorage();
    s.map.set(CALENDAR_MODE_KEY, 'year');
    expect(loadCalendarMode(s)).toBe('week');
    const broken: StorageLike = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => undefined,
    };
    expect(loadCalendarMode(broken)).toBe('week');
    expect(() => saveCalendarMode('month', broken)).not.toThrow();
    expect(loadCalendarMode(null)).toBe('week');
  });
});

describe('idleTimeoutMs', () => {
  it('uses the option, 0 disables, invalid falls back to 5 minutes', () => {
    expect(idleTimeoutMs(5)).toBe(300_000);
    expect(idleTimeoutMs(1)).toBe(60_000);
    expect(idleTimeoutMs(0)).toBe(0);
    expect(idleTimeoutMs(undefined)).toBe(300_000);
    expect(idleTimeoutMs(null)).toBe(300_000);
    expect(idleTimeoutMs(-3)).toBe(300_000);
    expect(idleTimeoutMs(Number.NaN)).toBe(300_000);
  });
});

describe('startIdleTimer (idle reset)', () => {
  let target: EventTarget;
  const timers = () => ({ setTimer: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimer: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>) });

  beforeEach(() => {
    vi.useFakeTimers();
    target = new EventTarget();
  });
  afterEach(() => vi.useRealTimers());

  it('fires once after the timeout without interaction', () => {
    const onIdle = vi.fn();
    const stop = startIdleTimer({ timeoutMs: 300_000, onIdle, target, ...timers() });
    vi.advanceTimersByTime(299_999);
    expect(onIdle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onIdle).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3_600_000);
    expect(onIdle).toHaveBeenCalledTimes(1); // waits for the next interaction
    stop();
  });

  it('every touch, pointer or key interaction restarts the countdown', () => {
    const onIdle = vi.fn();
    const stop = startIdleTimer({ timeoutMs: 300_000, onIdle, target, ...timers() });
    for (const type of ACTIVITY_EVENTS) {
      vi.advanceTimersByTime(200_000);
      target.dispatchEvent(new Event(type));
    }
    expect(onIdle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300_000);
    expect(onIdle).toHaveBeenCalledTimes(1);
    target.dispatchEvent(new Event('pointerdown')); // re-arms after firing
    vi.advanceTimersByTime(300_000);
    expect(onIdle).toHaveBeenCalledTimes(2);
    stop();
  });

  it('is disabled with 0 and stops cleanly', () => {
    const onIdle = vi.fn();
    startIdleTimer({ timeoutMs: 0, onIdle, target, ...timers() });
    vi.advanceTimersByTime(10 * 3_600_000);
    expect(onIdle).not.toHaveBeenCalled();

    const stop = startIdleTimer({ timeoutMs: 1000, onIdle, target, ...timers() });
    stop();
    target.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(10_000);
    expect(onIdle).not.toHaveBeenCalled();
  });
});
