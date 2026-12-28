import { describe, expect, it } from 'vitest';
import { optionForView, toViewId, viewForOption, VIEWS } from '../src/views/registry';

describe('view registry', () => {
  it('has the six tabs in order', () => {
    expect(VIEWS.map((v) => v.id)).toEqual(['home', 'calendar', 'chores', 'cameras', 'controls', 'floorplan']);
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
