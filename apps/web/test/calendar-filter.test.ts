import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CalendarLegend } from '../src/components/CalendarLegend';
import type { StorageLike } from '../src/lib/cache';
import {
  activeHidden,
  filterEvents,
  HIDDEN_CALENDARS_KEY,
  loadHidden,
  parseHidden,
  saveHidden,
  toggleHidden,
} from '../src/lib/calendarFilter';
import type { CalendarInfo } from '../src/lib/types';

function memoryStorage(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

const CALS: CalendarInfo[] = [
  { entity_id: 'calendar.family', label: 'Family', color: '#7c9cff' },
  { entity_id: 'calendar.parent_1', label: 'Parent 1', color: '#ff9f7c' },
  { entity_id: 'calendar.kid_1', label: 'Kid 1', color: '#7cffb2' },
];

const ev = (id: string, calendar: string) => ({ id, calendar });

describe('toggleHidden', () => {
  it('adds and removes ids without mutating the input', () => {
    const start: string[] = [];
    const a = toggleHidden(start, 'calendar.kid_1');
    expect(a).toEqual(['calendar.kid_1']);
    expect(start).toEqual([]);
    const b = toggleHidden(a, 'calendar.family');
    expect(b).toEqual(['calendar.kid_1', 'calendar.family']);
    expect(toggleHidden(b, 'calendar.kid_1')).toEqual(['calendar.family']);
  });
});

describe('persistence', () => {
  it('round-trips the hidden set under skylight.hiddenCalendars', () => {
    const s = memoryStorage();
    saveHidden(['calendar.kid_1', 'calendar.family'], s);
    expect(JSON.parse(s.map.get(HIDDEN_CALENDARS_KEY)!)).toEqual(['calendar.kid_1', 'calendar.family']);
    expect(loadHidden(s)).toEqual(['calendar.kid_1', 'calendar.family']);
  });

  it('removes the key when nothing is hidden (Show all)', () => {
    const s = memoryStorage();
    saveHidden(['calendar.kid_1'], s);
    saveHidden([], s);
    expect(s.map.has(HIDDEN_CALENDARS_KEY)).toBe(false);
    expect(loadHidden(s)).toEqual([]);
  });

  it('treats corrupt or unexpected data as nothing hidden', () => {
    expect(parseHidden(null)).toEqual([]);
    expect(parseHidden('')).toEqual([]);
    expect(parseHidden('{not json')).toEqual([]);
    expect(parseHidden('{"calendar.kid_1":true}')).toEqual([]);
    expect(parseHidden('"calendar.kid_1"')).toEqual([]);
    expect(parseHidden('null')).toEqual([]);
    expect(parseHidden('["calendar.kid_1", 3, null, "", "calendar.kid_1", {"a":1}]')).toEqual(['calendar.kid_1']);
  });

  it('survives missing or throwing storage', () => {
    expect(loadHidden(null)).toEqual([]);
    expect(() => saveHidden(['calendar.kid_1'], null)).not.toThrow();
    const broken: StorageLike = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('SecurityError');
      },
    };
    expect(loadHidden(broken)).toEqual([]);
    expect(() => saveHidden(['calendar.kid_1'], broken)).not.toThrow();
    expect(() => saveHidden([], broken)).not.toThrow();
  });
});

describe('unknown and new calendars', () => {
  it('ignores hidden ids that are not in the calendar list', () => {
    expect(activeHidden(['calendar.removed', 'calendar.kid_1'], CALS)).toEqual(['calendar.kid_1']);
    expect(activeHidden(['calendar.removed'], CALS)).toEqual([]);
  });

  it('shows newly added calendars by default', () => {
    const hidden = ['calendar.kid_1'];
    const events = [ev('1', 'calendar.kid_1'), ev('2', 'calendar.kid_2')];
    expect(filterEvents(events, hidden).map((e) => e.id)).toEqual(['2']);
  });
});

describe('filterEvents', () => {
  const events = [
    ev('a', 'calendar.family'),
    ev('b', 'calendar.kid_1'),
    ev('c', 'calendar.kid_1'),
    ev('d', 'calendar.parent_1'),
    ev('e', 'calendar.family'),
  ];

  it('returns the same array when nothing is hidden', () => {
    expect(filterEvents(events, [])).toBe(events);
  });

  it('drops events of hidden calendars', () => {
    expect(filterEvents(events, ['calendar.kid_1']).map((e) => e.id)).toEqual(['a', 'd', 'e']);
    expect(filterEvents(events, ['calendar.kid_1', 'calendar.family', 'calendar.parent_1'])).toEqual([]);
  });

  it('filters before a limit so hidden events do not crowd out visible ones', () => {
    expect(filterEvents(events, ['calendar.kid_1']).slice(0, 3).map((e) => e.id)).toEqual(['a', 'd', 'e']);
  });
});

describe('CalendarLegend', () => {
  const render = (hidden: string[], align?: 'start' | 'end') =>
    renderToStaticMarkup(
      createElement(CalendarLegend, { calendars: CALS, hidden, onToggle: () => undefined, onShowAll: () => undefined, align }),
    );

  it('renders a pressed toggle per calendar and no Show all when everything is visible', () => {
    const html = render([]);
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(3);
    expect(html).not.toContain('aria-pressed="false"');
    expect(html).not.toContain('Show all');
  });

  it('marks hidden calendars unpressed, dashed and shows Show all', () => {
    const html = render(['calendar.kid_1']);
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(2);
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(1);
    expect(html).toContain('title="Show Kid 1"');
    expect(html).toContain('border-dashed');
    expect(html).toContain('Show all');
  });

  it('ignores unknown hidden ids (no Show all for a calendar that is gone)', () => {
    expect(render(['calendar.removed'])).not.toContain('Show all');
  });

  it('gives every button a 48px touch target', () => {
    const html = render(['calendar.kid_1'], 'start');
    const buttons = html.match(/<button[^>]*>/g) ?? [];
    expect(buttons).toHaveLength(4);
    for (const b of buttons) {
      expect(b).toContain('min-h-[48px]');
      expect(b).toContain('min-w-[48px]');
    }
  });
});
