import { describe, expect, it, vi } from 'vitest';
import { LiveClient } from '../src/lib/live';
import { resolveScreen, SCREEN_KEY } from '../src/lib/screen';
import type { SettingsData } from '../src/lib/types';
import { shownBrightness, withPatch } from '../src/views/SettingsView';

function mem(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

describe('resolveScreen', () => {
  it('?screen= wins and is saved to localStorage', () => {
    const s = mem({ [SCREEN_KEY]: 'hallway' });
    expect(resolveScreen({ search: '?screen=kitchen', storage: s, configured: ['kitchen', 'hallway', 'default'] })).toEqual({
      id: 'kitchen',
      requested: 'kitchen',
      fellBack: false,
    });
    expect(s.m.get(SCREEN_KEY)).toBe('kitchen');
  });

  it('uses the saved value without a query, else "default"', () => {
    expect(resolveScreen({ search: '', storage: mem({ [SCREEN_KEY]: 'hallway' }), configured: ['hallway', 'default'] }).id).toBe(
      'hallway',
    );
    expect(resolveScreen({ search: '', storage: mem(), configured: ['default'] })).toEqual({
      id: 'default',
      requested: null,
      fellBack: false,
    });
    expect(resolveScreen({ search: '', storage: null }).id).toBe('default');
  });

  it('an id that is not configured falls back to "default" (and stays saved)', () => {
    const s = mem();
    expect(resolveScreen({ search: '?screen=garage', storage: s, configured: ['kitchen', 'default'] })).toEqual({
      id: 'default',
      requested: 'garage',
      fellBack: true,
    });
    expect(s.m.get(SCREEN_KEY)).toBe('garage');
  });

  it('ignores invalid ids', () => {
    const s = mem();
    expect(resolveScreen({ search: '?screen=a%20b', storage: s }).id).toBe('default');
    expect(s.m.size).toBe(0);
  });
});

describe('LiveClient settings / package messages', () => {
  it('routes settings by screen and keeps the last package status', () => {
    const c = new LiveClient('ws://unused');
    const onSettings = vi.fn();
    const onPackage = vi.fn();
    c.onSettings(onSettings);
    c.onPackage(onPackage);
    c.handleMessage({
      type: 'settings',
      screen: 'kitchen',
      effective: { screensaverIntervalSeconds: 30, screensaverIdleMinutes: 0 },
      updatedAt: null,
    });
    c.handleMessage({ type: 'package', configured: true, active: true, detectedAt: '2026-01-01T00:00:00Z', eventType: null });
    expect(onSettings).toHaveBeenCalledWith(expect.objectContaining({ screen: 'kitchen' }));
    expect(c.getSettings('kitchen')?.effective.screensaverIdleMinutes).toBe(0);
    expect(c.getSettings('hallway')).toBeNull();
    expect(onPackage).toHaveBeenCalledWith({ configured: true, active: true, detectedAt: '2026-01-01T00:00:00Z', eventType: null });
    expect(c.getPackage()?.active).toBe(true);
  });
});

describe('Settings optimistic patch', () => {
  it('null resets the effective value to the default', () => {
    const eff = {
      brightness: 60,
      screensaverIntervalSeconds: 30,
      screensaverIdleMinutes: 5,
      dimLevel: null,
      dimStart: '22:00',
      dimEnd: '06:00',
      screenOffEnabled: false,
      screenOffTime: '23:00',
      screenOnEnabled: false,
      screenOnTime: '06:30',
    };
    const d = {
      effective: eff,
      defaults: { ...eff, brightness: 100, screensaverIntervalSeconds: 15 },
      settings: { ...eff, brightness: 60, screensaverIntervalSeconds: 30, screensaverIdleMinutes: null, dimStart: null, dimEnd: null },
    } as unknown as SettingsData;
    const r = withPatch(d, { screensaverIntervalSeconds: null, brightness: 40 });
    expect(r.effective.screensaverIntervalSeconds).toBe(15);
    expect(r.effective.brightness).toBe(40);
    expect(r.settings.screensaverIntervalSeconds).toBeNull();
  });
});

describe('Settings brightness slider start value', () => {
  const base = (brightness: number | null, status: SettingsData['status']) =>
    ({
      settings: { brightness },
      effective: { brightness: brightness ?? 100 },
      status,
    }) as unknown as SettingsData;
  const status = (brightnessPct: number | null | undefined) => ({ entity_id: 'sensor.tablet_brightness', state: '80', brightness: null, brightnessPct });

  it('saved brightness wins', () => {
    expect(shownBrightness(base(40, status(80)))).toEqual({ value: 40, fromDevice: false });
  });

  it('no saved brightness: starts from the effective default, not the tablet reading', () => {
    expect(shownBrightness(base(null, status(80)))).toEqual({ value: 100, fromDevice: false });
    expect(shownBrightness(base(null, status(0)))).toEqual({ value: 100, fromDevice: false });
    const custom = base(null, status(20));
    custom.effective.brightness = 65;
    expect(shownBrightness(custom)).toEqual({ value: 65, fromDevice: false });
  });

  it('falls back to 100 without a reading or status entity', () => {
    expect(shownBrightness(base(null, status(null)))).toEqual({ value: 100, fromDevice: false });
    expect(shownBrightness(base(null, status(undefined)))).toEqual({ value: 100, fromDevice: false });
    expect(shownBrightness(base(null, undefined))).toEqual({ value: 100, fromDevice: false });
  });
});
