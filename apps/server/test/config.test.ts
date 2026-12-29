import { describe, expect, it } from 'vitest';
import {
  AUTO_CALENDAR_COLORS,
  calendarColor,
  ConfigError,
  configuredEntities,
  liveEntityFilter,
  loadConfig,
  normalizeConfig,
  publicConfig,
  resolveCalendars,
  resolveHaConnection,
  type RuntimeConfig,
} from '../src/config.js';

const YAML = `
title: "Test Dashboard"
perfMode: false
defaultView: dashboard
weather:
  entity: weather.home
  forecast: daily
calendars:
  days: 5
  items:
    - entity: calendar.family
      label: Family
      color: "#7c9cff"
    - entity: calendar.kid_1
todos:
  - entity: todo.kid_1_daily
    label: Kid 1
controls:
  scenes:
    - entity: scene.movie_night
      label: Movie Night
  lights:
    - entity: light.living_room
cameras:
  - entity: camera.front_door
    label: Front Door
homeInfo:
  - entity: lock.front_door
    label: Front Door
`;

function fakeFs(files: Record<string, string>) {
  return {
    fileExists: (p: string) => p in files,
    readFile: (p: string) => {
      if (!(p in files)) throw new Error('ENOENT');
      return files[p]!;
    },
  };
}

describe('normalizeConfig', () => {
  it('fills labels, colors and defaults', () => {
    const c = normalizeConfig({
      calendars: [{ entity: 'calendar.kid_2' }],
      controls: { lights: [{ entity: 'light.living_room' }] },
      cameras: [{ entity: 'camera.front_door' }],
    });
    expect(c.title).toBe('Family Dashboard');
    expect(c.calendarDays).toBe(7);
    expect(c.calendars[0]).toEqual({ entity_id: 'calendar.kid_2', label: 'Kid 2', color: '#7c9cff' });
    expect(c.lights[0]!.label).toBe('Living Room');
    expect(c.cameras[0]!.id).toBe('front_door');
    expect(c.defaultView).toBe('home');
    expect(c.helpers).toEqual({
      night_dim: null,
      kiosk_screensaver: null,
      dinner_tonight: null,
      family_note: null,
      active_view: null,
    });
    expect(c.weather).toBeNull();
  });

  it('accepts flat calendarDays (add-on options form)', () => {
    const c = normalizeConfig({ calendars: [], calendarDays: 3 });
    expect(c.calendarDays).toBe(3);
  });

  it('calendar_idle_reset_minutes defaults to 5, accepts 0 (off) and rejects bad values', () => {
    expect(normalizeConfig({}).calendarIdleResetMinutes).toBe(5);
    expect(normalizeConfig({ calendar_idle_reset_minutes: null }).calendarIdleResetMinutes).toBe(5);
    expect(normalizeConfig({ calendar_idle_reset_minutes: 0 }).calendarIdleResetMinutes).toBe(0);
    expect(normalizeConfig({ calendar_idle_reset_minutes: 15 }).calendarIdleResetMinutes).toBe(15);
    for (const v of [-1, 1.5, 1441, 'five']) {
      expect(() => normalizeConfig({ calendar_idle_reset_minutes: v }), String(v)).toThrow(ConfigError);
    }
  });

  it('rejects malformed entity ids', () => {
    expect(() => normalizeConfig({ todos: [{ entity: 'not an entity' }] })).toThrow(ConfigError);
  });
});

describe('loadConfig', () => {
  it('reads YAML from CONFIG_PATH', () => {
    const rc = loadConfig({
      env: { CONFIG_PATH: '/cfg/test.yaml' },
      cwd: '/',
      ...fakeFs({ '/cfg/test.yaml': YAML }),
    });
    expect(rc.source).toBe('/cfg/test.yaml');
    expect(rc.dashboard.title).toBe('Test Dashboard');
    expect(rc.dashboard.calendarDays).toBe(5);
    expect(rc.dashboard.calendars[1]!.label).toBe('Kid 1');
    expect(rc.demo).toBe(true);
  });

  it('finds config.local.yaml in cwd by default', () => {
    const rc = loadConfig({ env: {}, cwd: '/app', ...fakeFs({ '/app/config.local.yaml': YAML }) });
    expect(rc.source).toBe('/app/config.local.yaml');
  });

  it('throws when CONFIG_PATH is missing', () => {
    expect(() => loadConfig({ env: { CONFIG_PATH: '/nope.yaml' }, cwd: '/', ...fakeFs({}) })).toThrow(
      ConfigError,
    );
  });

  it('reads /data/options.json in add-on mode and uses the supervisor', () => {
    const options = {
      title: 'Add-on Dashboard',
      perfMode: true,
      calendars: [{ entity: 'calendar.family', label: 'Family', color: '#7c9cff' }],
      calendarDays: 4,
      todos: [{ entity: 'todo.groceries', label: 'Groceries' }],
    };
    const rc = loadConfig({
      env: { SUPERVISOR_TOKEN: 'test-token' },
      cwd: '/',
      ...fakeFs({ '/data/options.json': JSON.stringify(options) }),
    });
    expect(rc.source).toBe('/data/options.json');
    expect(rc.dashboard.title).toBe('Add-on Dashboard');
    expect(rc.dashboard.perfMode).toBe(true);
    expect(rc.dashboard.calendarDays).toBe(4);
    expect(rc.ha.mode).toBe('supervisor');
    expect(rc.ha.restBase).toBe('http://supervisor/core/api');
    expect(rc.ha.wsUrl).toBe('ws://supervisor/core/websocket');
    expect(rc.demo).toBe(false);
  });

  it('falls back to the built-in demo layout with no config file', () => {
    const rc = loadConfig({ env: {}, cwd: '/empty', ...fakeFs({}) });
    expect(rc.demo).toBe(true);
    expect(rc.source).toMatch(/built-in/);
    expect(rc.dashboard.calendars.map((c) => c.label)).toEqual(['Family', 'Parent 1', 'Kid 1', 'Kid 2']);
  });

  it('applies env overrides', () => {
    const rc = loadConfig({
      env: { PERF_MODE: 'true', PORT: '9000', DASHBOARD_TITLE: 'Kitchen', WEB_DIST: '/srv/web' },
      cwd: '/',
      ...fakeFs({}),
    });
    expect(rc.dashboard.perfMode).toBe(true);
    expect(rc.dashboard.title).toBe('Kitchen');
    expect(rc.port).toBe(9000);
    expect(rc.webDist).toBe('/srv/web');
  });

  it('rejects an invalid PORT', () => {
    expect(() => loadConfig({ env: { PORT: 'abc' }, cwd: '/', ...fakeFs({}) })).toThrow(ConfigError);
  });
});

describe('resolveHaConnection / demo detection', () => {
  it('uses HA_URL + HA_TOKEN in standalone mode', () => {
    const c = resolveHaConnection({ HA_URL: 'http://homeassistant.local:8123/', HA_TOKEN: 'x' });
    expect(c.mode).toBe('standalone');
    expect(c.restBase).toBe('http://homeassistant.local:8123/api');
    expect(c.wsUrl).toBe('ws://homeassistant.local:8123/api/websocket');
  });

  it('maps https to wss', () => {
    const c = resolveHaConnection({ HA_URL: 'https://ha.example.com', HA_TOKEN: 'x' });
    expect(c.wsUrl).toBe('wss://ha.example.com/api/websocket');
  });

  it('is demo with no credentials or with only one of HA_URL/HA_TOKEN', () => {
    expect(resolveHaConnection({}).mode).toBe('demo');
    expect(resolveHaConnection({ HA_URL: 'http://homeassistant.local:8123' }).mode).toBe('demo');
    expect(resolveHaConnection({ HA_TOKEN: 'x' }).mode).toBe('demo');
  });

  it('DEMO=1 forces demo even with credentials', () => {
    expect(resolveHaConnection({ DEMO: '1', SUPERVISOR_TOKEN: 'x' }).mode).toBe('demo');
  });

  it('prefers the supervisor over HA_URL', () => {
    expect(resolveHaConnection({ SUPERVISOR_TOKEN: 'a', HA_URL: 'http://h', HA_TOKEN: 'b' }).mode).toBe(
      'supervisor',
    );
  });
});

describe('publicConfig', () => {
  it('never leaks tokens or HA URLs', () => {
    const rc = loadConfig({
      env: { HA_URL: 'http://homeassistant.local:8123', HA_TOKEN: 'super-secret-token' },
      cwd: '/',
      ...fakeFs({}),
    });
    const json = JSON.stringify(publicConfig(rc));
    expect(json).not.toContain('super-secret-token');
    expect(json).not.toContain('homeassistant.local');
    expect(publicConfig(rc).demo).toBe(false);
  });

  it('collects configured entities', () => {
    const ids = configuredEntities(normalizeConfig({ controls: { lights: [{ entity: 'light.porch' }] } }));
    expect([...ids]).toEqual(['light.porch']);
  });

  it('exposes helpers and every category, without secrets', () => {
    const rc = loadConfig({
      env: { SUPERVISOR_TOKEN: 'supervisor-secret', OPTIONS_PATH: '/data/options.json' },
      cwd: '/',
      ...fakeFs({ '/data/options.json': JSON.stringify(FULL) }),
    });
    const pc = publicConfig(rc);
    expect(pc.helpers.active_view).toBe('input_select.skylight_active_view');
    expect(pc.activeViewOptions).toEqual(['Home', 'Calendar', 'Chores', 'Cameras', 'Controls']);
    for (const k of [
      'scenes',
      'covers',
      'locks',
      'obstruction_sensors',
      'lights',
      'fans',
      'media_players',
      'climate',
      'telemetry_sensors',
      'safety_sensors',
      'persons',
      'cameras',
      'calendars',
      'todos',
    ] as const) {
      expect(pc[k].length, k).toBeGreaterThan(0);
    }
    expect(pc.widgets).toEqual({ weather: true, calendar: true, todos: true, controls: true, homeInfo: true, cameras: true });
    expect(JSON.stringify(pc)).not.toContain('supervisor-secret');
    expect(JSON.stringify(pc)).not.toContain('supervisor/core');
  });
});

/** The add-on options.json form, with every category (mirrors ha-addon/config.yaml). */
const FULL = {
  title: 'Family Dashboard',
  perfMode: false,
  defaultView: 'home',
  weather: { entity_id: 'weather.home_nws', forecast: 'daily' },
  calendarDays: 7,
  calendars: [
    { entity_id: 'calendar.family', label: 'Family', color: '#7c9cff' },
    { entity_id: 'calendar.kid_1', label: 'Kid 1', color: '#7cffb2' },
  ],
  todos: [
    { entity_id: 'todo.kid_1_daily', label: 'Kid 1 chores', person: 'Kid 1' },
    { entity_id: 'todo.groceries', label: 'Groceries' },
  ],
  scenes: [
    { entity_id: 'scene.good_morning', label: 'Good Morning' },
    { entity_id: 'scene.dinner_time' },
    { entity_id: 'scene.movie_night' },
    { entity_id: 'scene.goodnight' },
    { entity_id: 'scene.away' },
  ],
  helpers: {
    night_dim: 'input_boolean.skylight_night_dim',
    kiosk_screensaver: 'input_boolean.skylight_kiosk_screensaver',
    dinner_tonight: 'input_text.skylight_dinner_tonight',
    family_note: 'input_text.skylight_family_note',
    active_view: 'input_select.skylight_active_view',
  },
  covers: [{ entity_id: 'cover.garage_door', label: 'Garage Door' }],
  locks: [{ entity_id: 'lock.front_door', label: 'Front Door' }],
  obstruction_sensors: [{ entity_id: 'binary_sensor.garage_door_obstruction' }],
  cameras: [{ id: 'front', entity_id: 'camera.front_door', label: 'Front Door' }],
  lights: [{ entity_id: 'light.living_room' }],
  fans: [{ entity_id: 'fan.bedroom' }],
  media_players: [{ entity_id: 'media_player.living_room' }],
  climate: [{ entity_id: 'climate.main_floor', label: 'Main Floor' }],
  telemetry_sensors: [{ entity_id: 'sensor.outdoor_temperature', label: 'Outside' }],
  safety_sensors: [{ entity_id: 'binary_sensor.smoke_detector', label: 'Smoke' }],
  persons: [{ entity_id: 'person.parent_1', label: 'Parent 1' }],
  homeInfo: [],
};

describe('entity categories (new shape)', () => {
  it('parses the full add-on options form', () => {
    const c = normalizeConfig(FULL);
    expect(c.weather).toEqual({ entity_id: 'weather.home_nws', forecast: 'daily' });
    expect(c.scenes.map((s) => s.entity_id)).toEqual([
      'scene.good_morning',
      'scene.dinner_time',
      'scene.movie_night',
      'scene.goodnight',
      'scene.away',
    ]);
    expect(c.scenes[1]!.label).toBe('Dinner Time');
    expect(c.todos[0]).toEqual({ entity_id: 'todo.kid_1_daily', label: 'Kid 1 chores', person: 'Kid 1' });
    expect(c.todos[1]!.person).toBeNull();
    expect(c.cameras[0]).toEqual({ id: 'front', entity_id: 'camera.front_door', label: 'Front Door', refreshSeconds: 10 });
    expect(c.covers[0]!.entity_id).toBe('cover.garage_door');
    expect(c.obstruction_sensors[0]!.label).toBe('Garage Door Obstruction');
    expect(c.climate).toEqual([{ entity_id: 'climate.main_floor', label: 'Main Floor' }]);
    expect(c.helpers.dinner_tonight).toBe('input_text.skylight_dinner_tonight');
  });

  it('accepts the legacy "entity" key as an alias of "entity_id"', () => {
    const c = normalizeConfig({
      weather: { entity: 'weather.home_nws' },
      calendars: [{ entity: 'calendar.family' }],
      todos: [{ entity: 'todo.groceries' }],
      lights: [{ entity: 'light.kitchen' }],
      cameras: [{ entity: 'camera.front_door', key: 'door' }],
      helpers: { night_dim: { entity: 'input_boolean.skylight_night_dim' } },
    });
    expect(c.weather!.entity_id).toBe('weather.home_nws');
    expect(c.calendars[0]!.entity_id).toBe('calendar.family');
    expect(c.todos[0]!.entity_id).toBe('todo.groceries');
    expect(c.lights[0]!.entity_id).toBe('light.kitchen');
    expect(c.cameras[0]!.id).toBe('door'); // legacy `key` → id
    expect(c.helpers.night_dim).toBe('input_boolean.skylight_night_dim');
  });

  it('prefers entity_id when both keys are present, and accepts bare strings', () => {
    const c = normalizeConfig({ lights: [{ entity_id: 'light.a', entity: 'light.b' }, 'light.c'] });
    expect(c.lights.map((l) => l.entity_id)).toEqual(['light.a', 'light.c']);
  });

  it('merges the legacy nested controls grouping and maps defaultView: dashboard', () => {
    const c = normalizeConfig({
      defaultView: 'dashboard',
      lights: [{ entity_id: 'light.kitchen' }],
      controls: {
        scenes: [{ entity: 'scene.movie_night' }],
        lights: [{ entity: 'light.kitchen' }, { entity: 'light.porch' }],
        climate: [{ entity: 'climate.main_floor' }],
      },
    });
    expect(c.defaultView).toBe('home');
    expect(c.scenes.map((s) => s.entity_id)).toEqual(['scene.movie_night']);
    expect(c.lights.map((s) => s.entity_id)).toEqual(['light.kitchen', 'light.porch']);
    expect(c.climate.map((s) => s.entity_id)).toEqual(['climate.main_floor']);
  });

  it('accepts climate as a single entity (string or object)', () => {
    expect(normalizeConfig({ climate: 'climate.main_floor' }).climate[0]!.entity_id).toBe('climate.main_floor');
    expect(normalizeConfig({ climate: { entity_id: 'climate.upstairs' } }).climate[0]!.label).toBe('Upstairs');
  });

  it('treats blank helpers / weather (cleared add-on fields) as unset', () => {
    const c = normalizeConfig({
      weather: { entity_id: '', forecast: 'daily' },
      helpers: { night_dim: '', dinner_tonight: null, active_view: '  ' },
    });
    expect(c.weather).toBeNull();
    expect(c.helpers.night_dim).toBeNull();
    expect(c.helpers.dinner_tonight).toBeNull();
    expect(c.helpers.active_view).toBeNull();
  });

  it('enforces the domain of each category', () => {
    expect(() => normalizeConfig({ scenes: [{ entity_id: 'light.kitchen' }] })).toThrow(/scene\.\*/);
    expect(() => normalizeConfig({ locks: [{ entity_id: 'cover.garage_door' }] })).toThrow(ConfigError);
    expect(() => normalizeConfig({ helpers: { night_dim: 'input_text.skylight_family_note' } })).toThrow(ConfigError);
    expect(() => normalizeConfig({ helpers: { active_view: 'input_boolean.x' } })).toThrow(ConfigError);
    expect(() => normalizeConfig({ cameras: [{ entity_id: 'sensor.x' }] })).toThrow(ConfigError);
    expect(() => normalizeConfig({ persons: [{ entity_id: 'device_tracker.phone' }] })).toThrow(ConfigError);
    expect(() => normalizeConfig({ todos: [{ label: 'no id' }] })).toThrow(ConfigError);
  });

  it('rejects duplicate camera ids', () => {
    expect(() =>
      normalizeConfig({ cameras: [{ id: 'a', entity_id: 'camera.one' }, { id: 'a', entity_id: 'camera.two' }] }),
    ).toThrow(/duplicate/);
  });

  it('includes every configured entity and helper in configuredEntities', () => {
    const ids = configuredEntities(normalizeConfig(FULL));
    for (const id of [
      'weather.home_nws',
      'calendar.family',
      'todo.kid_1_daily',
      'scene.away',
      'input_boolean.skylight_night_dim',
      'input_boolean.skylight_kiosk_screensaver',
      'input_text.skylight_dinner_tonight',
      'input_text.skylight_family_note',
      'input_select.skylight_active_view',
      'cover.garage_door',
      'lock.front_door',
      'binary_sensor.garage_door_obstruction',
      'camera.front_door',
      'light.living_room',
      'fan.bedroom',
      'media_player.living_room',
      'climate.main_floor',
      'sensor.outdoor_temperature',
      'binary_sensor.smoke_detector',
      'person.parent_1',
    ]) {
      expect(ids.has(id), id).toBe(true);
    }
  });

  it('the built-in demo layout covers every category', () => {
    const rc = loadConfig({ env: {}, cwd: '/empty', ...fakeFs({}) });
    const d = rc.dashboard;
    expect(d.weather!.entity_id).toBe('weather.home_nws');
    for (const l of [d.scenes, d.covers, d.locks, d.obstruction_sensors, d.cameras, d.lights, d.fans, d.media_players, d.climate, d.safety_sensors, d.persons, d.printers]) {
      expect(l.length).toBeGreaterThan(0);
    }
    // The Security card is status-only in demo mode: 3 locks + 2 garage doors + Safety, no telemetry.
    expect(d.locks).toHaveLength(3);
    expect(d.covers).toHaveLength(2);
    expect(d.telemetry_sensors).toEqual([]);
    expect(d.locks_controls).toBe(false);
    expect(Object.values(d.helpers).every((v) => v !== null)).toBe(true);
  });
});

describe('weather forecast type', () => {
  it('defaults to twice_daily', () => {
    expect(normalizeConfig({ weather: { entity_id: 'weather.home_nws' } }).weather).toEqual({
      entity_id: 'weather.home_nws',
      forecast: 'twice_daily',
    });
    expect(normalizeConfig({ weather: { entity_id: 'weather.home_nws', forecast: '' } }).weather!.forecast).toBe('twice_daily');
    expect(normalizeConfig({ weather: 'weather.home_nws' }).weather!.forecast).toBe('twice_daily');
  });
});

describe('calendars_auto / calendars_exclude', () => {
  const states = [
    { entity_id: 'calendar.family', attributes: { friendly_name: 'Family (HA)' } },
    { entity_id: 'calendar.school', attributes: { friendly_name: 'School' } },
    { entity_id: 'calendar.holidays', attributes: { friendly_name: 'Holidays' } },
    { entity_id: 'calendar.birthdays', attributes: {} },
    { entity_id: 'calendar.kid_1', attributes: { friendly_name: 'Kid 1' } },
    { entity_id: 'light.living_room', attributes: { friendly_name: 'Living Room' } },
  ];

  it('defaults to off with no excludes', () => {
    const c = normalizeConfig({});
    expect(c.calendars_auto).toBe(false);
    expect(c.calendars_exclude).toEqual([]);
  });

  it('parses YAML and add-on options shapes (bare ids, objects, blanks)', () => {
    const c = normalizeConfig({
      calendars_auto: true,
      calendars_exclude: ['calendar.holidays', '', { entity_id: 'calendar.birthdays' }, null, 'calendar.holidays'],
    });
    expect(c.calendars_auto).toBe(true);
    expect(c.calendars_exclude).toEqual(['calendar.holidays', 'calendar.birthdays']);
    expect(normalizeConfig({ calendars_auto: null, calendars_exclude: null }).calendars_exclude).toEqual([]);
  });

  it('rejects non-calendar excludes', () => {
    expect(() => normalizeConfig({ calendars_exclude: ['light.kitchen'] })).toThrow(/calendars_exclude/);
  });

  it('auto off: only the explicit list', () => {
    const c = normalizeConfig({ calendars: [{ entity_id: 'calendar.family' }] });
    expect(resolveCalendars(c, states).map((x) => x.entity_id)).toEqual(['calendar.family']);
  });

  it('auto on: explicit first (overriding label/color), then discovered calendars minus excludes, by label', () => {
    const c = normalizeConfig({
      calendars: [{ entity_id: 'calendar.family', label: 'Family', color: '#123456' }],
      calendars_auto: true,
      calendars_exclude: ['calendar.holidays'],
    });
    const out = resolveCalendars(c, states);
    expect(out).toEqual([
      { entity_id: 'calendar.family', label: 'Family', color: '#123456' },
      { entity_id: 'calendar.birthdays', label: 'Birthdays', color: calendarColor('calendar.birthdays') },
      { entity_id: 'calendar.kid_1', label: 'Kid 1', color: calendarColor('calendar.kid_1') },
      { entity_id: 'calendar.school', label: 'School', color: calendarColor('calendar.school') },
    ]);
  });

  it('an explicit entry wins over calendars_exclude', () => {
    const c = normalizeConfig({
      calendars: [{ entity_id: 'calendar.holidays', label: 'Days off' }],
      calendars_auto: true,
      calendars_exclude: ['calendar.holidays', 'calendar.school'],
    });
    const ids = resolveCalendars(c, states).map((x) => x.entity_id);
    expect(ids).toContain('calendar.holidays');
    expect(ids).not.toContain('calendar.school');
  });

  it('returns the explicit list when HA states are unavailable', () => {
    const c = normalizeConfig({ calendars: [{ entity_id: 'calendar.family' }], calendars_auto: true });
    expect(resolveCalendars(c, null)).toHaveLength(1);
  });

  it('colors are deterministic and from the palette', () => {
    expect(calendarColor('calendar.school')).toBe(calendarColor('calendar.school'));
    for (const id of ['calendar.a', 'calendar.b', 'calendar.family', 'calendar.kid_2']) {
      expect(AUTO_CALENDAR_COLORS).toContain(calendarColor(id));
    }
  });

  it('publicConfig: the calendar widget is on with auto even if the explicit list is empty', () => {
    const d = normalizeConfig({ calendars_auto: true });
    const rc = { dashboard: d, demo: false } as unknown as RuntimeConfig;
    expect(publicConfig(rc).widgets.calendar).toBe(true);
    expect(publicConfig(rc).calendarsAuto).toBe(true);
    const found = resolveCalendars(d, states);
    expect(publicConfig(rc, found).calendars).toEqual(found);
    const off = { dashboard: normalizeConfig({}), demo: false } as unknown as RuntimeConfig;
    expect(publicConfig(off).widgets.calendar).toBe(false);
  });

  it('liveEntityFilter allows discovered calendars only in auto mode', () => {
    const on = liveEntityFilter(normalizeConfig({ calendars_auto: true, calendars_exclude: ['calendar.holidays'], lights: ['light.kitchen'] }));
    expect(on('calendar.school')).toBe(true);
    expect(on('calendar.holidays')).toBe(false);
    expect(on('light.kitchen')).toBe(true);
    expect(on('light.other')).toBe(false);
    const off = liveEntityFilter(normalizeConfig({ calendars: ['calendar.family'] }));
    expect(off('calendar.family')).toBe(true);
    expect(off('calendar.school')).toBe(false);
  });

  it('the built-in demo layout enables auto discovery with an exclude', () => {
    const d = loadConfig({ env: {}, cwd: '/empty', ...fakeFs({}) }).dashboard;
    expect(d.calendars_auto).toBe(true);
    expect(d.calendars_exclude).toEqual(['calendar.holidays']);
    expect(d.weather!.forecast).toBe('twice_daily');
  });
});
