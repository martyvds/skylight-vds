import type { HaClient, HaForecast, HaState } from './ha/types.js';

export type ForecastType = 'daily' | 'hourly' | 'twice_daily';

/** Fallback order after the requested type (see `forecastTypeOrder`). */
export const FORECAST_FALLBACK_ORDER: readonly ForecastType[] = ['twice_daily', 'daily', 'hourly'];

/** `WeatherEntityFeature` bits on `supported_features`. */
export const FORECAST_FEATURE_BITS: Record<ForecastType, number> = { daily: 1, hourly: 2, twice_daily: 4 };

/** One merged forecast entry per local calendar date. */
export interface DailyWeather {
  /** Local calendar date, `YYYY-MM-DD`, in the HA time zone. */
  date: string;
  condition: string | null;
  high: number | null;
  low: number | null;
  precipitation_probability: number | null;
  /** Which forecast type the entry was derived from. */
  source: ForecastType;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/* ------------------------------------------------------------------ */
/* Time zone helpers                                                    */
/* ------------------------------------------------------------------ */

const fmtCache = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string | undefined): Intl.DateTimeFormat {
  const key = timeZone ?? '';
  let f = fmtCache.get(key);
  if (!f) {
    const opts: Intl.DateTimeFormatOptions = {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    };
    try {
      f = new Intl.DateTimeFormat('en-CA', timeZone ? { ...opts, timeZone } : opts);
    } catch {
      // Unknown IANA zone: use the server's local time.
      f = new Intl.DateTimeFormat('en-CA', opts);
    }
    fmtCache.set(key, f);
  }
  return f;
}

/** Local `{ date: YYYY-MM-DD, hour }` of an instant in `timeZone` (server local if undefined/invalid). */
export function localParts(d: Date, timeZone?: string): { date: string; hour: number } {
  const parts = formatterFor(timeZone).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) % 24 };
}

/** True if a timestamp string is exactly midnight UTC (e.g. `2025-01-02T00:00:00+00:00`). */
function isUtcMidnight(raw: string, d: Date): boolean {
  return (
    d.getUTCHours() === 0 &&
    d.getUTCMinutes() === 0 &&
    d.getUTCSeconds() === 0 &&
    /(?:Z|[+-]00:?00)$/.test(raw.trim())
  );
}

/* ------------------------------------------------------------------ */
/* Merge                                                                */
/* ------------------------------------------------------------------ */

export interface MergeOptions {
  /** Forecast type the periods came from. Defaults to `twice_daily` if any period has `is_daytime`, else `daily`. */
  type?: ForecastType;
  /** IANA zone (HA `time_zone`). Server local time when undefined or invalid. */
  timeZone?: string;
}

interface Parsed {
  f: HaForecast;
  date: string;
  hour: number;
}

function parse(forecast: HaForecast[], tz: string | undefined, type: ForecastType): Parsed[] {
  const out: Parsed[] = [];
  for (const f of forecast) {
    if (!f || typeof f.datetime !== 'string') continue;
    const d = new Date(f.datetime);
    if (Number.isNaN(d.getTime())) continue;
    // Daily entries stamped at UTC midnight denote that UTC date. In a
    // negative-offset zone they would otherwise land on the previous evening.
    if (type === 'daily' && isUtcMidnight(f.datetime, d)) {
      out.push({ f, date: d.toISOString().slice(0, 10), hour: 12 });
      continue;
    }
    out.push({ f, ...localParts(d, tz) });
  }
  return out;
}

function maxOf(xs: Array<number | null>): number | null {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? Math.max(...v) : null;
}
function minOf(xs: Array<number | null>): number | null {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? Math.min(...v) : null;
}

function mostCommon(xs: Array<string | undefined>): string | null {
  const counts = new Map<string, number>();
  let best: string | null = null;
  let bestN = 0;
  for (const x of xs) {
    if (!x) continue;
    const n = (counts.get(x) ?? 0) + 1;
    counts.set(x, n);
    if (n > bestN) {
      best = x;
      bestN = n;
    }
  }
  return best;
}

function groupByDate(ps: Parsed[]): Map<string, Parsed[]> {
  const m = new Map<string, Parsed[]>();
  for (const p of ps) {
    const g = m.get(p.date);
    if (g) g.push(p);
    else m.set(p.date, [p]);
  }
  return m;
}

/** Is a twice_daily period the daytime one? Uses `is_daytime`, else the local start hour (06–17 = day). */
function isDay(p: Parsed): boolean {
  if (typeof p.f.is_daytime === 'boolean') return p.f.is_daytime;
  return p.hour >= 6 && p.hour < 18;
}

/**
 * Merge an HA forecast (twice_daily, daily or hourly) into one entry per
 * local calendar date in `timeZone`, sorted by date.
 *
 * twice_daily rule: **every period belongs to the local date it starts on.**
 * A night period starting on the evening of D is "D night" (NWS "Tonight"),
 * so D gets its high from the daytime period and its low from that night.
 * When the forecast starts in the evening the first period is a night, and
 * that date only has a low (high stays `null`, we never invent a high from a
 * night temperature). With no night period, the low falls back to the day
 * period's `templow`. `precipitation_probability` is the max of both periods,
 * the condition comes from the daytime period, falling back to the night one.
 *
 * Periods with `is_daytime` are always merged as twice_daily unless the
 * type is hourly.
 *
 * daily: one entry per date (`temperature` → high, `templow` → low). Entries
 * stamped exactly at UTC midnight use their UTC date.
 *
 * hourly: high/low = max/min temperature of the date, precipitation = max,
 * condition = most common daytime (06–17) condition, else most common overall.
 */
export function mergeForecastDaily(forecast: HaForecast[] | null | undefined, opts: MergeOptions = {}): DailyWeather[] {
  const list = Array.isArray(forecast) ? forecast : [];
  if (list.length === 0) return [];
  // Periods carrying is_daytime are day/night halves even if labeled "daily"
  // (hourly NWS entries carry it too, so hourly is left alone).
  const hasDaytime = list.some((f) => typeof f?.is_daytime === 'boolean');
  const type: ForecastType = opts.type === 'hourly' ? 'hourly' : hasDaytime ? 'twice_daily' : (opts.type ?? 'daily');
  const groups = groupByDate(parse(list, opts.timeZone, type));
  const out: DailyWeather[] = [];

  for (const [date, ps] of groups) {
    if (type === 'twice_daily') {
      const day = ps.find(isDay)?.f;
      // Last night period of the date: the evening one ("Tonight") wins over
      // an early-morning "Overnight" period that also started on this date.
      const nights = ps.filter((p) => !isDay(p));
      const night = nights[nights.length - 1]?.f;
      const high = day ? num(day.temperature) : null;
      let low: number | null = null;
      if (night) low = num(night.templow) ?? num(night.temperature);
      if (low === null && day) low = num(day.templow);
      out.push({
        date,
        condition: day?.condition ?? night?.condition ?? null,
        high,
        low,
        precipitation_probability: maxOf([num(day?.precipitation_probability), num(night?.precipitation_probability)]),
        source: type,
      });
    } else if (type === 'daily') {
      out.push({
        date,
        condition: ps[0]!.f.condition ?? null,
        high: maxOf(ps.map((p) => num(p.f.temperature))),
        low: minOf(ps.map((p) => num(p.f.templow))),
        precipitation_probability: maxOf(ps.map((p) => num(p.f.precipitation_probability))),
        source: type,
      });
    } else {
      const temps = ps.map((p) => num(p.f.temperature));
      const daytime = ps.filter((p) => p.hour >= 6 && p.hour < 18);
      out.push({
        date,
        condition: mostCommon(daytime.map((p) => p.f.condition)) ?? mostCommon(ps.map((p) => p.f.condition)),
        high: maxOf(temps),
        low: minOf([...temps, ...ps.map((p) => num(p.f.templow))]),
        precipitation_probability: maxOf(ps.map((p) => num(p.f.precipitation_probability))),
        source: type,
      });
    }
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/* ------------------------------------------------------------------ */
/* Forecast type fallback                                               */
/* ------------------------------------------------------------------ */

/**
 * Types to try, in order: the requested one, then the rest of
 * twice_daily → daily → hourly. If `supported_features` advertises any
 * forecast bit, unsupported types are dropped (the requested one is kept
 * last-resort only if nothing advertised matches).
 */
export function forecastTypeOrder(requested: ForecastType, supportedFeatures?: unknown): ForecastType[] {
  const order = [requested, ...FORECAST_FALLBACK_ORDER.filter((t) => t !== requested)];
  const bits = typeof supportedFeatures === 'number' && Number.isInteger(supportedFeatures) ? supportedFeatures : null;
  const mask = FORECAST_FEATURE_BITS.daily | FORECAST_FEATURE_BITS.hourly | FORECAST_FEATURE_BITS.twice_daily;
  if (bits === null || (bits & mask) === 0) return order;
  return order.filter((t) => (bits & FORECAST_FEATURE_BITS[t]) !== 0);
}

/** Remembers the forecast type that last worked per weather entity. */
export type ForecastTypeCache = Map<string, ForecastType>;

export interface ForecastResult {
  type: ForecastType | null;
  forecast: HaForecast[];
}

/**
 * Fetch a forecast, falling back through the supported types. A type that
 * errors (HA rejects unsupported types) or returns nothing is skipped. The
 * first type that returns periods is cached for the entity and tried first
 * next time; a cached type that stops working is forgotten.
 */
export async function fetchForecastWithFallback(
  ha: Pick<HaClient, 'getForecast'>,
  entityId: string,
  requested: ForecastType,
  state: HaState | null,
  cache?: ForecastTypeCache,
): Promise<ForecastResult> {
  let order = forecastTypeOrder(requested, state?.attributes?.supported_features);
  const cached = cache?.get(entityId);
  if (cached && order.includes(cached)) order = [cached, ...order.filter((t) => t !== cached)];
  let emptyType: ForecastType | null = null;
  for (const type of order) {
    try {
      const forecast = await ha.getForecast(entityId, type);
      if (forecast.length > 0) {
        cache?.set(entityId, type);
        return { type, forecast };
      }
      emptyType ??= type;
    } catch {
      /* unsupported or failed: try the next type */
    }
    if (type === cached) cache?.delete(entityId);
  }
  return { type: emptyType, forecast: [] };
}
