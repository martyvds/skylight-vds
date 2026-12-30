import { describe, expect, it } from 'vitest';
import { ViewSync } from '../src/lib/viewSync';
import { optionForView, toViewId, viewForOption, VIEWS } from '../src/views/registry';

describe('view registry', () => {
  it('has the eight tabs in order (Photos after Cameras, Settings last after 3D)', () => {
    expect(VIEWS.map((v) => v.id)).toEqual([
      'home',
      'calendar',
      'chores',
      'cameras',
      'photos',
      'controls',
      'floorplan',
      'settings',
    ]);
    expect(VIEWS[VIEWS.length - 1]!.label).toBe('Settings');
  });

  it('Settings is local-only and is never written to the active_view helper', () => {
    expect(optionForView('settings')).toBeNull();
    expect(viewForOption('Settings')).toBeNull();
    const sync = new ViewSync({ enabled: true, initialView: 'home' });
    sync.observe('Home', true); // baseline
    expect(sync.select('settings')).toBeNull();
    const sync2 = new ViewSync({ enabled: true, initialView: 'settings' });
    expect(sync2.observe('Calendar', true)).toEqual({ switchTo: null, write: null });
  });

  it('Photos is local-only like 3D (no active_view option)', () => {
    expect(optionForView('photos')).toBeNull();
    expect(viewForOption('Photos')).toBeNull();
  });

  it('the rail fits 1280×720 with >= 48px tabs (8 tabs + the Dim button)', () => {
    // TabRail: py-3 (24) + glass-chip p-1 + border (10) + 64px tabs + gap-1 (4),
    // then gap-1.5 (6) + the 64px night-dim button.
    expect(VIEWS.length).toBe(8);
    const rail = 24 + 10 + VIEWS.length * 64 + (VIEWS.length - 1) * 4 + 6 + 64;
    expect(rail).toBeLessThanOrEqual(720);
  });

  it('maps active_view helper options to views and back', () => {
    for (const opt of ['Home', 'Calendar', 'Chores', 'Cameras', 'Controls']) {
      const v = viewForOption(opt);
      expect(v).not.toBeNull();
      expect(optionForView(v!)).toBe(opt);
    }
    expect(viewForOption(' chores ')).toBe('chores');
    expect(viewForOption('Basement')).toBeNull();
    expect(viewForOption(null)).toBeNull();
    expect(optionForView('floorplan')).toBeNull(); // local-only v2 stub
  });

  it('accepts the legacy dashboard id', () => {
    expect(toViewId('dashboard')).toBe('home');
    expect(toViewId('cameras')).toBe('cameras');
    expect(toViewId('nope')).toBeNull();
  });
});
