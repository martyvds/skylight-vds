import { describe, expect, it } from 'vitest';
import { MAX_CALENDAR_RANGE_DAYS, parseRangeBound, resolveCalendarRange } from '../src/calendarRange.js';

const NOW = new Date(2026, 11, 29, 15, 30); // Tue Dec 29 2026, 15:30 local

describe('parseRangeBound', () => {
  it('parses YYYY-MM-DD as local midnight', () => {
    expect(parseRangeBound('2026-12-27')!.getTime()).toBe(new Date(2026, 11, 27).getTime());
  });

  it('parses ISO date-times with an offset', () => {
    expect(parseRangeBound('2026-12-27T05:00:00.000Z')!.toISOString()).toBe('2026-12-27T05:00:00.000Z');
    expect(parseRangeBound('2026-12-27T00:00:00-05:00')!.toISOString()).toBe('2026-12-27T05:00:00.000Z');
  });

  it('rejects junk, overflowing dates, offset-less date-times and non-strings', () => {
    for (const v of ['', 'tomorrow', '2026-02-31', '2026-13-01', '2026-12-27T00:00:00', '12/27/2026', '1e12', 123, ['2026-12-27'], null]) {
      expect(parseRangeBound(v), String(v)).toBeNull();
    }
  });
});

describe('resolveCalendarRange', () => {
  it('defaults to today + calendarDays without params', () => {
    const r = resolveCalendarRange({}, 7, NOW);
    expect(r).toEqual({ ok: true, custom: false, start: new Date(2026, 11, 29), end: new Date(2027, 0, 5) });
  });

  it('accepts a week and a full 6-week month grid', () => {
    const week = resolveCalendarRange({ start: '2026-12-27', end: '2027-01-03' }, 7, NOW);
    expect(week).toMatchObject({ ok: true, custom: true });
    const grid = resolveCalendarRange({ start: '2026-11-29', end: '2027-01-10' }, 7, NOW);
    expect(grid.ok).toBe(true);
  });

  it(`caps the span at ${MAX_CALENDAR_RANGE_DAYS} days (with 1 h DST slack)`, () => {
    const start = new Date('2026-10-04T04:00:00.000Z');
    const ok = new Date(start.getTime() + 42 * 86_400_000 + 3_600_000);
    expect(resolveCalendarRange({ start: start.toISOString(), end: ok.toISOString() }, 7, NOW).ok).toBe(true);
    const tooLong = new Date(ok.getTime() + 1);
    expect(resolveCalendarRange({ start: start.toISOString(), end: tooLong.toISOString() }, 7, NOW)).toEqual({
      ok: false,
      error: 'range must be at most 42 days',
    });
    expect(resolveCalendarRange({ start: '2026-01-01', end: '2026-12-31' }, 7, NOW).ok).toBe(false);
  });

  it('rejects one-sided, inverted, empty and malformed ranges', () => {
    expect(resolveCalendarRange({ start: '2026-12-27' }, 7, NOW).ok).toBe(false);
    expect(resolveCalendarRange({ end: '2026-12-27' }, 7, NOW).ok).toBe(false);
    expect(resolveCalendarRange({ start: '2026-12-27', end: '2026-12-27' }, 7, NOW).ok).toBe(false);
    expect(resolveCalendarRange({ start: '2026-12-28', end: '2026-12-27' }, 7, NOW).ok).toBe(false);
    expect(resolveCalendarRange({ start: 'x', end: '2026-12-27' }, 7, NOW).ok).toBe(false);
    expect(resolveCalendarRange({ start: ['2026-12-27', '2026-12-28'], end: '2026-12-29' }, 7, NOW).ok).toBe(false);
  });
});
