import { describe, expect, it } from 'vitest';
import { formatAge, readCache, writeCache, type StorageLike } from '../src/lib/cache';

function memoryStorage(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

describe('cache', () => {
  it('round-trips data with a timestamp', () => {
    const s = memoryStorage();
    writeCache('api/weather', { t: 1 }, s, 1000);
    expect(readCache('api/weather', s)).toEqual({ data: { t: 1 }, savedAt: 1000 });
  });

  it('returns null for missing or corrupt entries', () => {
    const s = memoryStorage();
    expect(readCache('nope', s)).toBeNull();
    s.map.set('skylight-dashboard:v2:bad', '{not json');
    expect(readCache('bad', s)).toBeNull();
    expect(readCache('x', null)).toBeNull();
  });

  it('swallows storage errors', () => {
    const s: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => undefined,
    };
    expect(() => writeCache('k', 1, s)).not.toThrow();
  });

  it('formats ages', () => {
    expect(formatAge(0, 10_000)).toBe('just now');
    expect(formatAge(0, 5 * 60_000)).toBe('5 min ago');
    expect(formatAge(0, 3 * 3600_000)).toBe('3 h ago');
  });
});
