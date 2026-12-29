import { describe, expect, it } from 'vitest';
import { readCache, writeCache, type StorageLike } from '../src/lib/cache';
import { calendarRangePath, MAX_CACHED_RANGES, rememberRange, touchRange } from '../src/lib/calendarData';
import { viewRange } from '../src/lib/calendarDates';
import { demoCalendar } from '../src/lib/demo';

function memoryStorage(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
}

describe('calendar range fetching', () => {
  it('builds a relative path with ISO bounds per range', () => {
    const { start, end } = viewRange('month', new Date(2026, 11, 29));
    const path = calendarRangePath(start, end);
    expect(path.startsWith('api/calendar?')).toBe(true);
    const q = new URLSearchParams(path.split('?')[1]);
    expect(q.get('start')).toBe(new Date(2026, 10, 29).toISOString());
    expect(q.get('end')).toBe(new Date(2027, 0, 3).toISOString());
    // Different ranges get different cache keys.
    const w = viewRange('week', new Date(2026, 11, 29));
    expect(calendarRangePath(w.start, w.end)).not.toBe(path);
  });

  it('keeps an LRU of cached ranges and evicts the oldest', () => {
    let list: string[] = [];
    const evicted: string[] = [];
    for (let i = 0; i < MAX_CACHED_RANGES + 2; i++) {
      const r = touchRange(list, `p${i}`);
      list = r.list;
      evicted.push(...r.evicted);
    }
    expect(list).toHaveLength(MAX_CACHED_RANGES);
    expect(list[0]).toBe(`p${MAX_CACHED_RANGES + 1}`);
    expect(evicted).toEqual(['p0', 'p1']);
    expect(touchRange(['a', 'b', 'c'], 'c').list).toEqual(['c', 'a', 'b']);
  });

  it('rememberRange clears the cache of evicted ranges only', () => {
    const s = memoryStorage();
    for (let i = 0; i <= MAX_CACHED_RANGES; i++) {
      writeCache(`api/calendar?r=${i}`, { i }, s);
      rememberRange(`api/calendar?r=${i}`, s);
    }
    expect(readCache('api/calendar?r=0', s)).toBeNull();
    expect(readCache('api/calendar?r=1', s)).not.toBeNull();
    expect(readCache(`api/calendar?r=${MAX_CACHED_RANGES}`, s)).not.toBeNull();
  });

  it('client fallback fills any requested range', () => {
    const { start, end } = viewRange('month', new Date(2026, 11, 29));
    const data = demoCalendar(start, end);
    expect(data.events.length).toBeGreaterThan(20);
    for (const e of data.events) {
      expect(new Date(e.start).getTime()).toBeGreaterThanOrEqual(start.getTime());
      expect(new Date(e.start).getTime()).toBeLessThan(end.getTime());
    }
    expect(demoCalendar().events.length).toBeGreaterThan(0); // Home card: next 7 days
  });
});
