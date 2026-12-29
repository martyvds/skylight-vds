/**
 * `GET /api/calendar?start=&end=` range parsing. Pure, so it is unit-tested
 * without HTTP.
 */

/** Longest range a client may request: a 6-week month grid. */
export const MAX_CALENDAR_RANGE_DAYS = 42;

const DAY_MS = 86_400_000;
/**
 * A 42-day range between two local midnights is 1 h longer than 42 × 24 h when
 * it spans the autumn DST change, so allow that much slack.
 */
const DST_SLACK_MS = 3_600_000;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/;

export type CalendarRange =
  | { ok: true; custom: boolean; start: Date; end: Date }
  | { ok: false; error: string };

/**
 * Parse one bound: `YYYY-MM-DD` (server-local midnight) or an ISO 8601
 * date-time with an explicit offset (`Z` or `±hh:mm`). Returns null if invalid.
 */
export function parseRangeBound(v: unknown): Date | null {
  if (typeof v !== 'string' || v.length > 40) return null;
  const m = DATE_RE.exec(v);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const date = new Date(y, mo - 1, d);
    // Reject overflow like 2026-02-31 (which Date would roll into March).
    if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
    return date;
  }
  if (!DATETIME_RE.test(v)) return null;
  const date = new Date(v);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Resolve the requested range. No `start`/`end` → the default look-ahead
 * window (today 00:00 local + `defaultDays`). Otherwise both are required,
 * `end` must be after `start`, and the span is capped at
 * MAX_CALENDAR_RANGE_DAYS.
 */
export function resolveCalendarRange(
  query: Record<string, unknown>,
  defaultDays: number,
  now: Date = new Date(),
): CalendarRange {
  const hasStart = query.start !== undefined;
  const hasEnd = query.end !== undefined;
  if (!hasStart && !hasEnd) {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setDate(end.getDate() + defaultDays);
    return { ok: true, custom: false, start, end };
  }
  if (!hasStart || !hasEnd) return { ok: false, error: 'start and end must be given together' };
  const start = parseRangeBound(query.start);
  const end = parseRangeBound(query.end);
  if (!start || !end) {
    return { ok: false, error: 'start and end must be YYYY-MM-DD or ISO 8601 date-times with an offset' };
  }
  if (end.getTime() <= start.getTime()) return { ok: false, error: 'end must be after start' };
  if (end.getTime() - start.getTime() > MAX_CALENDAR_RANGE_DAYS * DAY_MS + DST_SLACK_MS) {
    return { ok: false, error: `range must be at most ${MAX_CALENDAR_RANGE_DAYS} days` };
  }
  return { ok: true, custom: true, start, end };
}
