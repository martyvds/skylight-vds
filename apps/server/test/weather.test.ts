import { describe, expect, it, vi } from 'vitest';
import type { HaForecast } from '../src/ha/types.js';
import {
  fetchForecastWithFallback,
  forecastTypeOrder,
  localParts,
  mergeForecastDaily,
  type ForecastTypeCache,
} from '../src/weather.js';

const CHI = 'America/Chicago'; // UTC-6 in winter, UTC-5 in summer

/** NWS-style twice_daily period. */
const p = (datetime: string, is_daytime: boolean, temperature: number, pop?: number, condition?: string): HaForecast => ({
  datetime,
  is_daytime,
  temperature,
  precipitation_probability: pop,
  condition: condition ?? (is_daytime ? 'sunny' : 'clear-night'),
});

describe('localParts', () => {
  it('converts to the given zone', () => {
    expect(localParts(new Date('2025-01-03T05:30:00Z'), CHI)).toEqual({ date: '2025-01-02', hour: 23 });
    expect(localParts(new Date('2025-01-03T06:00:00Z'), CHI)).toEqual({ date: '2025-01-03', hour: 0 });
    expect(localParts(new Date('2025-01-03T05:30:00Z'), 'UTC')).toEqual({ date: '2025-01-03', hour: 5 });
  });

  it('falls back to server time for an invalid zone instead of throwing', () => {
    expect(() => localParts(new Date(), 'Not/AZone')).not.toThrow();
  });
});

describe('mergeForecastDaily (twice_daily)', () => {
  it('returns [] for empty / missing forecasts', () => {
    expect(mergeForecastDaily([], { timeZone: CHI })).toEqual([]);
    expect(mergeForecastDaily(undefined)).toEqual([]);
    expect(mergeForecastDaily(null, { type: 'twice_daily' })).toEqual([]);
  });

  it('merges day + night into one entry per local date', () => {
    const out = mergeForecastDaily(
      [
        p('2025-01-02T12:00:00Z', true, 41, 20, 'cloudy'), // 06:00 local
        p('2025-01-03T00:00:00Z', false, 28, 60, 'snowy'), // 18:00 local, Jan 2 night
        p('2025-01-03T12:00:00Z', true, 35, 10, 'sunny'),
        p('2025-01-04T00:00:00Z', false, 22, null as unknown as number),
      ],
      { type: 'twice_daily', timeZone: CHI },
    );
    expect(out).toEqual([
      { date: '2025-01-02', condition: 'cloudy', high: 41, low: 28, precipitation_probability: 60, source: 'twice_daily' },
      { date: '2025-01-03', condition: 'sunny', high: 35, low: 22, precipitation_probability: 10, source: 'twice_daily' },
    ]);
  });

  it('assigns night periods to the local date they start on, not the UTC date', () => {
    // 18:00 CST Jan 2 is 00:00Z Jan 3; 23:30 CST is 05:30Z Jan 3.
    const out = mergeForecastDaily(
      [p('2025-01-02T18:00:00Z', true, 40), p('2025-01-03T05:30:00Z', false, 30)],
      { type: 'twice_daily', timeZone: CHI },
    );
    expect(out.map((e) => e.date)).toEqual(['2025-01-02']);
    expect(out[0]).toMatchObject({ high: 40, low: 30 });
  });

  it('handles a forecast that starts with a night period (evening)', () => {
    const out = mergeForecastDaily(
      [
        p('2025-01-03T01:15:00Z', false, 30, 5, 'clear-night'), // 19:15 local Jan 2 ("Tonight")
        p('2025-01-03T12:00:00Z', true, 45, 0),
        p('2025-01-04T00:00:00Z', false, 33, 15),
      ],
      { timeZone: CHI }, // type inferred from is_daytime
    );
    expect(out).toEqual([
      { date: '2025-01-02', condition: 'clear-night', high: null, low: 30, precipitation_probability: 5, source: 'twice_daily' },
      { date: '2025-01-03', condition: 'sunny', high: 45, low: 33, precipitation_probability: 15, source: 'twice_daily' },
    ]);
  });

  it('falls back to the day period templow when the night period is missing', () => {
    const out = mergeForecastDaily(
      [
        { datetime: '2025-01-05T12:00:00Z', is_daytime: true, temperature: 50, templow: 38, condition: 'rainy', precipitation_probability: 70 },
        { datetime: '2025-01-06T12:00:00Z', is_daytime: true, temperature: 52, condition: 'cloudy' },
      ],
      { type: 'twice_daily', timeZone: CHI },
    );
    expect(out).toEqual([
      { date: '2025-01-05', condition: 'rainy', high: 50, low: 38, precipitation_probability: 70, source: 'twice_daily' },
      { date: '2025-01-06', condition: 'cloudy', high: 52, low: null, precipitation_probability: null, source: 'twice_daily' },
    ]);
  });

  it('uses the night condition and keeps high null when the day period is missing', () => {
    const out = mergeForecastDaily([p('2025-01-06T00:00:00Z', false, 25, 40, 'snowy')], { type: 'twice_daily', timeZone: CHI });
    expect(out).toEqual([
      { date: '2025-01-05', condition: 'snowy', high: null, low: 25, precipitation_probability: 40, source: 'twice_daily' },
    ]);
  });

  it('prefers the evening night period over an early-morning "Overnight" one', () => {
    const out = mergeForecastDaily(
      [
        p('2025-01-02T07:00:00Z', false, 20), // 01:00 local Jan 2 ("Overnight")
        p('2025-01-02T12:00:00Z', true, 40),
        p('2025-01-03T00:00:00Z', false, 27),
      ],
      { type: 'twice_daily', timeZone: CHI },
    );
    expect(out).toEqual([expect.objectContaining({ date: '2025-01-02', high: 40, low: 27 })]);
  });

  it('infers day/night from the local start hour when is_daytime is missing', () => {
    const out = mergeForecastDaily(
      [
        { datetime: '2025-07-01T11:00:00Z', temperature: 90, condition: 'sunny' }, // 06:00 CDT
        { datetime: '2025-07-01T23:00:00Z', temperature: 72, condition: 'clear-night' }, // 18:00 CDT
      ],
      { type: 'twice_daily', timeZone: CHI },
    );
    expect(out).toEqual([expect.objectContaining({ date: '2025-07-01', high: 90, low: 72, condition: 'sunny' })]);
  });

  it('handles offset timestamps and the DST change', () => {
    const out = mergeForecastDaily(
      [p('2025-03-09T06:00:00-05:00', true, 60), p('2025-03-09T18:00:00-05:00', false, 45)],
      { type: 'twice_daily', timeZone: CHI },
    );
    expect(out).toEqual([expect.objectContaining({ date: '2025-03-09', high: 60, low: 45 })]);
  });

  it('skips periods with invalid datetimes', () => {
    const out = mergeForecastDaily([{ datetime: 'nope', temperature: 1 }, p('2025-01-02T12:00:00Z', true, 41)], {
      type: 'twice_daily',
      timeZone: CHI,
    });
    expect(out).toHaveLength(1);
  });
});

describe('mergeForecastDaily (daily / hourly)', () => {
  it('daily: one entry per date', () => {
    const out = mergeForecastDaily(
      [
        { datetime: '2025-01-02T18:00:00Z', condition: 'rainy', temperature: 50, templow: 40, precipitation_probability: 80 },
        { datetime: '2025-01-03T18:00:00Z', condition: 'sunny', temperature: 55, templow: 41 },
      ],
      { type: 'daily', timeZone: CHI },
    );
    expect(out).toEqual([
      { date: '2025-01-02', condition: 'rainy', high: 50, low: 40, precipitation_probability: 80, source: 'daily' },
      { date: '2025-01-03', condition: 'sunny', high: 55, low: 41, precipitation_probability: null, source: 'daily' },
    ]);
  });

  it('daily: UTC-midnight stamps keep their UTC date in a negative-offset zone', () => {
    const out = mergeForecastDaily(
      [
        { datetime: '2025-01-02T00:00:00+00:00', condition: 'sunny', temperature: 50, templow: 40 },
        { datetime: '2025-01-03T00:00:00Z', condition: 'cloudy', temperature: 45, templow: 35 },
      ],
      { type: 'daily', timeZone: CHI },
    );
    expect(out.map((e) => e.date)).toEqual(['2025-01-02', '2025-01-03']);
  });

  it('daily: local-midnight stamps (UTC 06:00) map to the local date', () => {
    const out = mergeForecastDaily([{ datetime: '2025-01-02T06:00:00Z', temperature: 50 }], { type: 'daily', timeZone: CHI });
    expect(out[0]!.date).toBe('2025-01-02');
  });

  it('hourly: max/min/most-common daytime condition per local date', () => {
    const hours: HaForecast[] = [
      { datetime: '2025-01-03T04:00:00Z', temperature: 30, condition: 'clear-night', precipitation_probability: 0 }, // 22:00 Jan 2
      { datetime: '2025-01-03T05:00:00Z', temperature: 29, condition: 'clear-night', precipitation_probability: 0 }, // 23:00 Jan 2
      { datetime: '2025-01-03T06:00:00Z', temperature: 28, condition: 'clear-night', precipitation_probability: 5 }, // 00:00 Jan 3
      { datetime: '2025-01-03T15:00:00Z', temperature: 40, condition: 'cloudy', precipitation_probability: 30 },
      { datetime: '2025-01-03T16:00:00Z', temperature: 42, condition: 'cloudy', precipitation_probability: 20 },
      { datetime: '2025-01-03T17:00:00Z', temperature: 41, condition: 'rainy', precipitation_probability: 60 },
    ];
    const out = mergeForecastDaily(hours, { type: 'hourly', timeZone: CHI });
    expect(out).toEqual([
      { date: '2025-01-02', condition: 'clear-night', high: 30, low: 29, precipitation_probability: 0, source: 'hourly' },
      { date: '2025-01-03', condition: 'cloudy', high: 42, low: 28, precipitation_probability: 60, source: 'hourly' },
    ]);
  });
});

describe('forecastTypeOrder', () => {
  it('tries the requested type first, then twice_daily, daily, hourly', () => {
    expect(forecastTypeOrder('daily')).toEqual(['daily', 'twice_daily', 'hourly']);
    expect(forecastTypeOrder('twice_daily')).toEqual(['twice_daily', 'daily', 'hourly']);
    expect(forecastTypeOrder('hourly')).toEqual(['hourly', 'twice_daily', 'daily']);
  });

  it('drops types the entity does not advertise', () => {
    expect(forecastTypeOrder('daily', 6)).toEqual(['twice_daily', 'hourly']); // NWS
    expect(forecastTypeOrder('twice_daily', 3)).toEqual(['daily', 'hourly']);
    expect(forecastTypeOrder('hourly', 1)).toEqual(['daily']);
  });

  it('ignores missing or forecast-less supported_features', () => {
    expect(forecastTypeOrder('daily', undefined)).toEqual(['daily', 'twice_daily', 'hourly']);
    expect(forecastTypeOrder('daily', 0)).toEqual(['daily', 'twice_daily', 'hourly']);
    expect(forecastTypeOrder('daily', 'x')).toEqual(['daily', 'twice_daily', 'hourly']);
  });
});

describe('fetchForecastWithFallback', () => {
  const day: HaForecast[] = [{ datetime: '2025-01-02T12:00:00Z', temperature: 1 }];

  it('falls back when the service rejects the requested type, and caches the working type', async () => {
    const getForecast = vi.fn(async (_id: string, type: string) => {
      if (type !== 'hourly') throw new Error(`Weather entity does not support '${type}' forecast`);
      return day;
    });
    const cache: ForecastTypeCache = new Map();
    const r = await fetchForecastWithFallback({ getForecast }, 'weather.home_nws', 'daily', null, cache);
    expect(r).toEqual({ type: 'hourly', forecast: day });
    expect(getForecast.mock.calls.map((c) => c[1])).toEqual(['daily', 'twice_daily', 'hourly']);
    expect(cache.get('weather.home_nws')).toBe('hourly');

    getForecast.mockClear();
    await fetchForecastWithFallback({ getForecast }, 'weather.home_nws', 'daily', null, cache);
    expect(getForecast.mock.calls.map((c) => c[1])).toEqual(['hourly']);
  });

  it('uses supported_features to skip unsupported types up front', async () => {
    const getForecast = vi.fn(async () => day);
    const state = { entity_id: 'weather.home_nws', state: 'sunny', attributes: { supported_features: 6 } };
    const r = await fetchForecastWithFallback({ getForecast }, 'weather.home_nws', 'daily', state);
    expect(r.type).toBe('twice_daily');
    expect(getForecast).toHaveBeenCalledTimes(1);
  });

  it('forgets a cached type that stops working', async () => {
    const cache: ForecastTypeCache = new Map([['weather.home', 'hourly']]);
    const getForecast = vi.fn(async (_id: string, type: string) => {
      if (type === 'hourly') throw new Error('gone');
      return day;
    });
    const r = await fetchForecastWithFallback({ getForecast }, 'weather.home', 'twice_daily', null, cache);
    expect(r.type).toBe('twice_daily');
    expect(cache.get('weather.home')).toBe('twice_daily');
  });

  it('returns an empty forecast (never throws) when every type fails or is empty', async () => {
    const getForecast = vi.fn(async (_id: string, type: string) => {
      if (type === 'daily') return [];
      throw new Error('nope');
    });
    expect(await fetchForecastWithFallback({ getForecast }, 'weather.home', 'twice_daily', null)).toEqual({
      type: 'daily',
      forecast: [],
    });
    getForecast.mockImplementation(async () => {
      throw new Error('down');
    });
    expect(await fetchForecastWithFallback({ getForecast }, 'weather.home', 'twice_daily', null)).toEqual({
      type: null,
      forecast: [],
    });
  });
});

describe('mergeForecastDaily type detection', () => {
  it('treats is_daytime periods as twice_daily even when labeled daily', () => {
    const out = mergeForecastDaily([p('2025-01-02T12:00:00Z', true, 41), p('2025-01-03T00:00:00Z', false, 28)], {
      type: 'daily',
      timeZone: CHI,
    });
    expect(out).toEqual([expect.objectContaining({ date: '2025-01-02', high: 41, low: 28, source: 'twice_daily' })]);
  });

  it('keeps hourly entries hourly even if they carry is_daytime (NWS hourly)', () => {
    const out = mergeForecastDaily([p('2025-01-02T18:00:00Z', true, 41), p('2025-01-02T19:00:00Z', true, 43)], {
      type: 'hourly',
      timeZone: CHI,
    });
    expect(out).toEqual([expect.objectContaining({ date: '2025-01-02', high: 43, low: 41, source: 'hourly' })]);
  });
});
