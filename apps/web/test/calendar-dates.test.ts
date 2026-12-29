import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMonths,
  cellOverflow,
  eventsOnDay,
  isCurrentPeriod,
  monthCellRows,
  rowsForCellHeight,
  monthGrid,
  rangeLabel,
  sortDayEvents,
  startOfWeek,
  stepAnchor,
  viewRange,
  weekDays,
} from '../src/lib/calendarDates';
import { localDayKey } from '../src/lib/format';
import { timeRangeLabel } from '../src/widgets/calendarViews';

const D = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min);
const keys = (ds: Date[]) => ds.map(localDayKey);
const TODAY = D(2026, 12, 29, 15, 30); // Tuesday

describe('time zone', () => {
  it('runs in America/New_York (see vitest.config.ts)', () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe('America/New_York');
  });
});

describe('weeks start on Sunday', () => {
  it('startOfWeek returns local midnight of the Sunday', () => {
    expect(startOfWeek(TODAY)).toEqual(D(2026, 12, 27));
    expect(startOfWeek(D(2026, 12, 27, 23, 59))).toEqual(D(2026, 12, 27)); // a Sunday is its own start
    expect(startOfWeek(D(2027, 1, 2, 12))).toEqual(D(2026, 12, 27)); // Saturday
    expect(startOfWeek(D(2027, 1, 3))).toEqual(D(2027, 1, 3));
  });

  it('weekDays is Sun..Sat across a year boundary', () => {
    const days = weekDays(TODAY);
    expect(keys(days)).toEqual(['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
    expect(days.map((d) => d.getDay())).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
});

describe('month grid', () => {
  it('includes leading and trailing days of the adjacent months', () => {
    const weeks = monthGrid(TODAY); // Dec 2026: the 1st is a Tuesday
    expect(weeks).toHaveLength(5);
    expect(localDayKey(weeks[0]![0]!)).toBe('2026-11-29');
    expect(localDayKey(weeks[4]![6]!)).toBe('2027-01-02');
    for (const w of weeks) expect(w.map((d) => d.getDay())).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('has 4 rows when the month fills whole weeks and 6 when it needs them', () => {
    const feb2015 = monthGrid(D(2015, 2, 10)); // Feb 1 2015 is a Sunday, 28 days
    expect(feb2015).toHaveLength(4);
    expect(localDayKey(feb2015[0]![0]!)).toBe('2015-02-01');
    expect(localDayKey(feb2015[3]![6]!)).toBe('2015-02-28');
    const aug2026 = monthGrid(D(2026, 8, 20)); // Aug 1 2026 is a Saturday, 31 days
    expect(aug2026).toHaveLength(6);
    expect(localDayKey(aug2026[0]![0]!)).toBe('2026-07-26');
    expect(localDayKey(aug2026[5]![6]!)).toBe('2026-09-05');
  });

  it('never needs more than the BFF range cap (42 days + 1 h DST slack)', () => {
    for (let y = 2026; y <= 2030; y++) {
      for (let m = 1; m <= 12; m++) {
        const { start, end } = viewRange('month', D(y, m, 15));
        expect(end.getTime() - start.getTime()).toBeLessThanOrEqual(42 * 86_400_000 + 3_600_000);
        expect(start.getDay()).toBe(0);
        expect(start.getHours()).toBe(0);
      }
    }
  });

  it('picks fewer chip rows for taller grids', () => {
    expect([4, 5, 6].map(monthCellRows)).toEqual([5, 4, 2]);
    // Measured: 1280x720 gives ~101 px cells for 5 weeks and ~83 px for 6.
    expect(rowsForCellHeight(101)).toBe(4);
    expect(rowsForCellHeight(83)).toBe(3);
    expect(rowsForCellHeight(81)).toBe(2); // 3 lines need 3 × 16 + 2 × 1 + 32 = 82 px
    expect(rowsForCellHeight(10)).toBe(1);
  });
});

describe('DST transitions', () => {
  it('a week containing spring-forward keeps every day at local midnight', () => {
    const days = weekDays(D(2026, 3, 10)); // DST starts Sun Mar 8 2026, 02:00
    expect(keys(days)).toEqual(['2026-03-08', '2026-03-09', '2026-03-10', '2026-03-11', '2026-03-12', '2026-03-13', '2026-03-14']);
    for (const d of days) expect(d.getHours()).toBe(0);
    // That Sunday is only 23 hours long.
    expect(days[1]!.getTime() - days[0]!.getTime()).toBe(23 * 3_600_000);
    const { start, end } = viewRange('week', D(2026, 3, 10));
    expect(end.getTime() - start.getTime()).toBe(7 * 86_400_000 - 3_600_000);
  });

  it('fall-back day is 25 hours and stepping still lands on midnight', () => {
    const sun = D(2026, 11, 1); // DST ends Sun Nov 1 2026
    expect(addDays(sun, 1).getTime() - sun.getTime()).toBe(25 * 3_600_000);
    expect(localDayKey(stepAnchor('day', sun, 1))).toBe('2026-11-02');
    expect(stepAnchor('day', sun, 1).getHours()).toBe(0);
    expect(localDayKey(stepAnchor('week', D(2026, 10, 28), 1))).toBe('2026-11-04');
    const { start, end } = viewRange('day', sun);
    expect(end.getTime() - start.getTime()).toBe(25 * 3_600_000);
  });

  it('eventsOnDay uses real local day boundaries on a 23 h day', () => {
    const late = { start: D(2026, 3, 8, 23, 30).toISOString(), end: D(2026, 3, 9, 0, 30).toISOString(), allDay: false };
    expect(eventsOnDay([late], D(2026, 3, 8))).toHaveLength(1);
    expect(eventsOnDay([late], D(2026, 3, 9))).toHaveLength(1);
    expect(eventsOnDay([late], D(2026, 3, 10))).toHaveLength(0);
  });
});

describe('navigation', () => {
  it('steps 1 day, 1 week or 1 month', () => {
    expect(localDayKey(stepAnchor('day', TODAY, 1))).toBe('2026-12-30');
    expect(localDayKey(stepAnchor('day', TODAY, -1))).toBe('2026-12-28');
    expect(localDayKey(stepAnchor('week', TODAY, 1))).toBe('2027-01-05');
    expect(localDayKey(stepAnchor('week', TODAY, -1))).toBe('2026-12-22');
    expect(localDayKey(stepAnchor('month', TODAY, 1))).toBe('2027-01-29');
    expect(localDayKey(stepAnchor('month', TODAY, -1))).toBe('2026-11-29');
  });

  it('clamps month steps to the last day of shorter months', () => {
    expect(localDayKey(addMonths(D(2027, 1, 31), 1))).toBe('2027-02-28');
    expect(localDayKey(addMonths(D(2028, 1, 31), 1))).toBe('2028-02-29');
    expect(localDayKey(addMonths(D(2026, 3, 31), -1))).toBe('2026-02-28');
  });

  it('ranges per mode are [start, end) at local midnight', () => {
    expect(keys(Object.values(viewRange('day', TODAY)))).toEqual(['2026-12-29', '2026-12-30']);
    expect(keys(Object.values(viewRange('week', TODAY)))).toEqual(['2026-12-27', '2027-01-03']);
    expect(keys(Object.values(viewRange('month', TODAY)))).toEqual(['2026-11-29', '2027-01-03']);
  });

  it('knows when today is in the shown period', () => {
    expect(isCurrentPeriod('day', D(2026, 12, 29, 8), TODAY)).toBe(true);
    expect(isCurrentPeriod('day', D(2026, 12, 28), TODAY)).toBe(false);
    expect(isCurrentPeriod('week', D(2027, 1, 2), TODAY)).toBe(true);
    expect(isCurrentPeriod('week', D(2027, 1, 3), TODAY)).toBe(false);
    expect(isCurrentPeriod('month', D(2026, 12, 1), TODAY)).toBe(true);
    expect(isCurrentPeriod('month', D(2025, 12, 29), TODAY)).toBe(false);
  });

  it('labels the range', () => {
    expect(rangeLabel('day', TODAY, TODAY, 'en-US')).toBe('Tuesday, Dec 29');
    expect(rangeLabel('week', TODAY, TODAY, 'en-US')).toBe('Dec 27 – Jan 2');
    expect(rangeLabel('week', D(2027, 1, 5), TODAY, 'en-US')).toBe('Jan 3 – 9, 2027');
    expect(rangeLabel('week', D(2026, 12, 10), TODAY, 'en-US')).toBe('Dec 6 – 12');
    expect(rangeLabel('month', D(2027, 1, 29), TODAY, 'en-US')).toBe('January 2027');
    expect(rangeLabel('day', D(2027, 1, 1), TODAY, 'en-US')).toBe('Friday, Jan 1, 2027');
  });
});

describe('events per day', () => {
  const ev = (id: string, start: string, end: string, allDay = false) => ({ id, start, end, allDay });

  it('includes multi-day all-day events on each day they cover (end exclusive)', () => {
    const trip = ev('trip', '2026-12-28', '2026-12-31', true);
    expect(eventsOnDay([trip], D(2026, 12, 27))).toHaveLength(0);
    expect(eventsOnDay([trip], D(2026, 12, 28))).toHaveLength(1);
    expect(eventsOnDay([trip], D(2026, 12, 30))).toHaveLength(1);
    expect(eventsOnDay([trip], D(2026, 12, 31))).toHaveLength(0);
  });

  it('sorts all-day first, then by start time', () => {
    const list = [
      ev('b', D(2026, 12, 29, 15).toISOString(), D(2026, 12, 29, 16).toISOString()),
      ev('a', D(2026, 12, 29, 9).toISOString(), D(2026, 12, 29, 10).toISOString()),
      ev('x', '2026-12-29', '2026-12-30', true),
    ];
    expect(sortDayEvents(list).map((e) => e.id)).toEqual(['x', 'a', 'b']);
  });

  it('labels time ranges, including events crossing midnight', () => {
    const day = D(2026, 12, 29);
    const lbl = (s: Date, e: Date) => timeRangeLabel({ start: s.toISOString(), end: e.toISOString(), allDay: false }, day).replace(/\u202f/g, ' ');
    expect(lbl(D(2026, 12, 29, 9), D(2026, 12, 29, 10, 30))).toMatch(/^9:00 AM – 10:30 AM$/);
    expect(lbl(D(2026, 12, 28, 22), D(2026, 12, 29, 7))).toMatch(/^Until 7:00 AM$/);
    expect(lbl(D(2026, 12, 29, 21), D(2026, 12, 30, 1))).toMatch(/^From 9:00 PM$/);
    expect(lbl(D(2026, 12, 28, 12), D(2026, 12, 30, 12))).toBe('All day');
    expect(timeRangeLabel({ start: '2026-12-29', end: '2026-12-30', allDay: true }, day)).toBe('All day');
  });
});

describe('"+N more"', () => {
  const items = (n: number) => Array.from({ length: n }, (_, i) => i);

  it('shows everything when it fits', () => {
    expect(cellOverflow(items(3), 3)).toEqual({ visible: [0, 1, 2], more: 0 });
    expect(cellOverflow([], 3)).toEqual({ visible: [], more: 0 });
  });

  it('keeps one line for "+N more" when it does not', () => {
    expect(cellOverflow(items(4), 3)).toEqual({ visible: [0, 1], more: 2 });
    expect(cellOverflow(items(9), 4)).toEqual({ visible: [0, 1, 2], more: 6 });
    expect(cellOverflow(items(2), 1)).toEqual({ visible: [], more: 2 });
  });
});
