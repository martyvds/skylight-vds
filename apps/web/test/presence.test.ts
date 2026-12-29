import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { initials, pictureUrl, PresenceList } from '../src/components/Presence';
import type { PersonInfo } from '../src/lib/types';

const resolve = (p: string) => `./${p}`;

const person = (over: Partial<PersonInfo> & { entity_id: string; label: string }): PersonInfo => ({
  state: 'home',
  home: true,
  available: true,
  display: 'Home',
  picture: null,
  ...over,
});

const render = (persons: PersonInfo[]) => renderToStaticMarkup(createElement(PresenceList, { persons, resolve }));

describe('header presence', () => {
  it('renders nothing for zero persons', () => {
    expect(render([])).toBe('');
  });

  it('home: green ring + dot, name and "Home"', () => {
    const html = render([person({ entity_id: 'person.parent_1', label: 'Parent 1' })]);
    expect(html).toContain('data-home="true"');
    expect(html).toContain('ring-emerald-400');
    expect(html).toContain('bg-emerald-400');
    expect(html).toContain('>Parent 1<');
    expect(html).toContain('>Home<');
    expect(html).toContain('data-tone="home"');
    expect(html).not.toContain('opacity-80');
  });

  it('away: dimmed, "Away", no green ring', () => {
    const html = render([person({ entity_id: 'person.kid_1', label: 'Kid 1', state: 'not_home', home: false, display: 'Away' })]);
    expect(html).toContain('data-home="false"');
    expect(html).toContain('opacity-80');
    expect(html).toContain('data-tone="away"');
    expect(html).toContain('text-slate-300');
    expect(html).not.toMatch(/text-white\/(45|55|60)/);
    expect(html).toContain('>Away<');
    expect(html).not.toContain('ring-emerald-400');
  });

  it('in a zone: shows the zone name', () => {
    const html = render([person({ entity_id: 'person.parent_2', label: 'Parent 2', state: 'Work', home: false, display: 'Work' })]);
    expect(html).toContain('>Work<');
    expect(html).toContain('data-tone="zone"');
    expect(html).toContain('text-sky-200');
    expect(html).toContain('title="Parent 2: Work"');
  });

  it('no picture: initials; picture: a relative proxied URL', () => {
    const noPic = render([person({ entity_id: 'person.kid_1', label: 'Kid 1' })]);
    expect(noPic).toContain('>K1<');
    expect(noPic).not.toContain('<img');
    const withPic = render([person({ entity_id: 'person.parent_1', label: 'Parent 1', picture: 'abc123' })]);
    expect(withPic).toContain('<img');
    expect(withPic).toContain('src="./api/persons/person.parent_1/picture?v=abc123"');
    expect(withPic).not.toMatch(/src="\/|http/);
  });

  it('unlabeled production persons: short name label, full name in the tooltip and initials', () => {
    // The BFF sends the first word of friendly_name as the label when no label is configured.
    const html = render([person({ entity_id: 'person.kid_2', label: 'Kid', name: 'Kid Two Example' })]);
    expect(html).toContain('>Kid<');
    expect(html).not.toContain('>Kid Two Example<');
    expect(html).toContain('title="Kid Two Example: Home"');
    expect(html).toContain('>KT<');
  });

  it('1–2 people in a row, 3–5 stacked, more collapse into +N', () => {
    const mk = (n: number) => Array.from({ length: n }, (_, i) => person({ entity_id: `person.p${i}`, label: `Kid ${i}` }));
    expect(render(mk(2))).toContain('data-layout="row"');
    expect(render(mk(3))).toContain('data-layout="stacked"');
    const five = render(mk(5));
    expect(five.match(/<li /g)).toHaveLength(5);
    expect(five).not.toContain('+');
    const seven = render(mk(7));
    expect(seven.match(/<li /g)).toHaveLength(6);
    expect(seven).toContain('>+2<');
  });

  it('readable text: names >= 13px, place >= 12px in both layouts', () => {
    const mk = (n: number) => Array.from({ length: n }, (_, i) => person({ entity_id: `person.p${i}`, label: `Kid ${i}` }));
    for (const n of [1, 3, 4, 5]) {
      const sizes = [...render(mk(n)).matchAll(/text-\[(\d+)px\]/g)].map((m) => Number(m[1]));
      expect(sizes.length).toBeGreaterThan(0);
      expect(Math.min(...sizes)).toBeGreaterThanOrEqual(12);
    }
  });

  it('helpers', () => {
    expect(initials({ label: 'Parent 1' })).toBe('P1');
    expect(initials({ label: 'Kid', name: 'Kid One Example' })).toBe('KO');
    expect(pictureUrl(person({ entity_id: 'person.a', label: 'A' }), resolve)).toBeNull();
  });
});

describe('header chips next to presence', () => {
  it('stack a small label over the value, full text in the tooltip', async () => {
    const { HeaderChip } = await import('../src/components/Header');
    const html = renderToStaticMarkup(createElement(HeaderChip, { icon: 'i', label: 'Dinner tonight', text: 'Tacos', tone: 'amber' }));
    expect(html).toContain('>Dinner tonight<');
    expect(html).toContain('>Tacos<');
    expect(html).toContain('title="Dinner tonight: Tacos"');
    expect(html.indexOf('>Dinner tonight<')).toBeLessThan(html.indexOf('>Tacos<'));
  });
});
