import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { normalizeConfig } from '../src/config.js';
import { ScreenActions } from '../src/settings/actions.js';
import {
  capabilitiesOf,
  defaultsFor,
  effectiveSettings,
  eventsAt,
  inWindow,
  localMinute,
  reconcileTarget,
  type Capabilities,
  type EffectiveSettings,
} from '../src/settings/schedule.js';
import { Scheduler } from '../src/settings/scheduler.js';
import { DEFAULT_SCREEN_SETTINGS, SettingsStore } from '../src/settings/store.js';

const m = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));
const ALL: Capabilities = { brightness: true, screenOn: true, screenOff: true, status: false };
const eff = (over: Partial<EffectiveSettings> = {}): EffectiveSettings => ({
  brightness: 80,
  screensaverIntervalSeconds: 15,
  screensaverIdleMinutes: 5,
  dimLevel: 20,
  dimStart: '21:00',
  dimEnd: '07:00',
  screenOffEnabled: true,
  screenOffTime: '23:00',
  screenOnEnabled: true,
  screenOnTime: '06:30',
  ...over,
});

describe('window membership', () => {
  it('handles same-day and cross-midnight windows', () => {
    expect(inWindow(m('12:00'), '09:00', '17:00')).toBe(true);
    expect(inWindow(m('17:00'), '09:00', '17:00')).toBe(false);
    expect(inWindow(m('23:30'), '23:00', '06:30')).toBe(true);
    expect(inWindow(m('00:00'), '23:00', '06:30')).toBe(true);
    expect(inWindow(m('06:29'), '23:00', '06:30')).toBe(true);
    expect(inWindow(m('06:30'), '23:00', '06:30')).toBe(false);
    expect(inWindow(m('12:00'), '23:00', '06:30')).toBe(false);
    expect(inWindow(m('12:00'), '10:00', '10:00')).toBe(false);
    expect(inWindow(m('12:00'), 'nope', '10:00')).toBe(false);
  });
});

describe('eventsAt', () => {
  it('fires off, on, dim and undim at their minutes', () => {
    expect(eventsAt(m('23:00'), eff(), ALL)).toEqual(['screen_off']);
    expect(eventsAt(m('06:30'), eff(), ALL)).toEqual(['screen_on']);
    expect(eventsAt(m('21:00'), eff(), ALL)).toEqual(['dim']);
    expect(eventsAt(m('12:00'), eff(), ALL)).toEqual([]);
  });

  it('suppresses the undim while the screen is off (it would light the screen)', () => {
    expect(eventsAt(m('07:00'), eff({ screenOnTime: '07:30' }), ALL)).toEqual([]);
    expect(eventsAt(m('07:00'), eff(), ALL)).toEqual(['undim']);
  });

  it('off wins over dim in the same minute', () => {
    expect(eventsAt(m('23:00'), eff({ dimStart: '23:00' }), ALL)).toEqual(['screen_off']);
  });

  it('respects enable toggles, capabilities and an unset dim level', () => {
    expect(eventsAt(m('23:00'), eff({ screenOffEnabled: false }), ALL)).toEqual([]);
    expect(eventsAt(m('23:00'), eff(), { ...ALL, screenOff: false })).toEqual([]);
    expect(eventsAt(m('21:00'), eff({ dimLevel: null }), ALL)).toEqual([]);
    expect(eventsAt(m('21:00'), eff(), { ...ALL, brightness: false })).toEqual([]);
    expect(eventsAt(m('23:00'), eff({ screenOnTime: '23:00' }), ALL)).toEqual([]);
  });
});

describe('reconcileTarget', () => {
  const saved = { ...DEFAULT_SCREEN_SETTINGS };
  it('inside the off window (across midnight) ensures off', () => {
    expect(reconcileTarget(m('02:00'), saved, eff(), ALL)).toEqual({ power: 'off', brightness: null });
  });
  it('outside the off window turns the screen on only when the device reports it off', () => {
    expect(reconcileTarget(m('12:00'), saved, eff(), ALL)).toEqual({ power: null, brightness: null });
    expect(reconcileTarget(m('12:00'), saved, eff(), ALL, true)).toEqual({ power: null, brightness: null });
    expect(reconcileTarget(m('12:00'), saved, eff(), ALL, false)).toEqual({ power: 'on', brightness: null });
    expect(reconcileTarget(m('12:00'), saved, eff({ screenOnEnabled: false }), ALL, false)).toEqual({ power: null, brightness: null });
    expect(reconcileTarget(m('02:00'), saved, eff(), ALL, false)).toEqual({ power: 'off', brightness: null });
  });
  it('without power actions applies dim or effective brightness only when the reading differs', () => {
    const e = eff({ screenOffEnabled: false, screenOnEnabled: false });
    expect(reconcileTarget(m('22:00'), saved, e, ALL, true, 80)).toEqual({ power: null, brightness: 20 });
    expect(reconcileTarget(m('12:00'), saved, e, ALL, true, 40)).toEqual({ power: null, brightness: 80 });
    expect(reconcileTarget(m('12:00'), saved, e, ALL, true, 80)).toEqual({ power: null, brightness: null });
    expect(reconcileTarget(m('12:00'), saved, e, ALL, true, null)).toEqual({ power: null, brightness: null });
    expect(reconcileTarget(m('12:00'), { ...saved, brightness: 30 }, { ...e, dimLevel: null }, ALL, true, 80)).toEqual({
      power: null,
      brightness: 30,
    });
    expect(reconcileTarget(m('22:00'), saved, e, { ...ALL, brightness: false }, true, 80)).toEqual({ power: null, brightness: null });
  });
  it('a disabled morning-on never turns the screen off at noon', () => {
    expect(reconcileTarget(m('12:00'), saved, eff({ screenOnEnabled: false }), ALL).power).toBeNull();
  });
});

describe('localMinute', () => {
  const at = new Date('2026-03-01T05:30:00Z');
  it('uses the given time zone', () => {
    expect(localMinute(at, 'UTC')).toEqual({ key: '2026-03-01 05:30', minute: 330 });
    expect(localMinute(at, 'America/New_York')).toEqual({ key: '2026-03-01 00:30', minute: 30 });
    expect(localMinute(at, 'Asia/Tokyo')).toEqual({ key: '2026-03-01 14:30', minute: 870 });
  });
  it('falls back to the system zone for an unknown zone', () => {
    expect(localMinute(at, 'Not/AZone')).toEqual(localMinute(at, undefined));
  });
});

describe('Scheduler', () => {
  const dashboard = normalizeConfig({
    screensaver_quiet_start: '22:00',
    screensaver_quiet_end: '06:00',
    screens: [
      {
        id: 'kitchen',
        label: 'Kitchen',
        brightness_service: 'rest_command.kitchen_brightness',
        screen_on_service: 'rest_command.kitchen_screen_on',
        screen_off_service: 'rest_command.kitchen_screen_off',
      },
      { id: 'hallway', label: 'Hallway' },
    ],
  });

  function setup(file: string | null, nowIso: string, tz = 'America/New_York') {
    const calls: string[] = [];
    const ha = {
      callService: vi.fn(async (_d: string, s: string, data: Record<string, unknown>) => {
        calls.push(`${s}${data.value !== undefined ? `=${data.value}` : ''}`);
        return {};
      }),
      getCoreConfig: vi.fn(async () => ({ time_zone: tz })),
    };
    const store = new SettingsStore({ path: file, log: () => undefined });
    let now = Date.parse(nowIso);
    const scheduler = new Scheduler({
      dashboard,
      store,
      actions: new ScreenActions({ ha, demo: false, log: () => undefined }),
      ha,
      now: () => now,
      log: () => undefined,
    });
    return { calls, ha, store, scheduler, setNow: (iso: string) => (now = Date.parse(iso)) };
  }

  it('fires at the local minute of the HA time zone, once per minute', async () => {
    const s = setup(null, '2026-03-02T04:00:10Z'); // 23:00 in New York
    s.store.update('kitchen', { screenOffEnabled: true, screenOffTime: '23:00', screenOnEnabled: true, screenOnTime: '06:30' });
    expect(await s.scheduler.tick()).toEqual(['screen_off']);
    s.setNow('2026-03-02T04:00:50Z');
    expect(await s.scheduler.tick()).toEqual([]);
    expect(s.calls).toEqual(['kitchen_screen_off']);
  });

  it('does not re-fire after a restart within the same minute (markers persist)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skylight-sched-'));
    try {
      const file = path.join(dir, 'settings.json');
      const a = setup(file, '2026-03-02T11:30:05Z'); // 06:30 NY
      a.store.update('kitchen', { screenOnEnabled: true, screenOnTime: '06:30', brightness: 60 });
      expect(await a.scheduler.tick()).toEqual(['screen_on']);
      expect(a.calls).toEqual(['kitchen_screen_on', 'kitchen_brightness=60']);
      const b = setup(file, '2026-03-02T11:30:40Z');
      expect(await b.scheduler.tick()).toEqual([]);
      expect(b.calls).toEqual([]);
      b.setNow('2026-03-03T11:30:01Z'); // next day fires again
      expect(await b.scheduler.tick()).toEqual(['screen_on']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('morning on with no saved brightness calls screen_on, then the default brightness', async () => {
    const s = setup(null, '2026-03-02T11:30:05Z'); // 06:30 NY
    s.store.update('kitchen', { screenOnEnabled: true, screenOnTime: '06:30' });
    expect(await s.scheduler.tick()).toEqual(['screen_on']);
    expect(s.calls).toEqual(['kitchen_screen_on', 'kitchen_brightness=100']);
  });

  it('morning on inside the dim window still uses the configured dim level', async () => {
    const s = setup(null, '2026-03-02T11:30:05Z'); // 06:30 NY
    s.store.update('kitchen', { screenOnEnabled: true, screenOnTime: '06:30', dimLevel: 10, dimStart: '22:00', dimEnd: '07:00' });
    expect(await s.scheduler.tick()).toEqual(['screen_on']);
    expect(s.calls).toEqual(['kitchen_screen_on', 'kitchen_brightness=10']);
  });

  it('startup reconciliation without a status reading does not turn the screen on or change brightness', async () => {
    const s = setup(null, '2026-03-02T17:00:00Z'); // 12:00 NY
    s.store.update('kitchen', { screenOffEnabled: true, screenOffTime: '23:00', screenOnEnabled: true, screenOnTime: '06:30' });
    await s.scheduler.reconcile();
    expect(s.calls).toEqual([]);
    const t = setup(null, '2026-03-02T17:00:00Z');
    t.store.update('kitchen', { screenOnEnabled: true, screenOnTime: '06:30', brightness: 55 });
    await t.scheduler.reconcile();
    expect(t.calls).toEqual([]);
  });

  it('logs "[scheduler] started" with the time zone and screen count (no services)', async () => {
    const lines: string[] = [];
    const ha = { getCoreConfig: vi.fn(async () => ({ time_zone: 'America/New_York' })), callService: vi.fn(async () => ({})) };
    const sch = new Scheduler({
      dashboard,
      store: new SettingsStore({ path: null, log: () => undefined }),
      actions: new ScreenActions({ ha, demo: false, log: () => undefined }),
      ha,
      log: (m) => lines.push(m),
    });
    sch.start();
    try {
      await vi.waitFor(() => expect(lines).toContain('[scheduler] started (tz=America/New_York, screens=1)'));
      expect(lines.join('\n')).not.toMatch(/rest_command|kitchen_/);
    } finally {
      sch.stop();
    }
  });

  it('dims at dim start and restores the default brightness at dim end', async () => {
    const s = setup(null, '2026-03-02T03:00:00Z'); // 22:00 NY = quiet start default
    s.store.update('kitchen', { dimLevel: 15 });
    expect(await s.scheduler.tick()).toEqual(['dim']);
    s.setNow('2026-03-02T11:00:00Z'); // 06:00 NY
    expect(await s.scheduler.tick()).toEqual(['undim']);
    expect(s.calls).toEqual(['kitchen_brightness=15', 'kitchen_brightness=100']);
  });

  it('skips screens without services', async () => {
    const s = setup(null, '2026-03-02T04:00:00Z');
    s.store.update('hallway', { screenOffEnabled: true, screenOffTime: '23:00' });
    expect(await s.scheduler.tick()).toEqual([]);
    expect(s.ha.callService).not.toHaveBeenCalled();
  });

  it('reconciles on startup: inside the off window ensures off', async () => {
    const s = setup(null, '2026-03-02T07:00:00Z'); // 02:00 NY
    s.store.update('kitchen', { screenOffEnabled: true, screenOffTime: '23:00', screenOnEnabled: true, screenOnTime: '06:30' });
    await s.scheduler.reconcile();
    expect(s.calls).toEqual(['kitchen_screen_off']);
  });

  it('reconciles on startup inside the dim window without a reading: no action', async () => {
    const s = setup(null, '2026-03-02T02:30:00Z'); // 21:30 NY
    s.store.update('kitchen', {
      screenOffEnabled: true,
      screenOffTime: '23:00',
      screenOnEnabled: true,
      screenOnTime: '06:30',
      dimLevel: 25,
      dimStart: '21:00',
    });
    await s.scheduler.reconcile();
    expect(s.calls).toEqual([]);
  });

  it('reconcile marks the current minute so the first tick does not repeat it', async () => {
    const s = setup(null, '2026-03-02T04:00:00Z'); // 23:00 NY
    s.store.update('kitchen', { screenOffEnabled: true, screenOffTime: '23:00' });
    await s.scheduler.reconcile();
    expect(await s.scheduler.tick()).toEqual([]);
    expect(s.calls).toEqual(['kitchen_screen_off']);
  });

  it('time zone: HA, else TZ env, else system', async () => {
    const s = setup(null, '2026-03-02T04:00:00Z', 'Europe/Amsterdam');
    expect(await s.scheduler.timeZone()).toBe('Europe/Amsterdam');
    const ha = { getCoreConfig: vi.fn(async () => ({})), callService: vi.fn() };
    const fromEnv = new Scheduler({
      dashboard,
      store: new SettingsStore({ path: null }),
      actions: new ScreenActions({ ha, demo: true, log: () => undefined }),
      ha,
      env: { TZ: 'Asia/Tokyo' },
      log: () => undefined,
    });
    expect(await fromEnv.timeZone()).toBe('Asia/Tokyo');
    const none = new Scheduler({
      dashboard,
      store: new SettingsStore({ path: null }),
      actions: new ScreenActions({ ha, demo: true, log: () => undefined }),
      ha: { getCoreConfig: async () => Promise.reject(new Error('down')) },
      env: {},
      log: () => undefined,
    });
    expect(await none.timeZone()).toBeUndefined();
  });

  it('effective settings fall back to the screensaver options', () => {
    const e = effectiveSettings(DEFAULT_SCREEN_SETTINGS, defaultsFor(dashboard));
    expect(e).toMatchObject({ brightness: 100, dimStart: '22:00', dimEnd: '06:00', screensaverIntervalSeconds: 15, screensaverIdleMinutes: 5 });
    expect(capabilitiesOf(dashboard.screens[1]!)).toEqual({ brightness: false, screenOn: false, screenOff: false, status: false });
  });
});
