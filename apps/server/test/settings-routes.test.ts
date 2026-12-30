import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import { Broadcaster } from '../src/broadcast.js';
import { normalizeConfig } from '../src/config.js';
import { ScreenActions } from '../src/settings/actions.js';
import { settingsMessage, statusBrightnessPct } from '../src/settings/routes.js';
import { SettingsStore } from '../src/settings/store.js';
import { attachLiveSocket } from '../src/ws.js';
import { mockHaWith, runtimeFor, st } from './mock-ha.js';

const dashboard = normalizeConfig({
  screensaver_interval_seconds: 20,
  screensaver_idle_minutes: 7,
  screens: [
    {
      id: 'kitchen',
      label: 'Kitchen',
      brightness_service: 'rest_command.kitchen_brightness',
      brightness_key: 'value',
      brightness_max: 255,
      screen_on_service: 'rest_command.kitchen_screen_on',
      screen_off_service: 'rest_command.kitchen_screen_off',
      status_entity: 'light.kitchen_tablet_screen',
    },
    { id: 'hallway', label: 'Hallway' },
  ],
  package_entity: 'event.front_door_package',
});

function setup() {
  const ha = mockHaWith([
    st('light.kitchen_tablet_screen', 'on', { brightness: 128 }),
    st('event.front_door_package', new Date(Date.now() - 60_000).toISOString(), { event_type: 'package_detected' }),
  ]);
  const broadcaster = new Broadcaster();
  const published: unknown[] = [];
  broadcaster.subscribe((m) => published.push(m));
  const sleep = vi.fn(async () => undefined);
  const store = new SettingsStore({ path: null });
  const app = createApp({
    config: runtimeFor(dashboard),
    ha,
    log: () => undefined,
    broadcaster,
    settingsStore: store,
    screenActions: new ScreenActions({ ha, demo: false, log: () => undefined, sleep }),
  });
  return { ha, app, published, store, sleep };
}

describe('statusBrightnessPct (tablet brightness for the Settings slider)', () => {
  it('normalizes light.* (0-255), other brightness attributes (brightness_max) and brightness sensors', () => {
    expect(statusBrightnessPct('light.tablet', st('light.tablet', 'on', { brightness: 255 }))).toBe(100);
    expect(statusBrightnessPct('light.tablet', st('light.tablet', 'on', { brightness: 64 }))).toBe(25);
    expect(statusBrightnessPct('light.tablet', st('light.tablet', 'off', {}))).toBe(0);
    expect(statusBrightnessPct('sensor.tablet_status', st('sensor.tablet_status', 'on', { brightness: 70 }))).toBe(70);
    expect(statusBrightnessPct('sensor.tablet_status', st('sensor.tablet_status', 'on', { brightness: 51 }), 255)).toBe(20);
    expect(statusBrightnessPct('sensor.tablet_brightness', st('sensor.tablet_brightness', '80', { unit_of_measurement: '%' }))).toBe(80);
    expect(statusBrightnessPct('sensor.screen_level', st('sensor.screen_level', '42', { friendly_name: 'Tablet brightness' }))).toBe(42);
    expect(statusBrightnessPct('sensor.tablet_brightness', st('sensor.tablet_brightness', '128'), 255)).toBe(50);
  });

  it('is null when nothing usable is reported', () => {
    expect(statusBrightnessPct('sensor.tablet_status', st('sensor.tablet_status', 'online', { screen_brightness: 50 }))).toBe(50);
    expect(statusBrightnessPct('sensor.x', null)).toBeNull();
    expect(statusBrightnessPct('sensor.tablet_brightness', st('sensor.tablet_brightness', 'unavailable'))).toBeNull();
    expect(statusBrightnessPct('sensor.battery', st('sensor.battery', '55', { unit_of_measurement: 'V' }))).toBeNull();
    expect(statusBrightnessPct('binary_sensor.screen', st('binary_sensor.screen', 'on'))).toBeNull();
    expect(statusBrightnessPct('sensor.tablet_brightness', st('sensor.tablet_brightness', 'bright'))).toBeNull();
  });
});

describe('GET /api/settings', () => {
  it('returns settings, defaults, effective values and capabilities, never service strings', async () => {
    const { app } = setup();
    const res = await request(app).get('/api/settings?screen=kitchen').expect(200);
    expect(res.body).toMatchObject({
      screen: 'kitchen',
      label: 'Kitchen',
      screens: [
        { id: 'kitchen', label: 'Kitchen' },
        { id: 'hallway', label: 'Hallway' },
        { id: 'default', label: 'Default' },
      ],
      capabilities: { brightness: true, screenOn: true, screenOff: true, status: true },
      // light.* brightness is 0-255: 128 → 50%.
      status: { entity_id: 'light.kitchen_tablet_screen', state: 'on', brightness: 128, brightnessPct: 50 },
      defaults: { screensaverIntervalSeconds: 20, screensaverIdleMinutes: 7, brightness: 100 },
      effective: { screensaverIntervalSeconds: 20, screensaverIdleMinutes: 7 },
      settings: { brightness: null, screenOffEnabled: false },
      updatedAt: null,
    });
    expect(JSON.stringify(res.body)).not.toMatch(/rest_command|kitchen_brightness|screen_on_service/);
  });

  it('defaults to the "default" screen; unknown screens are 404', async () => {
    const { app } = setup();
    const res = await request(app).get('/api/settings').expect(200);
    expect(res.body.screen).toBe('default');
    expect(res.body.capabilities).toEqual({ brightness: false, screenOn: false, screenOff: false, status: false });
    expect(res.body.status).toBeUndefined();
    await request(app).get('/api/settings?screen=garage').expect(404);
  });
});

describe('PUT /api/settings', () => {
  it('validates, persists per screen, broadcasts, and applies a saved brightness', async () => {
    const { app, ha, published } = setup();
    const res = await request(app)
      .put('/api/settings?screen=kitchen')
      .send({ brightness: 50, screensaverIntervalSeconds: 30, screenOffEnabled: true, screenOffTime: '22:30' })
      .expect(200);
    expect(res.body.settings).toMatchObject({ brightness: 50, screensaverIntervalSeconds: 30, screenOffTime: '22:30' });
    expect(res.body.effective.screensaverIntervalSeconds).toBe(30);
    expect(res.body.updatedAt).toMatch(/^\d{4}-/);
    expect(ha.callService).toHaveBeenCalledWith('rest_command', 'kitchen_brightness', { value: 128 });
    expect(published).toContainEqual({
      type: 'settings',
      screen: 'kitchen',
      effective: { screensaverIntervalSeconds: 30, screensaverIdleMinutes: 7 },
      updatedAt: res.body.updatedAt,
    });
    const other = await request(app).get('/api/settings?screen=hallway').expect(200);
    expect(other.body.settings.screensaverIntervalSeconds).toBeNull();
    // null resets to the add-on option
    const reset = await request(app).put('/api/settings?screen=kitchen').send({ screensaverIntervalSeconds: null }).expect(200);
    expect(reset.body.effective.screensaverIntervalSeconds).toBe(20);
  });

  it('saves brightness without calling HA when no service is configured', async () => {
    const { app, ha } = setup();
    await request(app).put('/api/settings?screen=hallway').send({ brightness: 30 }).expect(200);
    expect(ha.callService).not.toHaveBeenCalled();
  });

  it('rejects invalid values (400) and unknown screens (404)', async () => {
    const { app } = setup();
    await request(app).put('/api/settings?screen=kitchen').send({ brightness: 101 }).expect(400);
    await request(app).put('/api/settings?screen=kitchen').send({ dimStart: '25:00' }).expect(400);
    await request(app).put('/api/settings?screen=kitchen').send({ brightness_service: 'script.evil' }).expect(400);
    await request(app).put('/api/settings?screen=garage').send({ brightness: 1 }).expect(404);
  });

  it('reports a failed apply but keeps the setting', async () => {
    const { app, ha } = setup();
    ha.callService.mockRejectedValueOnce(new Error('down'));
    const res = await request(app).put('/api/settings?screen=kitchen').send({ brightness: 10 }).expect(200);
    expect(res.body.applyError).toBeTruthy();
    expect(res.body.settings.brightness).toBe(10);
  });
});

describe('POST /api/settings/test', () => {
  it('applies a brightness through the configured service only', async () => {
    const { app, ha } = setup();
    await request(app).post('/api/settings/test?screen=kitchen').send({ action: 'brightness', brightness: 100 }).expect(200);
    expect(ha.callService).toHaveBeenCalledTimes(1);
    expect(ha.callService).toHaveBeenCalledWith('rest_command', 'kitchen_brightness', { value: 255 });
  });

  it('screen cycle with no saved brightness: off, wait, on, then the default brightness', async () => {
    const { app, ha, sleep } = setup();
    const res = await request(app).post('/api/settings/test?screen=kitchen').send({ action: 'screen_cycle' }).expect(202);
    expect(res.body).toMatchObject({ ok: true, action: 'screen_cycle', offSeconds: 10 });
    await vi.waitFor(() => expect(ha.callService).toHaveBeenCalledTimes(3));
    expect(sleep).toHaveBeenCalledWith(10_000);
    await new Promise((r) => setTimeout(r, 20));
    expect(ha.callService.mock.calls.map((c) => (c as unknown[])[1])).toEqual(['kitchen_screen_off', 'kitchen_screen_on', 'kitchen_brightness']);
  });

  it('screen cycle restores a saved (or explicitly sent) brightness after screen on', async () => {
    const { app, ha } = setup();
    await request(app).put('/api/settings?screen=kitchen').send({ brightness: 40 }).expect(200);
    ha.callService.mockClear();
    await request(app).post('/api/settings/test?screen=kitchen').send({ action: 'screen_cycle' }).expect(202);
    await vi.waitFor(() => expect(ha.callService).toHaveBeenCalledTimes(3));
    expect(ha.callService.mock.calls.map((c) => (c as unknown[])[1])).toEqual(['kitchen_screen_off', 'kitchen_screen_on', 'kitchen_brightness']);
  });

  it('409 when the service is not configured, 400 on a bad body, 429 when too fast', async () => {
    const { app } = setup();
    await request(app).post('/api/settings/test?screen=hallway').send({ action: 'brightness' }).expect(409);
    await request(app).post('/api/settings/test?screen=hallway').send({ action: 'screen_cycle' }).expect(409);
    await request(app).post('/api/settings/test?screen=kitchen').send({ action: 'reboot' }).expect(400);
    await request(app).post('/api/settings/test?screen=kitchen').send({ action: 'brightness', brightness: 300 }).expect(400);
    await request(app).post('/api/settings/test?screen=kitchen').send({ action: 'brightness' }).expect(200);
    await request(app).post('/api/settings/test?screen=kitchen').send({ action: 'brightness' }).expect(429);
    await request(app).post('/api/settings/test?screen=nope').send({ action: 'brightness' }).expect(404);
  });
});

describe('package routes', () => {
  it('GET /api/package reports an active detection; dismiss persists and broadcasts', async () => {
    const { app, published, store } = setup();
    const res = await request(app).get('/api/package').expect(200);
    expect(res.body).toMatchObject({ configured: true, active: true, eventType: 'package_detected' });
    const d = await request(app).put('/api/package/dismiss').expect(200);
    expect(d.body.active).toBe(false);
    expect(store.packageMarkers().dismissedAt).not.toBeNull();
    expect(published).toContainEqual(expect.objectContaining({ type: 'package', active: false }));
    expect((await request(app).get('/api/package').expect(200)).body.active).toBe(false);
  });

  it('dismiss is 404 without a package entity', async () => {
    const app = createApp({ config: runtimeFor(normalizeConfig({})), ha: mockHaWith([]), log: () => undefined });
    await request(app).put('/api/package/dismiss').expect(404);
    expect((await request(app).get('/api/package').expect(200)).body).toMatchObject({ configured: false, active: false });
  });

  it('publicConfig exposes screens and packageConfigured, no service strings', async () => {
    const { app } = setup();
    const res = await request(app).get('/api/config').expect(200);
    expect(res.body.screens).toEqual([
      { id: 'kitchen', label: 'Kitchen' },
      { id: 'hallway', label: 'Hallway' },
      { id: 'default', label: 'Default' },
    ]);
    expect(res.body.packageConfigured).toBe(true);
    expect(JSON.stringify(res.body)).not.toMatch(/rest_command/);
  });
});

describe('/ws settings + package messages', () => {
  let server: http.Server | null = null;
  let live: { close(): void } | null = null;
  afterEach(async () => {
    live?.close();
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = null;
    live = null;
  });

  it('sends current settings on connect and forwards broadcasts', async () => {
    const ha = mockHaWith([]);
    const store = new SettingsStore({ path: null });
    store.update('kitchen', { screensaverIdleMinutes: 0 });
    const broadcaster = new Broadcaster();
    server = http.createServer();
    live = attachLiveSocket(server, runtimeFor(dashboard), ha, {
      broadcaster,
      welcome: () => dashboard.screens.map((s) => settingsMessage(dashboard, store, s.id)),
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`);
    const msgs: any[] = [];
    ws.on('message', (d) => msgs.push(JSON.parse(String(d))));
    await vi.waitFor(() => expect(msgs.filter((m) => m.type === 'settings')).toHaveLength(3));
    expect(msgs.find((m) => m.screen === 'kitchen').effective.screensaverIdleMinutes).toBe(0);
    broadcaster.publish({ type: 'package', configured: true, active: true, detectedAt: null, eventType: null });
    await vi.waitFor(() => expect(msgs.some((m) => m.type === 'package')).toBe(true));
    ws.close();
  });
});
