import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTIVITY_EVENTS, startIdleTimer } from '../src/lib/calendarPrefs';
import { attachDismiss } from '../src/lib/dismiss';
import {
  attachTapSwallow,
  driftOffset,
  formatClock12,
  formatFullDate,
  idleStartMs,
  isQuietTime,
  parseHm,
  photoFit,
  ScreensaverController,
  screensaverLook,
  shuffle,
  ShuffleOrder,
  BadPhotos,
  SWALLOW_TAIL_MS,
  todayHighLow,
} from '../src/lib/screensaver';

const at = (h: number, m = 0) => new Date(2026, 0, 15, h, m);

describe('quiet hours', () => {
  it('parses HH:MM', () => {
    expect(parseHm('22:00')).toBe(1320);
    expect(parseHm('6:05')).toBe(365);
    expect(parseHm('24:00')).toBeNull();
    expect(parseHm('nope')).toBeNull();
  });

  it('wraps midnight (22:00–06:00)', () => {
    const q = (h: number, m = 0) => isQuietTime(at(h, m), '22:00', '06:00');
    expect(q(21, 59)).toBe(false);
    expect(q(22, 0)).toBe(true);
    expect(q(23, 30)).toBe(true);
    expect(q(0, 0)).toBe(true);
    expect(q(5, 59)).toBe(true);
    expect(q(6, 0)).toBe(false);
    expect(q(12, 0)).toBe(false);
  });

  it('same-day windows, equal bounds and invalid values', () => {
    expect(isQuietTime(at(13), '12:00', '14:00')).toBe(true);
    expect(isQuietTime(at(14), '12:00', '14:00')).toBe(false);
    expect(isQuietTime(at(3), '22:00', '22:00')).toBe(false);
    expect(isQuietTime(at(3), 'x', '06:00')).toBe(false);
  });

  it('picks the look per quiet mode, with a clock-only fallback when there are no photos', () => {
    expect(screensaverLook({ quiet: false, mode: 'clock', photoCount: 5 })).toBe('photos');
    expect(screensaverLook({ quiet: true, mode: 'clock', photoCount: 5 })).toBe('dim-clock');
    expect(screensaverLook({ quiet: true, mode: 'dim', photoCount: 5 })).toBe('dim-photos');
    expect(screensaverLook({ quiet: true, mode: 'off', photoCount: 5 })).toBe('photos');
    // zero photos (album empty / unreachable / not configured)
    expect(screensaverLook({ quiet: false, mode: 'clock', photoCount: 0 })).toBe('clock');
    expect(screensaverLook({ quiet: true, mode: 'dim', photoCount: 0 })).toBe('dim-clock');
    expect(screensaverLook({ quiet: true, mode: 'off', photoCount: 0 })).toBe('clock');
  });
});

describe('shuffled slideshow order', () => {
  it('shuffle is a permutation and does not mutate the input', () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const out = shuffle(ids, () => 0.3);
    expect([...out].sort()).toEqual(ids);
    expect(ids).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('shows every photo once per round and never repeats back to back', () => {
    let seed = 1;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const o = new ShuffleOrder(['a', 'b', 'c', 'd'], rand);
    let prev: string | null = null;
    for (let round = 0; round < 25; round++) {
      const seen = new Set<string>();
      for (let i = 0; i < 4; i++) {
        const id = o.next()!;
        expect(id).not.toBe(prev);
        prev = id;
        seen.add(id);
      }
      expect(seen.size).toBe(4);
    }
  });

  it('handles empty and changing sets', () => {
    const o = new ShuffleOrder([]);
    expect(o.next()).toBeNull();
    o.setIds(['x']);
    expect(o.next()).toBe('x');
    expect(o.next()).toBe('x');
    const p = new ShuffleOrder(['a', 'b', 'c'], () => 0);
    p.next();
    p.setIds(['c']);
    expect(p.next()).toBe('c');
  });

  it('remove() drops a failed photo from the set and the current round', () => {
    const o = new ShuffleOrder(['a', 'b', 'c'], () => 0);
    o.next();
    o.remove('b');
    o.remove('c');
    const seen = new Set(Array.from({ length: 6 }, () => o.next()));
    expect([...seen]).toEqual(['a']);
    o.remove('a');
    expect(o.next()).toBeNull();
  });
});

describe('BadPhotos (failed photos are skipped)', () => {
  it('marks, filters and expires after the TTL', () => {
    let t = 0;
    const b = new BadPhotos(1000, () => t);
    expect(b.has('x')).toBe(false);
    b.mark('x');
    expect(b.has('x')).toBe(true);
    expect(b.filter(['w', 'x', 'y'])).toEqual(['w', 'y']);
    t = 999;
    expect(b.has('x')).toBe(true);
    t = 1000;
    expect(b.has('x')).toBe(false);
    expect(b.filter(['x'])).toEqual(['x']);
  });
});

describe('ScreensaverController', () => {
  it('idle shows it (when allowed); a tap dismisses it', () => {
    const c = new ScreensaverController();
    expect(c.idle(false)).toBe(false);
    expect(c.visible).toBe(false);
    expect(c.idle(true)).toBe(true);
    expect(c.showReason).toBe('idle');
    expect(c.dismiss()).toBe(true);
    expect(c.visible).toBe(false);
    expect(c.dismiss()).toBe(false);
  });

  it('the HA helper starts it, a tap hides it until the helper turns on again', () => {
    const c = new ScreensaverController();
    expect(c.helper(null)).toEqual({ changed: false, rearmIdle: false });
    expect(c.helper(true)).toEqual({ changed: true, rearmIdle: false });
    expect(c.showReason).toBe('helper');
    c.dismiss();
    expect(c.helper(true).changed).toBe(false); // still on: stays dismissed
    expect(c.visible).toBe(false);
    c.helper(false);
    c.helper(true);
    expect(c.visible).toBe(true);
  });

  it('the helper turning off hides it (also an idle one) and restarts the idle countdown', () => {
    const c = new ScreensaverController();
    c.idle(true);
    c.helper(true); // HA took over
    expect(c.helper(false)).toEqual({ changed: true, rearmIdle: true });
    expect(c.visible).toBe(false);
    // Off while nothing is showing: no visual change, countdown still restarts.
    expect(c.helper(false)).toEqual({ changed: false, rearmIdle: false });
    c.helper(true);
    c.dismiss();
    expect(c.helper(false)).toEqual({ changed: false, rearmIdle: true });
  });

  it('Play slideshow shows it immediately and idle does not override the reason', () => {
    const c = new ScreensaverController();
    expect(c.play()).toBe(true);
    expect(c.showReason).toBe('manual');
    expect(c.idle(true)).toBe(false);
    expect(c.play()).toBe(false);
  });

  it('idle start needs a photo source and minutes > 0', () => {
    const base = { enabled: true, idleMinutes: 5, intervalSeconds: 15, quiet: { start: '22:00', end: '06:00', mode: 'clock' as const } };
    expect(idleStartMs(base)).toBe(300_000);
    expect(idleStartMs({ ...base, idleMinutes: 0 })).toBe(0);
    expect(idleStartMs({ ...base, enabled: false })).toBe(0);
    expect(idleStartMs(undefined)).toBe(0);
  });

  it('clock drift stays within range and changes every minute', () => {
    const seen = new Set<string>();
    for (let m = 0; m < 60; m++) {
      const d = driftOffset(m, 40);
      expect(Math.abs(d.x)).toBeLessThanOrEqual(40);
      expect(Math.abs(d.y)).toBeLessThanOrEqual(40);
      seen.add(`${d.x},${d.y}`);
    }
    expect(seen.size).toBeGreaterThan(30);
  });
});

/* ------------------------------ tap swallowing ------------------------------ */

function ev(type: string) {
  const e = new Event(type, { cancelable: true });
  const stop = vi.spyOn(e, 'stopPropagation');
  return { e, stop };
}

describe('attachTapSwallow', () => {
  let win: EventTarget;
  let t = 0;
  let active = false;
  let onDismiss: ReturnType<typeof vi.fn>;
  let dispose: () => void;

  beforeEach(() => {
    win = new EventTarget();
    t = 1_000;
    active = true;
    onDismiss = vi.fn(() => {
      active = false; // the overlay unmounts right away
    });
    dispose = attachTapSwallow({ win, isActive: () => active, onDismiss, now: () => t });
  });
  afterEach(() => dispose());

  it('the first press dismisses and is cancelled + stopped', () => {
    const down = ev('pointerdown');
    win.dispatchEvent(down.e);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(down.e.defaultPrevented).toBe(true);
    expect(down.stop).toHaveBeenCalled();
  });

  it('swallows the rest of the gesture (touchstart, touchend, mouse compat events, click)', () => {
    win.dispatchEvent(ev('pointerdown').e);
    for (const type of ['touchstart', 'mousedown', 'pointerup', 'touchend', 'mouseup']) {
      t += 30;
      const x = ev(type);
      win.dispatchEvent(x.e);
      expect(x.e.defaultPrevented, type).toBe(true);
      expect(x.stop, type).toHaveBeenCalled();
    }
    t += 100;
    const click = ev('click');
    win.dispatchEvent(click.e);
    expect(click.e.defaultPrevented).toBe(true);
    expect(click.stop).toHaveBeenCalled();
    expect(onDismiss).toHaveBeenCalledTimes(1);
    // The next, separate tap goes through normally.
    t += 50;
    const next = ev('click');
    win.dispatchEvent(next.e);
    expect(next.e.defaultPrevented).toBe(false);
    expect(next.stop).not.toHaveBeenCalled();
  });

  it('a long press still swallows its click; after the tail window input is normal again', () => {
    win.dispatchEvent(ev('touchstart').e);
    t += 1_800; // finger held
    win.dispatchEvent(ev('touchend').e);
    t += SWALLOW_TAIL_MS - 10;
    const click = ev('click');
    win.dispatchEvent(click.e);
    expect(click.e.defaultPrevented).toBe(true);

    win.dispatchEvent(ev('pointerdown').e); // inactive now: a normal tap
    const late = ev('pointerdown');
    t += 5_000;
    win.dispatchEvent(late.e);
    expect(late.e.defaultPrevented).toBe(false);
  });

  it('does nothing while the screensaver is hidden', () => {
    active = false;
    const down = ev('pointerdown');
    const click = ev('click');
    win.dispatchEvent(down.e);
    win.dispatchEvent(click.e);
    expect(onDismiss).not.toHaveBeenCalled();
    expect(down.e.defaultPrevented).toBe(false);
    expect(click.e.defaultPrevented).toBe(false);
  });

  it('a key press dismisses too', () => {
    const k = ev('keydown');
    win.dispatchEvent(k.e);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(k.e.defaultPrevented).toBe(true);
  });

  it('registers non-passive capture listeners (so preventDefault works on touch)', () => {
    const spy = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const off = attachTapSwallow({ win: spy, isActive: () => false, onDismiss: () => undefined });
    for (const call of spy.addEventListener.mock.calls) expect(call[2]).toEqual({ capture: true, passive: false });
    expect(spy.addEventListener.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining(['pointerdown', 'touchstart', 'click', 'touchend']));
    off();
    expect(spy.removeEventListener).toHaveBeenCalledTimes(spy.addEventListener.mock.calls.length);
  });

  it('runs before the popover dismiss helper (document capture), which never sees the dismissing tap', () => {
    // Capture order in the DOM: window → document → … → target. Simulate it:
    // stop at the first node whose listener called stopPropagation.
    const doc = new EventTarget();
    const onClose = vi.fn();
    const off = attachDismiss({ doc, isInside: () => false, onClose });
    const propagate = (type: string) => {
      const x = ev(type);
      for (const node of [win, doc]) {
        node.dispatchEvent(x.e);
        if (x.stop.mock.calls.length > 0) break;
      }
      return x;
    };
    const first = propagate('pointerdown'); // dismisses the screensaver
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(first.e.defaultPrevented).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    t += 5_000;
    propagate('pointerdown'); // a later, normal tap outside the popover closes it
    expect(onClose).toHaveBeenCalledTimes(1);
    off();
  });
});

/* ------------------------------ idle timer ------------------------------ */

describe('idle timer drives the screensaver', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const timers = { setTimer: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimer: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>) };

  it('shows after N idle minutes; browsing (Photos grid / viewer taps, swipes, keys) keeps it away', () => {
    const target = new EventTarget();
    const c = new ScreensaverController();
    const stop = startIdleTimer({ timeoutMs: idleStartMs({ enabled: true, idleMinutes: 5, intervalSeconds: 15, quiet: { start: '22:00', end: '06:00', mode: 'clock' } }), onIdle: () => c.idle(true), target, ...timers });
    // 20 minutes of browsing: a tap/swipe/key every 2 minutes.
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(120_000);
      target.dispatchEvent(new Event(ACTIVITY_EVENTS[i % ACTIVITY_EVENTS.length]!));
    }
    expect(c.visible).toBe(false);
    vi.advanceTimersByTime(299_999);
    expect(c.visible).toBe(false);
    vi.advanceTimersByTime(1);
    expect(c.visible).toBe(true);
    stop();
  });

  it('runs independently of the calendar idle reset', () => {
    const target = new EventTarget();
    const calendarReset = vi.fn();
    const c = new ScreensaverController();
    const a = startIdleTimer({ timeoutMs: 2 * 60_000, onIdle: calendarReset, target, ...timers });
    const b = startIdleTimer({ timeoutMs: 5 * 60_000, onIdle: () => c.idle(true), target, ...timers });
    vi.advanceTimersByTime(2 * 60_000);
    expect(calendarReset).toHaveBeenCalledTimes(1);
    expect(c.visible).toBe(false);
    vi.advanceTimersByTime(3 * 60_000);
    expect(c.visible).toBe(true);
    a();
    b();
  });
});

/* ------------------------------ overlay helpers ------------------------------ */

describe('screensaver overlay helpers', () => {
  it('formats a 12-hour clock with AM/PM and the full date', () => {
    expect(formatClock12(new Date(2026, 11, 29, 14, 43)).replace(/\s/g, ' ')).toBe('2:43 PM');
    expect(formatClock12(new Date(2026, 11, 29, 0, 5)).replace(/\s/g, ' ')).toBe('12:05 AM');
    expect(formatFullDate(new Date(2026, 11, 29, 14, 43))).toBe('Tuesday, December 29');
  });

  it("takes today's high/low from daily, falling back to a daily forecast entry", () => {
    const now = new Date(2026, 11, 29, 14, 43);
    const daily = [
      { date: '2026-12-28', condition: 'sunny', high: 50, low: 30, precipitation_probability: null, source: 'daily' as const },
      { date: '2026-12-29', condition: 'sunny', high: 44, low: 16, precipitation_probability: null, source: 'daily' as const },
    ];
    expect(todayHighLow({ daily, forecast: [], forecastType: 'daily' }, now)).toEqual({ high: 44, low: 16 });

    const forecast = [
      {
        datetime: new Date(2026, 11, 29, 12).toISOString(),
        condition: 'cloudy',
        temperature: 41,
        templow: 20,
        precipitationProbability: null,
      },
    ];
    expect(todayHighLow({ forecast, forecastType: 'daily' }, now)).toEqual({ high: 41, low: 20 });
    expect(todayHighLow({ forecast, forecastType: 'hourly' }, now)).toEqual({ high: null, low: null });
    expect(todayHighLow({ daily: [], forecast: [] }, now)).toEqual({ high: null, low: null });
  });

  it('covers the screen with near-16:9 landscape photos, contains portrait/odd ratios', () => {
    expect(photoFit({ w: 1280, h: 720 })).toBe('cover');
    expect(photoFit({ w: 1280, h: 853 })).toBe('cover'); // 3:2
    expect(photoFit({ w: 1280, h: 960 })).toBe('cover'); // 4:3
    expect(photoFit({ w: 960, h: 1280 })).toBe('contain'); // portrait
    expect(photoFit({ w: 1280, h: 400 })).toBe('contain'); // panorama
    expect(photoFit({ w: 1280, h: 1280 })).toBe('contain'); // square
    expect(photoFit({ w: 0, h: 0 })).toBe('contain');
  });

  it('burn-in drift for the overlay stays small', () => {
    for (let m = 0; m < 60; m++) {
      const d = driftOffset(m, 6);
      expect(Math.abs(d.x)).toBeLessThanOrEqual(6);
      expect(Math.abs(d.y)).toBeLessThanOrEqual(6);
    }
  });
});
