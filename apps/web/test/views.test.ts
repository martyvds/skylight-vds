import { describe, expect, it } from 'vitest';
import { optionForView, toViewId, viewForOption, VIEWS } from '../src/views/registry';

describe('view registry', () => {
  it('has the seven tabs in order (Photos after Cameras)', () => {
    expect(VIEWS.map((v) => v.id)).toEqual(['home', 'calendar', 'chores', 'cameras', 'photos', 'controls', 'floorplan']);
  });

  it('Photos is local-only like 3D (no active_view option)', () => {
    expect(optionForView('photos')).toBeNull();
    expect(viewForOption('Photos')).toBeNull();
  });

  it('the rail fits 1280×720 with >= 48px tabs', () => {
    // TabRail: py-3 (24) + glass-chip p-1 + border (10) + 64px tabs + gap-1 (4),
    // then gap-1.5 (6) + the 64px night-dim button.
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
