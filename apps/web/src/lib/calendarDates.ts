/**
 * Pure date math for the Calendar view (Day / Week / Month). Everything works
 * on local calendar days via setDate/setMonth, never by adding 24 h, so DST
 * changes can't shift a day boundary. Weeks start on Sunday.
 */
import { parseEventDate } from './format';
import type { CalendarEvent } from './types';

export type CalendarMode = 'day' | 'week' | 'month';
export const CALENDAR_MODES: readonly CalendarMode[] = ['day', 'week', 'month'];

export const MODE_LABELS: Record<CalendarMode, string> = { day: 'Day', week: 'Week', month: 'Month' };

/** Local midnight of `d`'s date. */
export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** Local midnight `n` calendar days after `d` (DST-safe). */
export function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

/**
 * Same day-of-month `n` months later, clamped to the month's last day
 * (Jan 31 + 1 month = Feb 28/29).
 */
export function addMonths(d: Date, n: number): Date {
  const first = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return new Date(first.getFullYear(), first.getMonth(), Math.min(d.getDate(), last));
}

export function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** Sunday (local midnight) of the week containing `d`. */
export function startOfWeek(d: Date): Date {
  return addDays(startOfDay(d), -d.getDay());
}

/** The 7 days (Sun..Sat) of the week containing `d`. */
export function weekDays(d: Date): Date[] {
  const s = startOfWeek(d);
  return Array.from({ length: 7 }, (_, i) => addDays(s, i));
}

/**
 * Month grid for `d`'s month: whole Sunday-first weeks from the week of the
 * 1st through the week of the last day, so it includes the leading and
 * trailing days of the adjacent months. 4 to 6 rows of 7 days.
 */
export function monthGrid(d: Date): Date[][] {
  const first = new Date(d.getFullYear(), d.getMonth(), 1);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  const start = startOfWeek(first);
  const weeks: Date[][] = [];
  for (let w = start; w <= last; w = addDays(w, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => addDays(w, i)));
  }
  return weeks;
}

/** [start, end) of what a mode shows around `anchor`; end is exclusive. */
export function viewRange(mode: CalendarMode, anchor: Date): { start: Date; end: Date } {
  if (mode === 'day') {
    const s = startOfDay(anchor);
    return { start: s, end: addDays(s, 1) };
  }
  if (mode === 'week') {
    const s = startOfWeek(anchor);
    return { start: s, end: addDays(s, 7) };
  }
  const weeks = monthGrid(anchor);
  return { start: weeks[0]![0]!, end: addDays(weeks[weeks.length - 1]![6]!, 1) };
}

/** `<` / `>`: 1 day, 1 week or 1 month. */
export function stepAnchor(mode: CalendarMode, anchor: Date, dir: 1 | -1): Date {
  if (mode === 'day') return addDays(anchor, dir);
  if (mode === 'week') return addDays(anchor, 7 * dir);
  return addMonths(anchor, dir);
}

/** Is `today` inside the period `anchor` shows? (Disables the Today button.) */
export function isCurrentPeriod(mode: CalendarMode, anchor: Date, today: Date): boolean {
  if (mode === 'day') return sameDay(anchor, today);
  if (mode === 'week') return sameDay(startOfWeek(anchor), startOfWeek(today));
  return anchor.getFullYear() === today.getFullYear() && anchor.getMonth() === today.getMonth();
}

/**
 * Toolbar label: "Tuesday, Dec 29" (day), "Dec 27 – Jan 2" / "Jan 3 – 9"
 * (week), "January 2027" (month). A year is added to day and week labels
 * outside the current year.
 */
export function rangeLabel(mode: CalendarMode, anchor: Date, today: Date = new Date(), locale?: string): string {
  const fmt = (d: Date, o: Intl.DateTimeFormatOptions) => d.toLocaleDateString(locale, o);
  if (mode === 'month') return fmt(anchor, { month: 'long', year: 'numeric' });
  const otherYear = (d: Date) => d.getFullYear() !== today.getFullYear();
  if (mode === 'day') {
    return fmt(anchor, { weekday: 'long', month: 'short', day: 'numeric', ...(otherYear(anchor) ? { year: 'numeric' } : {}) });
  }
  const days = weekDays(anchor);
  const s = days[0]!;
  const e = days[6]!;
  const year = otherYear(s) && otherYear(e) ? `, ${e.getFullYear()}` : '';
  const end = s.getMonth() === e.getMonth() ? String(e.getDate()) : fmt(e, { month: 'short', day: 'numeric' });
  return `${fmt(s, { month: 'short', day: 'numeric' })} – ${end}${year}`;
}

/** Events overlapping the local day starting at `dayStart`. */
export function eventsOnDay<T extends Pick<CalendarEvent, 'start' | 'end' | 'allDay'>>(events: T[], dayStart: Date): T[] {
  const s0 = startOfDay(dayStart);
  const e0 = addDays(s0, 1);
  return events.filter((ev) => {
    const s = parseEventDate(ev.start, ev.allDay);
    const e = parseEventDate(ev.end, ev.allDay);
    const end = e.getTime() > s.getTime() ? e : new Date(s.getTime() + 1);
    return s < e0 && end > s0;
  });
}

/** All-day first (in input order), then timed events by start time. */
export function sortDayEvents<T extends Pick<CalendarEvent, 'start' | 'allDay'>>(events: T[]): T[] {
  return events
    .map((ev, i) => ({ ev, i }))
    .sort((a, b) => {
      if (a.ev.allDay !== b.ev.allDay) return a.ev.allDay ? -1 : 1;
      if (a.ev.allDay) return a.i - b.i;
      return parseEventDate(a.ev.start, false).getTime() - parseEventDate(b.ev.start, false).getTime() || a.i - b.i;
    })
    .map((x) => x.ev);
}

/**
 * Month cell overflow: with room for `maxRows` lines, show every event if
 * they fit, else `maxRows - 1` events plus a "+N more" line.
 */
export function cellOverflow<T>(events: T[], maxRows: number): { visible: T[]; more: number } {
  const rows = Math.max(1, Math.floor(maxRows));
  if (events.length <= rows) return { visible: events, more: 0 };
  const visible = events.slice(0, rows - 1);
  return { visible, more: events.length - visible.length };
}

/** Month cell metrics in CSS px (keep in sync with MonthCell's classes). */
export const MONTH_CELL = { padding: 12, header: 20, line: 16, gap: 1 } as const;

/** How many chip lines (incl. a "+N more" line) fit in a month cell `cellHeight` px tall. */
export function rowsForCellHeight(cellHeight: number): number {
  const { padding, header, line, gap } = MONTH_CELL;
  return Math.max(1, Math.floor((cellHeight - padding - header + gap) / (line + gap)));
}

/** Fallback chip lines before the grid is measured (conservative for 1280×720). */
export function monthCellRows(weeks: number): number {
  return weeks >= 6 ? 2 : weeks === 5 ? 4 : 5;
}
