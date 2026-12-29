import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CalendarToolbar, FilterMenu, hiddenCount } from '../src/components/CalendarToolbar';
import type { CalendarMode } from '../src/lib/calendarDates';
import { attachDismiss } from '../src/lib/dismiss';
import type { CalendarEvent, CalendarInfo } from '../src/lib/types';
import { MonthCell } from '../src/widgets/calendarViews';

const CALS: CalendarInfo[] = [
  { entity_id: 'calendar.family', label: 'Family', color: '#7c9cff' },
  { entity_id: 'calendar.parent_1', label: 'Parent 1', color: '#ff9f7c' },
  { entity_id: 'calendar.kid_1', label: 'Kid 1', color: '#7cffb2' },
];

const noop = () => undefined;

function toolbar(over: Partial<Parameters<typeof CalendarToolbar>[0]> = {}) {
  return renderToStaticMarkup(
    createElement(CalendarToolbar, {
      mode: 'week' as CalendarMode,
      onMode: noop,
      label: 'Dec 27 – Jan 2',
      onPrev: noop,
      onToday: noop,
      onNext: noop,
      atToday: true,
      open: null,
      onOpen: noop,
      calendars: CALS,
      hidden: [],
      onToggle: noop,
      onShowAll: noop,
      ...over,
    }),
  );
}

describe('CalendarToolbar', () => {
  it('renders view picker, Filter, <, Today, > in that order with the range label', () => {
    const html = toolbar();
    const order = ['aria-haspopup="menu"', '>Filter', 'aria-label="Previous week"', '>Today<', 'aria-label="Next week"', 'Dec 27 – Jan 2'];
    const idx = order.map((s) => html.indexOf(s));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    expect(html).toContain('Week');
    expect(html).not.toMatch(/Timer|Add Event/);
  });

  it('labels < and > by the mode unit', () => {
    expect(toolbar({ mode: 'day' })).toContain('aria-label="Next day"');
    expect(toolbar({ mode: 'month' })).toContain('aria-label="Previous month"');
  });

  it('uses 48px pill buttons everywhere', () => {
    const html = toolbar({ open: 'view' });
    const buttons = html.match(/<button[^>]*>/g) ?? [];
    expect(buttons.length).toBeGreaterThanOrEqual(8); // 5 toolbar + 3 menu items
    for (const b of buttons) expect(b).toMatch(/\bpill\b|min-h-\[(4[89]|5\d)px\]/);
  });

  it('opens the Day / Week / Month menu with the current mode checked', () => {
    expect(toolbar()).not.toContain('role="menu"');
    const html = toolbar({ open: 'view', mode: 'month' });
    expect(html).toContain('role="menu"');
    expect(html.match(/role="menuitemradio"/g)).toHaveLength(3);
    expect(html).toMatch(/aria-checked="true"[^>]*>Month/);
  });
});

describe('Filter popover', () => {
  const render = (open: boolean, hidden: string[]) =>
    renderToStaticMarkup(
      createElement(FilterMenu, { open, onToggle: noop, onClose: noop, calendars: CALS, hidden, onToggleCalendar: noop, onShowAll: noop }),
    );

  it('is closed by default and shows no badge when nothing is hidden', () => {
    const html = render(false, []);
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('role="dialog"');
    expect(html).toContain('aria-label="Filter"');
  });

  it('badges the button with the number of hidden calendars (unknown ids ignored)', () => {
    const html = render(false, ['calendar.kid_1', 'calendar.removed']);
    expect(html).toContain('aria-label="Filter, 1 hidden"');
    expect(html).toMatch(/>1<\/span>/);
    expect(hiddenCount(CALS, ['calendar.kid_1', 'calendar.family', 'calendar.removed'])).toBe(2);
  });

  it('holds the calendar toggle chips and one Show all', () => {
    const html = render(true, ['calendar.kid_1']);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-expanded="true"');
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(2);
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(1);
    expect(html).toContain('border-dashed'); // hidden chip is outlined
    expect(html.match(/Show all/g)).toHaveLength(1);
    expect(html).toContain('1 of 3 hidden');
  });

  it('disables Show all when nothing is hidden', () => {
    expect(render(true, [])).toMatch(/<button[^>]*disabled=""[^>]*>Show all/);
  });
});

describe('attachDismiss', () => {
  const key = (k: string) => Object.assign(new Event('keydown'), { key: k });

  it('closes on outside presses and Escape, not on inside presses or other keys', () => {
    const doc = new EventTarget();
    const onClose = vi.fn();
    let inside = false;
    const stop = attachDismiss({ doc, isInside: () => inside, onClose });
    inside = true;
    doc.dispatchEvent(new Event('pointerdown'));
    doc.dispatchEvent(key('Enter'));
    expect(onClose).not.toHaveBeenCalled();
    inside = false;
    doc.dispatchEvent(new Event('pointerdown'));
    expect(onClose).toHaveBeenCalledTimes(1);
    doc.dispatchEvent(key('Escape'));
    expect(onClose).toHaveBeenCalledTimes(2);
    stop();
    doc.dispatchEvent(new Event('pointerdown'));
    doc.dispatchEvent(key('Escape'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('MonthCell', () => {
  const ev = (i: number): CalendarEvent => ({
    id: `e${i}`,
    calendar: 'calendar.family',
    label: 'Family',
    color: '#7c9cff',
    summary: `Event ${i}`,
    start: new Date(2026, 11, 26, 8 + i).toISOString(),
    end: new Date(2026, 11, 26, 9 + i).toISOString(),
    allDay: false,
    location: null,
  });
  const cell = (n: number, inMonth = true) =>
    renderToStaticMarkup(
      createElement(MonthCell, {
        day: new Date(2026, 11, 26),
        inMonth,
        today: false,
        events: Array.from({ length: n }, (_, i) => ev(i)),
        weather: { date: '2026-12-26', condition: 'sunny', high: 41.6, low: 30.2, precipitation_probability: 10, source: 'daily' },
        rows: 3,
        onOpen: noop,
      }),
    );

  it('shows "+N more" when a day has more events than fit', () => {
    const html = cell(5);
    expect(html).toContain('+3 more');
    expect(html).toContain('Event 0');
    expect(html).toContain('Event 1');
    expect(html).not.toContain('Event 2');
    expect(html).toContain('5 events');
  });

  it('shows every event and no "+N more" when they fit', () => {
    const html = cell(3);
    expect(html).not.toContain('more');
    expect(html).toContain('Event 2');
  });

  it('shows weather high/low and dims days of adjacent months', () => {
    const html = cell(0, false);
    expect(html).toContain('42°');
    expect(html).toContain('30°');
    expect(html).toContain('opacity-40');
    expect(cell(0, true)).not.toContain('opacity-40');
  });
});
