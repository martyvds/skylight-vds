import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import type { HaState } from '../src/ha/types.js';
import { ScreenActions } from '../src/settings/actions.js';
import { Scheduler } from '../src/settings/scheduler.js';
import { SettingsStore, type SettingsPatch } from '../src/settings/store.js';
import { mockHaWith, runtimeFor, st } from './mock-ha.js';

const NOON = '2026-03-02T18:00:00Z'; // 12:00 Chicago

function setup(attrs: Record<string, unknown> | null, saved: SettingsPatch = {}, opts: { global?: number; screen?: number } = {}) {
  const dashboard = normalizeConfig({
    ...(opts.global !== undefined ? { default_brightness: opts.global } : {}),
    screens: [
      {
        id: 'kitchen',
        label: 'Kitchen',
        brightness_service: 'rest_command.kitchen_brightness',
        screen_on_service: 'rest_command.kitchen_screen_on',
        screen_off_service: 'rest_command.kitchen_screen_off',
        status_entity: 'sensor.kitchen_tablet',
        ...(opts.screen !== undefined ? { default_brightness: opts.screen } : {}),
      },
      {
        id: 'hallway',
        label: 'Hallway',
        brightness_service: 'rest_command.hallway_brightness',
        screen_on_service: 'rest_command.hallway_screen_on',
        screen_off_service: 'rest_command.hallway_screen_off',
      },
    ],
  });
  const states: HaState[] = attrs ? [st('sensor.kitchen_tablet', 'online', attrs)] : [];
  const ha = mockHaWith(states);
  ha.getCoreConfig.mockResolvedValue({ time_zone: 'America/Chicago' });
  const store = new SettingsStore({ path: null, log: () => undefined });
  store.update('kitchen', {
    screenOnEnabled: true,
    screenOnTime: '06:00',
    screenOffEnabled: true,
    screenOffTime: '23:00',
    brightness: null,
    dimLevel: null,
    ...saved,
  });
  let now = Date.parse(NOON);
  const logs: string[] = [];
  const scheduler = new Scheduler({
    dashboard,
    store,
    ha,
    actions: new ScreenActions({ ha, demo: false, log: () => undefined }),
    now: () => now,
    log: (m) => logs.push(m),
  });
  const calls = () =>
    ha.callService.mock.calls.map((c) => {
      const [ , service, data] = c as unknown as [string, string, Record<string, unknown>];
      return service + (data.value !== undefined ? '=' + String(data.value) : '');
    });
  return { dashboard, ha, store, scheduler, calls, logs, setNow: (iso: string) => (now = Date.parse(iso)), states };
}

describe('restart reconciliation (0.1.12)', () => {
  it('does nothing when the screen is already on and at the desired brightness', async () => {
    const s = setup({ screen_brightness: 100, screen_on: true, screensaver_active: false });
    s.scheduler.start();
    try {
      await vi.waitFor(() => expect(s.logs.some((l) => l.includes('kitchen: reconcile'))).toBe(true));
      await new Promise((r) => setTimeout(r, 10));
      await s.scheduler.tick();
      expect(s.calls()).toEqual([]);
      expect(s.logs).toContain('[scheduler] kitchen: reconcile (screen_on=on, brightness=100): no action');
    } finally {
      s.scheduler.stop();
    }
  });

  it('already on: never calls screen_on; applies the default brightness only once when it differs', async () => {
    const s = setup({ screen_brightness: 50, screen_on: true, screensaver_active: true });
    await s.scheduler.reconcile();
    expect(s.calls()).toEqual(['kitchen_brightness=100']);
    s.ha.callService.mockClear();
    s.states[0] = st('sensor.kitchen_tablet', 'online', { screen_brightness: 100, screen_on: true });
    await s.scheduler.reconcile();
    expect(s.calls()).toEqual([]);
  });

  it('already on with a saved brightness: keeps the saved value', async () => {
    const same = setup({ screen_brightness: 45, screen_on: true }, { brightness: 45 });
    await same.scheduler.reconcile();
    expect(same.calls()).toEqual([]);

    const different = setup({ screen_brightness: 100, screen_on: true }, { brightness: 45 }, { global: 80, screen: 70 });
    await different.scheduler.reconcile();
    expect(different.calls()).toEqual(['kitchen_brightness=45']);
    expect(different.store.get('kitchen').brightness).toBe(45);
  });

  it('turns the screen on only when the device reports it off', async () => {
    const off = setup({ screen_brightness: 1, screen_on: false });
    await off.scheduler.reconcile();
    expect(off.calls()).toEqual(['kitchen_screen_on', 'kitchen_brightness=100']);

    const saved = setup({ screen_brightness: 1, screen_on: false }, { brightness: 0 });
    await saved.scheduler.reconcile();
    expect(saved.calls()).toEqual(['kitchen_screen_on', 'kitchen_brightness=0']);
  });

  it('leaves power and brightness alone when the status is unknown', async () => {
    for (const attrs of [null, {}, { screen_on: 'false' }]) {
      const s = setup(attrs);
      await s.scheduler.reconcile();
      expect(s.calls()).toEqual([]);
      expect(s.logs).toContain('[scheduler] kitchen: reconcile (screen_on=unknown, brightness=unknown): no action');
    }
    const s = setup({ screen_brightness: 20, screen_on: false });
    s.states[0] = st('sensor.kitchen_tablet', 'unavailable', { screen_brightness: 20, screen_on: false });
    await s.scheduler.reconcile();
    expect(s.calls()).toEqual([]);

    const f = setup(null);
    f.ha.getState.mockRejectedValue(new Error('down'));
    await f.scheduler.reconcile();
    expect(f.calls()).toEqual([]);
  });

  it('inside the off window still turns the screen off and sends no brightness', async () => {
    const s = setup({ screen_brightness: 20, screen_on: true });
    s.setNow('2026-03-03T06:00:00Z'); // 00:00 Chicago
    await s.scheduler.reconcile();
    expect(s.calls()).toEqual(['kitchen_screen_off']);
  });

  it('inside the dim window applies the dim level only if the reading differs', async () => {
    const opts = { dimLevel: 20, dimStart: '11:00', dimEnd: '13:00', brightness: 60 };
    const a = setup({ screen_brightness: 60, screen_on: true }, opts);
    await a.scheduler.reconcile();
    expect(a.calls()).toEqual(['kitchen_brightness=20']);
    const b = setup({ screen_brightness: 20, screen_on: true }, opts);
    await b.scheduler.reconcile();
    expect(b.calls()).toEqual([]);
  });
});

describe('default_brightness', () => {
  const morning = '2026-03-03T12:00:00Z'; // 06:00 Chicago

  it('defaults to 100; per-screen override wins over the global option', () => {
    expect(setup(null).dashboard.defaultBrightness).toBe(100);
    expect(setup(null).dashboard.screens[0]!.defaultBrightness).toBe(100);
    const g = setup(null, {}, { global: 70 });
    expect(g.dashboard.screens.map((s) => s.defaultBrightness).slice(0, 2)).toEqual([70, 70]);
    const p = setup(null, {}, { global: 70, screen: 0 });
    expect(p.dashboard.screens.map((s) => s.defaultBrightness).slice(0, 2)).toEqual([0, 70]);
  });

  it('rejects values outside 0-100 and non-integers', () => {
    for (const v of [-1, 101, 2.5, 'bright']) {
      expect(() => normalizeConfig({ default_brightness: v })).toThrow();
      expect(() => normalizeConfig({ screens: [{ id: 'kitchen', label: 'Kitchen', default_brightness: v }] })).toThrow();
    }
  });

  it.each([
    ['global default', {}, {}, 100],
    ['configured global', {}, { global: 75 }, 75],
    ['screen default', {}, { global: 75, screen: 60 }, 60],
    ['saved brightness', { brightness: 35 }, { global: 75, screen: 60 }, 35],
  ] as const)('morning on and undim use the %s', async (_name, saved, opts, want) => {
    const a = setup(null, saved, opts);
    a.setNow(morning);
    expect(await a.scheduler.tick()).toEqual(['screen_on']);
    expect(a.calls()).toEqual(['kitchen_screen_on', 'kitchen_brightness=' + want]);

    const b = setup(null, { ...saved, dimLevel: 10, dimStart: '11:00', dimEnd: '13:00' }, opts);
    b.setNow('2026-03-02T17:00:00Z'); // 11:00
    expect(await b.scheduler.tick()).toEqual(['dim']);
    b.setNow('2026-03-02T19:00:00Z'); // 13:00
    expect(await b.scheduler.tick()).toEqual(['undim']);
    expect(b.calls()).toEqual(['kitchen_brightness=10', 'kitchen_brightness=' + want]);
  });

  it('settings API returns the effective default and the live device attributes', async () => {
    const s = setup({ screen_brightness: 42, screen_on: true, screensaver_active: true }, {}, { global: 75, screen: 60 });
    const app = createApp({ config: runtimeFor(s.dashboard), ha: s.ha, settingsStore: s.store, log: () => undefined });
    const res = await request(app).get('/api/settings?screen=kitchen').expect(200);
    expect(res.body.settings.brightness).toBeNull();
    expect(res.body.effective.brightness).toBe(60);
    expect(res.body.defaults.brightness).toBe(60);
    expect(res.body.status).toMatchObject({ brightnessPct: 42, screenOn: true, screensaverActive: true });
    const hall = await request(app).get('/api/settings?screen=hallway').expect(200);

    s.store.update('kitchen', { brightness: 30 });
    const saved = await request(app).get('/api/settings?screen=kitchen').expect(200);
    expect(saved.body.effective.brightness).toBe(30);
    expect(hall.body.effective.brightness).toBe(75);
  });
});
