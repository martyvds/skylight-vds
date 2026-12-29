import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import { DEMO_DASHBOARD_RAW, normalizeConfig, type RuntimeConfig } from '../src/config.js';
import { DemoHaClient } from '../src/ha/demo.js';
import { HaError, type HaClient, type HaState, type StateChangeListener } from '../src/ha/types.js';
import { attachLiveSocket } from '../src/ws.js';

const dashboard = normalizeConfig({
  title: 'Test',
  weather: { entity: 'weather.home', forecast: 'daily' },
  calendars: {
    days: 7,
    items: [
      { entity: 'calendar.family', label: 'Family', color: '#7c9cff' },
      { entity: 'calendar.kid_1', label: 'Kid 1', color: '#7cffb2' },
    ],
  },
  todos: [{ entity: 'todo.kid_1_daily', label: 'Kid 1' }],
  controls: {
    scenes: [{ entity: 'scene.movie_night', label: 'Movie Night' }],
    lights: [{ entity: 'light.living_room', label: 'Living Room' }],
    climate: [{ entity: 'climate.main_floor', label: 'Main Floor' }],
  },
  cameras: [
    { entity: 'camera.front_door', label: 'Front Door' },
    { id: 'yard', entity_id: 'camera.backyard_cam', label: 'Backyard' },
  ],
  homeInfo: [
    { entity: 'lock.front_door', label: 'Front Door' },
    { entity: 'binary_sensor.garage_door', label: 'Garage' },
  ],
  // new flat categories (canonical entity_id)
  fans: [{ entity_id: 'fan.bedroom', label: 'Bedroom Fan' }],
  media_players: [{ entity_id: 'media_player.living_room', label: 'Speaker' }],
  covers: [{ entity_id: 'cover.garage_door', label: 'Garage Door' }],
  locks: [{ entity_id: 'lock.back_door', label: 'Back Door' }],
  obstruction_sensors: [{ entity_id: 'binary_sensor.garage_obstruction', label: 'Obstruction' }],
  telemetry_sensors: [{ entity_id: 'sensor.outdoor_temperature', label: 'Outside' }],
  safety_sensors: [{ entity_id: 'binary_sensor.smoke_detector', label: 'Smoke' }],
  persons: [
    { entity_id: 'person.parent_1', label: 'Parent 1' },
    { entity_id: 'person.kid_1', label: 'Kid 1' },
  ],
  helpers: {
    night_dim: 'input_boolean.skylight_night_dim',
    kiosk_screensaver: 'input_boolean.skylight_kiosk_screensaver',
    dinner_tonight: 'input_text.skylight_dinner_tonight',
    family_note: 'input_text.skylight_family_note',
    active_view: 'input_select.skylight_active_view',
  },
});

function runtime(demo = false): RuntimeConfig {
  return {
    dashboard,
    demo,
    ha: demo
      ? { mode: 'demo', restBase: '', wsUrl: '', token: '' }
      : { mode: 'standalone', restBase: 'http://homeassistant.local:8123/api', wsUrl: 'ws://x', token: 'secret-token' },
    port: 0,
    host: '127.0.0.1',
    webDist: null,
    source: 'test',
    house3d: { path: '', allowedRoots: ['/share', '/homeassistant', '/config'], demoModel: false },
  };
}

const st = (entity_id: string, state: string, attributes: Record<string, unknown> = {}): HaState => ({
  entity_id,
  state,
  attributes,
});

function mockHa(): HaClient & { emit: StateChangeListener } {
  const listeners = new Set<StateChangeListener>();
  const states = [
    st('weather.home', 'sunny', { temperature: 70, temperature_unit: '°F', humidity: 40 }),
    st('light.living_room', 'on', { brightness: 255 }),
    st('scene.movie_night', '2024-01-01T00:00:00Z'),
    st('climate.main_floor', 'heat', { current_temperature: 68, temperature: 70 }),
    st('lock.front_door', 'unlocked'),
    st('binary_sensor.garage_door', 'off', { device_class: 'garage_door' }),
    st('sensor.unrelated', '1'),
    st('input_boolean.unrelated', 'on'),
    st('fan.bedroom', 'on', { percentage: 50 }),
    st('media_player.living_room', 'playing', { media_title: 'Song', volume_level: 0.4, entity_picture: '/api/media_player_proxy/x?token=secret' }),
    st('cover.garage_door', 'open', { device_class: 'garage' }),
    st('lock.back_door', 'locked'),
    st('binary_sensor.garage_obstruction', 'on'),
    st('sensor.outdoor_temperature', '41.26', { unit_of_measurement: '°F' }),
    st('binary_sensor.smoke_detector', 'off', { device_class: 'smoke' }),
    st('person.parent_1', 'home', { friendly_name: 'Parent One', entity_picture: '/api/image/serve/abc123/512x512' }),
    st('person.kid_1', 'not_home', { friendly_name: 'Kid One' }),
    st('input_boolean.skylight_night_dim', 'on'),
    st('input_boolean.skylight_kiosk_screensaver', 'off'),
    st('input_text.skylight_dinner_tonight', 'Pasta night'),
    st('input_text.skylight_family_note', ''),
    st('input_select.skylight_active_view', 'Chores', { options: ['Home', 'Calendar', 'Chores', 'Cameras', 'Controls'] }),
  ];
  return {
    kind: 'ha',
    isConnected: () => true,
    getStates: vi.fn(async () => states),
    getState: vi.fn(async (id: string) => states.find((s) => s.entity_id === id) ?? null),
    getCoreConfig: vi.fn(async () => ({ time_zone: 'America/Chicago' })),
    getForecast: vi.fn(async () => [{ datetime: '2025-01-02T12:00:00Z', condition: 'rainy', temperature: 60, templow: 50 }]),
    getCalendarEvents: vi.fn(async (id: string) =>
      id === 'calendar.family'
        ? [{ summary: 'Dinner', start: { dateTime: '2030-01-02T18:00:00Z' }, end: { dateTime: '2030-01-02T19:00:00Z' }, uid: 'a' }]
        : [{ summary: 'School trip', start: { date: '2030-01-01' }, end: { date: '2030-01-02' }, uid: 'b' }],
    ),
    getTodoItems: vi.fn(async () => [
      { uid: 'u1', summary: 'Make bed', status: 'needs_action' as const },
      { uid: 'u2', summary: 'Brush teeth', status: 'completed' as const },
    ]),
    updateTodoItem: vi.fn(async () => undefined),
    callService: vi.fn(async () => ({})),
    getCameraSnapshot: vi.fn(async () => ({ contentType: 'image/jpeg', body: Buffer.from([0xff, 0xd8, 0xff]) })),
    getEntityPicture: vi.fn(async () => ({ contentType: 'image/png', body: Buffer.from([0x89, 0x50, 0x4e, 0x47]) })),
    onStateChange: (l: StateChangeListener) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    emit: (id, s) => listeners.forEach((l) => l(id, s)),
    close: async () => undefined,
  };
}

describe('BFF routes (mocked HA)', () => {
  let ha: ReturnType<typeof mockHa>;
  let app: ReturnType<typeof createApp>;
  let log: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    ha = mockHa();
    log = vi.fn();
    app = createApp({ config: runtime(false), ha, log });
  });

  it('GET /api/health', async () => {
    const res = await request(app).get('/api/health').expect(200);
    expect(res.body).toMatchObject({ ok: true, demo: false, haConnected: true, mode: 'standalone' });
  });

  it('GET /api/config has no secrets', async () => {
    const res = await request(app).get('/api/config').expect(200);
    expect(res.body.title).toBe('Test');
    expect(res.body.widgets).toEqual({ weather: true, calendar: true, todos: true, controls: true, homeInfo: true, cameras: true });
    expect(res.body.helpers).toMatchObject({ night_dim: 'input_boolean.skylight_night_dim', active_view: 'input_select.skylight_active_view' });
    expect(res.body.activeViewOptions).toEqual(['Home', 'Calendar', 'Chores', 'Cameras', 'Controls']);
    expect(res.body.calendarIdleResetMinutes).toBe(5);
    expect(res.body.cameras).toEqual([
      { id: 'front_door', entity_id: 'camera.front_door', label: 'Front Door', refreshSeconds: 10 },
      { id: 'yard', entity_id: 'camera.backyard_cam', label: 'Backyard', refreshSeconds: 10 },
    ]);
    for (const k of ['scenes', 'lights', 'fans', 'media_players', 'climate', 'covers', 'locks', 'obstruction_sensors', 'telemetry_sensors', 'safety_sensors', 'persons', 'todos', 'calendars']) {
      expect(res.body[k].length, k).toBeGreaterThan(0);
    }
    const raw = JSON.stringify(res.body);
    expect(raw).not.toContain('secret-token');
    expect(raw).not.toContain('homeassistant.local');
  });

  it('GET /api/weather', async () => {
    const res = await request(app).get('/api/weather').expect(200);
    expect(res.body).toMatchObject({ demo: false, condition: 'sunny', temperature: 70, humidity: 40 });
    expect(res.body.forecast[0]).toMatchObject({ condition: 'rainy', temperature: 60, templow: 50 });
    expect(ha.getForecast).toHaveBeenCalledWith('weather.home', 'daily');
  });

  it('GET /api/weather adds a per-date daily array in the HA time zone', async () => {
    (ha.getForecast as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
      { datetime: '2025-01-03T00:30:00Z', is_daytime: false, temperature: 30, precipitation_probability: 10, condition: 'clear-night' },
      { datetime: '2025-01-03T12:00:00Z', is_daytime: true, temperature: 45, precipitation_probability: 40, condition: 'rainy' },
      { datetime: '2025-01-04T00:00:00Z', is_daytime: false, temperature: 33, precipitation_probability: 70, condition: 'rainy' },
    ]);
    const res = await request(app).get('/api/weather').expect(200);
    expect(res.body.timeZone).toBe('America/Chicago');
    expect(res.body.forecastType).toBe('daily');
    expect(res.body.forecast).toHaveLength(3); // raw periods kept for compatibility
    expect(res.body.daily).toEqual([
      { date: '2025-01-02', condition: 'clear-night', high: null, low: 30, precipitation_probability: 10, source: 'twice_daily' },
      { date: '2025-01-03', condition: 'rainy', high: 45, low: 33, precipitation_probability: 70, source: 'twice_daily' },
    ]);
  });

  it('GET /api/weather falls back to another forecast type when the requested one fails', async () => {
    (ha.getForecast as ReturnType<typeof vi.fn>).mockImplementation(async (_id: string, type: string) => {
      if (type === 'daily') throw new HaError("Weather entity does not support 'daily' forecast");
      return [{ datetime: '2025-01-02T12:00:00Z', is_daytime: true, temperature: 41, condition: 'sunny' }];
    });
    const res = await request(app).get('/api/weather').expect(200);
    expect(res.body.forecastType).toBe('twice_daily');
    expect(res.body.daily[0]).toMatchObject({ date: '2025-01-02', high: 41 });
    expect((ha.getForecast as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[1])).toEqual(['daily', 'twice_daily']);
    // the working type is cached
    await request(app).get('/api/weather').expect(200);
    expect((ha.getForecast as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[1])).toEqual(['daily', 'twice_daily', 'twice_daily']);
  });

  it('GET /api/weather still answers when the time zone lookup fails', async () => {
    (ha.getCoreConfig as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new HaError('down'));
    const res = await request(app).get('/api/weather').expect(200);
    expect(res.body.timeZone).toBeNull();
    expect(res.body.daily).toHaveLength(1);
  });

  it('GET /api/calendar merges, colors and sorts events', async () => {
    const res = await request(app).get('/api/calendar').expect(200);
    expect(res.body.events.map((e: { summary: string }) => e.summary)).toEqual(['School trip', 'Dinner']);
    expect(res.body.events[0]).toMatchObject({ allDay: true, color: '#7cffb2', label: 'Kid 1' });
    expect(res.body.errors).toEqual([]);
  });

  it('GET /api/calendar returns the calendar list it used', async () => {
    const res = await request(app).get('/api/calendar').expect(200);
    expect(res.body.calendars.map((c: { entity_id: string }) => c.entity_id)).toEqual(['calendar.family', 'calendar.kid_1']);
    expect(ha.getStates).not.toHaveBeenCalled(); // auto off: no discovery
  });

  it('GET /api/calendar reports partial failures', async () => {
    (ha.getCalendarEvents as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      throw new HaError('boom');
    });
    const res = await request(app).get('/api/calendar').expect(200);
    expect(res.body.errors).toHaveLength(1);
  });

  it('GET /api/calendar passes event location and description through', async () => {
    (ha.getCalendarEvents as ReturnType<typeof vi.fn>).mockImplementation(async () => [
      {
        summary: 'Practice',
        start: { dateTime: '2030-01-02T16:00:00Z' },
        end: { dateTime: '2030-01-02T17:00:00Z' },
        uid: 'p',
        location: ' Field 2 ',
        description: 'Bring cleats',
      },
      { summary: 'Bare', start: { dateTime: '2030-01-02T18:00:00Z' }, end: { dateTime: '2030-01-02T19:00:00Z' }, description: '  ' },
    ]);
    const res = await request(app).get('/api/calendar').expect(200);
    expect(res.body.events[0]).toMatchObject({ summary: 'Practice', location: 'Field 2', description: 'Bring cleats' });
    expect(res.body.events[2]).toMatchObject({ summary: 'Bare', location: null, description: null });
  });

  it('GET /api/calendar without params keeps the default look-ahead window', async () => {
    const res = await request(app).get('/api/calendar').expect(200);
    const [, start, end] = (ha.getCalendarEvents as ReturnType<typeof vi.fn>).mock.calls[0] as [string, Date, Date];
    expect(start.getHours()).toBe(0);
    const days = Math.round((end.getTime() - start.getTime()) / 86_400_000);
    expect(days).toBe(7);
    expect(res.body.start).toBe(start.toISOString());
    expect(res.body.end).toBe(end.toISOString());
  });

  it('GET /api/calendar?start=&end= fetches that range from HA', async () => {
    const start = '2026-11-29T05:00:00.000Z';
    const end = '2027-01-10T05:00:00.000Z'; // 6-week month grid
    const res = await request(app).get('/api/calendar').query({ start, end }).expect(200);
    expect(ha.getCalendarEvents).toHaveBeenCalledTimes(2);
    for (const call of (ha.getCalendarEvents as ReturnType<typeof vi.fn>).mock.calls) {
      expect((call[1] as Date).toISOString()).toBe(start);
      expect((call[2] as Date).toISOString()).toBe(end);
    }
    expect(res.body).toMatchObject({ start, end });
    expect(res.body.calendars).toHaveLength(2);
  });

  it('GET /api/calendar rejects invalid or too-long ranges with 400 before calling HA', async () => {
    const bad: Array<Record<string, string>> = [
      { start: '2026-12-27' },
      { end: '2026-12-27' },
      { start: 'yesterday', end: '2026-12-27' },
      { start: '2026-12-28', end: '2026-12-27' },
      { start: '2026-01-01', end: '2026-03-01' },
      { start: '2026-02-30', end: '2026-03-05' },
    ];
    for (const q of bad) {
      const res = await request(app).get('/api/calendar').query(q).expect(400);
      expect(res.body.error, JSON.stringify(q)).toEqual(expect.any(String));
    }
    await request(app).get('/api/calendar?start=2026-12-01&start=2026-12-02&end=2026-12-10').expect(400);
    expect(ha.getCalendarEvents).not.toHaveBeenCalled();
  });

  it('GET /api/todos', async () => {
    const res = await request(app).get('/api/todos').expect(200);
    expect(res.body.lists[0]).toMatchObject({ entity_id: 'todo.kid_1_daily', label: 'Kid 1', person: null });
    expect(res.body.lists[0].items).toHaveLength(2);
  });

  it('POST /api/todos/:entityId/toggle with completed', async () => {
    const res = await request(app)
      .post('/api/todos/todo.kid_1_daily/toggle')
      .send({ uid: 'u1', completed: true })
      .expect(200);
    expect(res.body.status).toBe('completed');
    expect(ha.updateTodoItem).toHaveBeenCalledWith('todo.kid_1_daily', 'u1', 'completed');
  });

  it('POST toggle with status', async () => {
    await request(app).post('/api/todos/todo.kid_1_daily/toggle').send({ uid: 'u2', status: 'needs_action' }).expect(200);
    expect(ha.updateTodoItem).toHaveBeenCalledWith('todo.kid_1_daily', 'u2', 'needs_action');
  });

  it('POST toggle rejects unconfigured lists and bad bodies', async () => {
    await request(app).post('/api/todos/todo.secret/toggle').send({ uid: 'x', completed: true }).expect(403);
    await request(app).post('/api/todos/todo.kid_1_daily/toggle').send({ completed: true }).expect(400);
    await request(app).post('/api/todos/todo.kid_1_daily/toggle').send({ uid: 'x' }).expect(400);
  });

  it('POST toggle surfaces HA failure so the UI can roll back', async () => {
    (ha.updateTodoItem as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new HaError('HA down', 503));
    await request(app).post('/api/todos/todo.kid_1_daily/toggle').send({ uid: 'u1', completed: true }).expect(503);
  });

  it('GET /api/cameras/:id by key and entity id; rejects others', async () => {
    const res = await request(app).get('/api/cameras/front_door').expect(200);
    expect(res.headers['content-type']).toContain('image/jpeg');
    await request(app).get('/api/cameras/camera.front_door').expect(200);
    await request(app).get('/api/cameras/camera.backyard').expect(404);
    expect(ha.getCameraSnapshot).toHaveBeenCalledTimes(2);
  });

  it('GET /api/cameras/:id by configured id, falling back to the entity object id', async () => {
    await request(app).get('/api/cameras/yard').expect(200);
    expect(ha.getCameraSnapshot).toHaveBeenLastCalledWith('camera.backyard_cam');
    await request(app).get('/api/cameras/backyard_cam').expect(200);
    expect(ha.getCameraSnapshot).toHaveBeenLastCalledWith('camera.backyard_cam');
    await request(app).get('/api/cameras/camera.backyard_cam').expect(200);
    await request(app).get('/api/cameras/backyard').expect(404);
    await request(app).get('/api/cameras/lock.front_door').expect(404);
  });

  it('GET /api/home-info formats statuses', async () => {
    const res = await request(app).get('/api/home-info').expect(200);
    expect(res.body.items).toEqual([
      expect.objectContaining({ entity_id: 'lock.front_door', display: 'Unlocked', attention: true }),
      expect.objectContaining({ entity_id: 'binary_sensor.garage_door', display: 'Closed', attention: false }),
    ]);
    expect(res.body.cameras).toEqual([
      { id: 'front_door', label: 'Front Door', refreshSeconds: 10 },
      { id: 'yard', label: 'Backyard', refreshSeconds: 10 },
    ]);
  });

  it('GET /api/home-info includes garage, locks, telemetry, safety, persons and helpers', async () => {
    const res = await request(app).get('/api/home-info').expect(200);
    expect(res.body.garage.covers).toEqual([
      expect.objectContaining({ entity_id: 'cover.garage_door', display: 'Open', attention: true }),
    ]);
    expect(res.body.garage.obstruction_sensors).toEqual([
      expect.objectContaining({ entity_id: 'binary_sensor.garage_obstruction', display: 'Obstructed', attention: true }),
    ]);
    expect(res.body.locks).toEqual([expect.objectContaining({ entity_id: 'lock.back_door', display: 'Locked', attention: false })]);
    expect(res.body.telemetry_sensors).toEqual([
      expect.objectContaining({ entity_id: 'sensor.outdoor_temperature', display: '41.3°F' }),
    ]);
    expect(res.body.safety_sensors).toEqual([
      expect.objectContaining({ entity_id: 'binary_sensor.smoke_detector', display: 'OK', attention: false }),
    ]);
    expect(res.body.persons).toEqual([
      expect.objectContaining({ entity_id: 'person.parent_1', label: 'Parent 1', state: 'home', home: true, display: 'Home' }),
      expect.objectContaining({ entity_id: 'person.kid_1', label: 'Kid 1', state: 'not_home', home: false, display: 'Away' }),
    ]);
    expect(res.body.helpers).toEqual({
      dinner_tonight: 'Pasta night',
      family_note: null, // empty input_text hides
      night_dim: true,
      kiosk_screensaver: false,
      active_view: 'Chores',
    });
  });

  it('GET /api/helpers hides unknown/unavailable values and invalid views', async () => {
    (ha.getStates as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
      st('input_text.skylight_dinner_tonight', 'unknown'),
      st('input_text.skylight_family_note', '  Soccer at 5  '),
      st('input_boolean.skylight_night_dim', 'unavailable'),
      st('input_select.skylight_active_view', 'Basement'),
    ]);
    const res = await request(app).get('/api/helpers').expect(200);
    expect(res.body.helpers).toEqual({
      dinner_tonight: null,
      family_note: 'Soccer at 5',
      night_dim: null,
      kiosk_screensaver: null,
      active_view: null,
    });
    expect(res.body.entities.dinner_tonight).toBe('input_text.skylight_dinner_tonight');
  });

  it('GET /api/controls', async () => {
    const res = await request(app).get('/api/controls').expect(200);
    expect(res.body.lights[0]).toMatchObject({ on: true, brightnessPct: 100 });
    expect(res.body.climate[0]).toMatchObject({ mode: 'heat', current: 68, target: 70 });
    expect(res.body.scenes[0]).toMatchObject({ entity_id: 'scene.movie_night', available: true });
    expect(res.body.fans[0]).toMatchObject({ entity_id: 'fan.bedroom', on: true, percentage: 50 });
    expect(res.body.media_players[0]).toMatchObject({ playing: true, title: 'Song', volume: 0.4 });
    expect(JSON.stringify(res.body)).not.toContain('token=secret'); // entity_picture is never forwarded
    expect(res.body.covers[0]).toMatchObject({ entity_id: 'cover.garage_door', state: 'open' });
    expect(res.body.locks[0]).toMatchObject({ entity_id: 'lock.back_door', state: 'locked' });
  });

  describe('POST /api/ha/service allowlist', () => {
    it('allows configured entity in safe domain', async () => {
      await request(app).post('/api/ha/service').send({ domain: 'light', service: 'toggle', entityId: 'light.living_room' }).expect(200);
      expect(ha.callService).toHaveBeenCalledWith('light', 'toggle', { entity_id: 'light.living_room' });
    });

    it('rejects unsafe domains', async () => {
      await request(app).post('/api/ha/service').send({ domain: 'homeassistant', service: 'restart', entityId: 'light.living_room' }).expect(403);
      await request(app).post('/api/ha/service').send({ domain: 'shell_command', service: 'run', entityId: 'light.living_room' }).expect(403);
    });

    it('rejects unconfigured entities and domain mismatches', async () => {
      await request(app).post('/api/ha/service').send({ domain: 'light', service: 'turn_on', entityId: 'light.bedroom' }).expect(403);
      await request(app).post('/api/ha/service').send({ domain: 'switch', service: 'turn_on', entityId: 'light.living_room' }).expect(403);
      await request(app)
        .post('/api/ha/service')
        .send({ domain: 'light', service: 'turn_on', entityId: ['light.living_room', 'light.bedroom'] })
        .expect(403);
    });

    it('requires an entity and strips area/device targeting', async () => {
      await request(app).post('/api/ha/service').send({ domain: 'light', service: 'turn_on' }).expect(400);
      await request(app)
        .post('/api/ha/service')
        .send({ domain: 'climate', service: 'set_temperature', data: { entity_id: 'climate.main_floor', temperature: 71, area_id: 'all' } })
        .expect(200);
      expect(ha.callService).toHaveBeenLastCalledWith('climate', 'set_temperature', {
        entity_id: 'climate.main_floor',
        temperature: 71,
      });
    });

    const svc = (body: Record<string, unknown>) => request(app).post('/api/ha/service').send(body);

    it.each([
      ['scene', 'turn_on', 'scene.movie_night', {}],
      ['light', 'turn_on', 'light.living_room', { brightness_pct: 50 }],
      ['light', 'turn_off', 'light.living_room', {}],
      ['fan', 'turn_on', 'fan.bedroom', { percentage: 66 }],
      ['fan', 'toggle', 'fan.bedroom', {}],
      ['cover', 'open_cover', 'cover.garage_door', {}],
      ['cover', 'close_cover', 'cover.garage_door', {}],
      ['cover', 'stop_cover', 'cover.garage_door', {}],
      ['lock', 'lock', 'lock.back_door', {}],
      ['climate', 'set_hvac_mode', 'climate.main_floor', { hvac_mode: 'cool' }],
      ['media_player', 'media_play', 'media_player.living_room', {}],
      ['media_player', 'media_pause', 'media_player.living_room', {}],
      ['media_player', 'media_play_pause', 'media_player.living_room', {}],
      ['media_player', 'volume_set', 'media_player.living_room', { volume_level: 0.3 }],
      ['media_player', 'volume_up', 'media_player.living_room', {}],
      ['input_boolean', 'toggle', 'input_boolean.skylight_night_dim', {}],
      ['input_boolean', 'turn_off', 'input_boolean.skylight_kiosk_screensaver', {}],
      ['input_select', 'select_option', 'input_select.skylight_active_view', { option: 'Cameras' }],
      ['todo', 'update_item', 'todo.kid_1_daily', { item: 'u1', status: 'completed' }],
    ] as Array<[string, string, string, Record<string, unknown>]>)('allows %s.%s', async (domain, service, entityId, data) => {
      await svc({ domain, service, entityId, data }).expect(200);
      expect(ha.callService).toHaveBeenLastCalledWith(domain, service, { ...data, entity_id: entityId });
    });

    it.each([
      ['light', 'flash', 'light.living_room', {}, 'unknown service'],
      ['lock', 'open', 'lock.front_door', {}, 'lock.open is not allowlisted'],
      ['cover', 'set_cover_position', 'cover.garage_door', { position: 50 }, 'not allowlisted'],
      ['climate', 'turn_off', 'climate.main_floor', {}, 'not allowlisted'],
      ['media_player', 'play_media', 'media_player.living_room', { media_content_id: 'x' }, 'not allowlisted'],
      ['media_player', 'turn_off', 'media_player.living_room', {}, 'not allowlisted'],
      ['input_text', 'set_value', 'input_text.skylight_family_note', { value: 'x' }, 'input_text not allowed'],
      ['input_select', 'select_option', 'input_select.skylight_active_view', { option: 'Basement' }, 'unknown option'],
      ['input_select', 'select_option', 'input_select.skylight_active_view', {}, 'missing option'],
      ['input_select', 'select_next', 'input_select.skylight_active_view', {}, 'not allowlisted'],
      ['input_select', 'select_option', 'input_select.other', { option: 'Home' }, 'unconfigured helper'],
      ['input_boolean', 'toggle', 'input_boolean.unrelated', {}, 'unconfigured helper'],
      ['todo', 'update_item', 'todo.secret', { item: 'u1', status: 'completed' }, 'unconfigured list'],
      ['todo', 'remove_item', 'todo.kid_1_daily', { item: 'u1' }, 'not allowlisted'],
      ['todo', 'update_item', 'todo.kid_1_daily', { item: 'u1', status: 'deleted' }, 'bad status'],
      ['scene', 'turn_on', 'scene.unconfigured', {}, 'unconfigured scene'],
      ['fan', 'turn_on', 'light.living_room', {}, 'domain mismatch'],
      ['script', 'turn_on', 'script.x', {}, 'unsafe domain'],
      ['homeassistant', 'stop', 'light.living_room', {}, 'unsafe domain'],
      ['constructor', 'turn_on', 'light.living_room', {}, 'prototype key'],
      ['light', 'constructor', 'light.living_room', {}, 'prototype key'],
    ] as Array<[string, string, string, Record<string, unknown>, string]>)('rejects %s.%s (%s, %o) with 403 — %s', async (domain, service, entityId, data, _why) => {
      await svc({ domain, service, entityId, data }).expect(403);
      expect(ha.callService).not.toHaveBeenCalled();
    });

    it('drops data keys the service does not need', async () => {
      await svc({
        domain: 'light',
        service: 'turn_on',
        entityId: 'light.living_room',
        data: { brightness_pct: 40, device_id: 'abc', flash: 'long', entity_id: 'light.bedroom' },
      }).expect(200);
      expect(ha.callService).toHaveBeenLastCalledWith('light', 'turn_on', { brightness_pct: 40, entity_id: 'light.living_room' });
    });

    it('rejects invalid JSON', async () => {
      await request(app).post('/api/ha/service').set('Content-Type', 'application/json').send('{nope').expect(400);
    });
  });

  it('unknown /api routes 404 as JSON', async () => {
    const res = await request(app).get('/api/nope').expect(404);
    expect(res.body.error).toBe('not found');
  });
});

describe('calendars_auto', () => {
  const autoDash = normalizeConfig({
    calendars: [{ entity_id: 'calendar.family', label: 'Family', color: '#7c9cff' }],
    calendars_auto: true,
    calendars_exclude: ['calendar.holidays'],
  });
  const rc = (): RuntimeConfig => ({ ...runtime(false), dashboard: autoDash });

  function haWith(states: HaState[]) {
    const ha = mockHa();
    (ha.getStates as ReturnType<typeof vi.fn>).mockImplementation(async () => states);
    (ha.getCalendarEvents as ReturnType<typeof vi.fn>).mockImplementation(async (id: string) => [
      { summary: `Event ${id}`, start: { dateTime: '2030-01-02T18:00:00Z' }, end: { dateTime: '2030-01-02T19:00:00Z' }, uid: id },
    ]);
    return ha;
  }

  it('discovers calendars per request, so new HA calendars appear without a restart', async () => {
    const states = [
      st('calendar.family', 'off', { friendly_name: 'Family' }),
      st('calendar.school', 'off', { friendly_name: 'School' }),
      st('calendar.holidays', 'off', { friendly_name: 'Holidays' }),
    ];
    let t = 1_000_000;
    const ha = haWith(states);
    const app = createApp({ config: rc(), ha, now: () => t });

    const first = await request(app).get('/api/calendar').expect(200);
    expect(first.body.calendars.map((c: { label: string }) => c.label)).toEqual(['Family', 'School']);
    expect(new Set(first.body.events.map((e: { calendar: string }) => e.calendar))).toEqual(new Set(['calendar.family', 'calendar.school']));
    expect(first.body.events.find((e: { calendar: string }) => e.calendar === 'calendar.school').color).toMatch(/^#/);

    states.push(st('calendar.sports', 'off', { friendly_name: 'Sports' }));
    t += 60_000; // past the short discovery cache
    const second = await request(app).get('/api/calendar').expect(200);
    expect(second.body.calendars.map((c: { label: string }) => c.label)).toEqual(['Family', 'School', 'Sports']);
    expect(ha.getCalendarEvents).toHaveBeenCalledWith('calendar.sports', expect.any(Date), expect.any(Date));

    const cfg = await request(app).get('/api/config').expect(200);
    expect(cfg.body.calendars.map((c: { entity_id: string }) => c.entity_id)).toEqual(['calendar.family', 'calendar.school', 'calendar.sports']);
    expect(cfg.body.widgets.calendar).toBe(true);
    expect(cfg.body.calendarsAuto).toBe(true);
  });

  it('falls back to the explicit list when HA states fail', async () => {
    const ha = haWith([]);
    (ha.getStates as ReturnType<typeof vi.fn>).mockRejectedValue(new HaError('down'));
    const app = createApp({ config: rc(), ha });
    const res = await request(app).get('/api/calendar').expect(200);
    expect(res.body.calendars.map((c: { entity_id: string }) => c.entity_id)).toEqual(['calendar.family']);
  });

  it('does not make discovered calendars controllable', async () => {
    const ha = haWith([st('calendar.school', 'off')]);
    const app = createApp({ config: rc(), ha });
    await request(app).post('/api/ha/service').send({ domain: 'calendar', service: 'create_event', entityId: 'calendar.school' }).expect(403);
  });
});

describe('demo mode', () => {
  const app = createApp({ config: runtime(true), ha: new DemoHaClient(dashboard) });

  it('flags responses as demo and serves generic data', async () => {
    for (const p of ['/api/health', '/api/config', '/api/weather', '/api/calendar', '/api/todos', '/api/home-info', '/api/controls', '/api/helpers']) {
      const res = await request(app).get(p).expect(200);
      expect(res.body.demo, p).toBe(true);
    }
    const todos = await request(app).get('/api/todos');
    expect(todos.body.lists[0].items.length).toBeGreaterThan(0);
  });

  it('toggles demo todos and lights in memory', async () => {
    const before = await request(app).get('/api/todos');
    const item = before.body.lists[0].items[0];
    const want = item.status === 'completed' ? 'needs_action' : 'completed';
    await request(app).post('/api/todos/todo.kid_1_daily/toggle').send({ uid: item.uid, status: want }).expect(200);
    const after = await request(app).get('/api/todos');
    expect(after.body.lists[0].items[0].status).toBe(want);

    await request(app).post('/api/ha/service').send({ domain: 'light', service: 'turn_off', entityId: 'light.living_room' }).expect(200);
    const controls = await request(app).get('/api/controls');
    expect(controls.body.lights[0].on).toBe(false);
  });

  it('provides demo data for every new category', async () => {
    const home = await request(app).get('/api/home-info').expect(200);
    expect(home.body.garage.covers[0].display).toBe('Closed');
    expect(home.body.garage.obstruction_sensors[0].display).toBe('Clear');
    expect(home.body.locks[0].state).toBe('locked');
    expect(home.body.telemetry_sensors[0].display).toMatch(/°F$/);
    expect(home.body.safety_sensors[0].display).toBe('OK');
    expect(home.body.persons.map((p: { label: string }) => p.label)).toEqual(['Parent 1', 'Kid 1']);
    expect(home.body.helpers.dinner_tonight).toBeTruthy();
    expect(home.body.helpers.active_view).toBe('Home');
    const controls = await request(app).get('/api/controls').expect(200);
    expect(controls.body.fans).toHaveLength(1);
    expect(controls.body.media_players[0].playing).toBe(true);
  });

  it('applies helper and control services in memory', async () => {
    await request(app)
      .post('/api/ha/service')
      .send({ domain: 'input_boolean', service: 'toggle', entityId: 'input_boolean.skylight_night_dim' })
      .expect(200);
    await request(app)
      .post('/api/ha/service')
      .send({ domain: 'input_select', service: 'select_option', entityId: 'input_select.skylight_active_view', data: { option: 'Cameras' } })
      .expect(200);
    await request(app).post('/api/ha/service').send({ domain: 'cover', service: 'open_cover', entityId: 'cover.garage_door' }).expect(200);
    const h = await request(app).get('/api/helpers').expect(200);
    expect(h.body.helpers).toMatchObject({ night_dim: true, active_view: 'Cameras' });
    const home = await request(app).get('/api/home-info').expect(200);
    expect(home.body.garage.covers[0].display).toBe('Open');
  });

  it('serves a twice_daily demo forecast (via fallback) merged into daily entries with gaps at the end of the week', async () => {
    const res = await request(app).get('/api/weather').expect(200);
    // test dashboard requests daily; the demo NWS-like entity only supports hourly + twice_daily
    expect(res.body.forecastType).toBe('twice_daily');
    expect(res.body.daily.length).toBeGreaterThanOrEqual(5);
    expect(res.body.daily.length).toBeLessThanOrEqual(6);
    for (const e of res.body.daily.slice(1)) {
      expect(e.high).not.toBeNull();
      expect(e.low).not.toBeNull();
    }
  });

  it('demo calendars_auto discovers the extra demo calendars', async () => {
    const d = normalizeConfig({ calendars: ['calendar.family'], calendars_auto: true, calendars_exclude: ['calendar.holidays'] });
    const demoApp = createApp({ config: { ...runtime(true), dashboard: d }, ha: new DemoHaClient(d) });
    const res = await request(demoApp).get('/api/calendar').expect(200);
    expect(res.body.calendars.map((c: { entity_id: string }) => c.entity_id)).toEqual(['calendar.family', 'calendar.school']);
  });

  it('demo calendars have events across several weeks, busy days, locations and descriptions', async () => {
    const d = normalizeConfig(DEMO_DASHBOARD_RAW);
    const demoApp = createApp({ config: { ...runtime(true), dashboard: d }, ha: new DemoHaClient(d) });
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 21);
    const end = new Date(start);
    end.setDate(end.getDate() + 42);
    const res = await request(demoApp)
      .get('/api/calendar')
      .query({ start: start.toISOString(), end: end.toISOString() })
      .expect(200);
    const events = res.body.events as Array<{ start: string; allDay: boolean; location: string | null; description: string | null }>;
    const t = (e: { start: string; allDay: boolean }) => (e.allDay ? new Date(`${e.start}T00:00:00`) : new Date(e.start)).getTime();
    expect(events.some((e) => t(e) < now.getTime() - 7 * 86_400_000)).toBe(true);
    expect(events.some((e) => t(e) > now.getTime() + 14 * 86_400_000)).toBe(true);
    for (const e of events) expect(t(e)).toBeLessThan(end.getTime());
    expect(events.some((e) => e.location)).toBe(true);
    expect(events.some((e) => e.description)).toBe(true);
    const perDay = new Map<string, number>();
    for (const e of events) {
      const d = new Date(t(e));
      const k = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      perDay.set(k, (perDay.get(k) ?? 0) + 1);
    }
    expect(Math.max(...perDay.values())).toBeGreaterThanOrEqual(4);
  });

  it('serves an SVG camera placeholder', async () => {
    const res = await request(app).get('/api/cameras/front_door').expect(200);
    expect(res.headers['content-type']).toContain('image/svg+xml');
  });
});

describe('/ws live proxy', () => {
  let server: http.Server;
  let live: ReturnType<typeof attachLiveSocket>;
  let ha: ReturnType<typeof mockHa>;

  beforeEach(async () => {
    ha = mockHa();
    const config = runtime(false);
    server = http.createServer(createApp({ config, ha }));
    live = attachLiveSocket(server, config, ha);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  });
  afterEach(async () => {
    live.close();
    await new Promise((r) => server.close(r));
  });

  it('sends a filtered snapshot then forwards configured state changes only', async () => {
    const { port } = server.address() as AddressInfo;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const messages: any[] = [];
    await new Promise<void>((resolve, reject) => {
      ws.on('error', reject);
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        messages.push(msg);
        if (msg.type === 'snapshot') {
          ha.emit('sensor.unrelated', st('sensor.unrelated', '2'));
          ha.emit('light.living_room', st('light.living_room', 'off'));
          ha.emit('input_select.skylight_active_view', st('input_select.skylight_active_view', 'Cameras'));
        }
        if (msg.type === 'state' && messages.filter((m) => m.type === 'state').length === 2) resolve();
      });
    });
    ws.close();
    expect(messages[0].type).toBe('snapshot');
    expect(Object.keys(messages[0].states)).toContain('light.living_room');
    expect(Object.keys(messages[0].states)).not.toContain('sensor.unrelated');
    // every category + helpers are part of the filter
    for (const id of [
      'fan.bedroom',
      'media_player.living_room',
      'cover.garage_door',
      'lock.back_door',
      'binary_sensor.garage_obstruction',
      'sensor.outdoor_temperature',
      'binary_sensor.smoke_detector',
      'person.parent_1',
      'input_boolean.skylight_night_dim',
      'input_boolean.skylight_kiosk_screensaver',
      'input_text.skylight_dinner_tonight',
      'input_text.skylight_family_note',
      'input_select.skylight_active_view',
    ]) {
      expect(Object.keys(messages[0].states), id).toContain(id);
    }
    expect(Object.keys(messages[0].states)).not.toContain('input_boolean.unrelated');
    expect(messages[1]).toMatchObject({ type: 'state', entityId: 'light.living_room', state: { state: 'off' } });
    expect(messages[2]).toMatchObject({ type: 'state', entityId: 'input_select.skylight_active_view', state: { state: 'Cameras' } });
    expect(messages).toHaveLength(3);
  });
});
