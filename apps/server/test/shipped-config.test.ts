import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { configuredEntities, normalizeConfig } from '../src/config.js';

/** The config files shipped in the repo must stay valid and expose every category. */
const ROOT = path.resolve(__dirname, '../../..');
const example = parseYaml(fs.readFileSync(path.join(ROOT, 'config.example.yaml'), 'utf8'));
const addon = parseYaml(fs.readFileSync(path.join(ROOT, 'ha-addon/config.yaml'), 'utf8'));

const CATEGORIES = [
  'weather',
  'calendars',
  'todos',
  'scenes',
  'helpers',
  'covers',
  'locks',
  'obstruction_sensors',
  'cameras',
  'lights',
  'fans',
  'media_players',
  'climate',
  'telemetry_sensors',
  'safety_sensors',
  'persons',
];
const HELPERS = ['night_dim', 'kiosk_screensaver', 'dinner_tonight', 'family_note', 'active_view'];

describe.each([
  ['config.example.yaml', example],
  ['ha-addon options', addon.options],
])('%s', (_name, raw) => {
  it('validates and covers every category', () => {
    const c = normalizeConfig(raw);
    for (const k of CATEGORIES) expect(raw, k).toHaveProperty(k);
    for (const h of HELPERS) expect(raw.helpers, h).toHaveProperty(h);
    expect(c.weather!.entity_id).toBe('weather.home_nws');
    expect(c.scenes.map((s) => s.entity_id)).toEqual([
      'scene.good_morning',
      'scene.dinner_time',
      'scene.movie_night',
      'scene.goodnight',
      'scene.away',
    ]);
    expect(c.helpers).toEqual({
      night_dim: 'input_boolean.skylight_night_dim',
      kiosk_screensaver: 'input_boolean.skylight_kiosk_screensaver',
      dinner_tonight: 'input_text.skylight_dinner_tonight',
      family_note: 'input_text.skylight_family_note',
      active_view: 'input_select.skylight_active_view',
    });
    expect(configuredEntities(c).size).toBeGreaterThan(20);
  });

  it('uses entity_id (not the legacy entity key)', () => {
    expect(JSON.stringify(raw)).not.toMatch(/"entity":/);
  });
});

describe('ha-addon/config.yaml', () => {
  it('has a schema entry for every option and vice versa', () => {
    expect(Object.keys(addon.schema).sort()).toEqual(Object.keys(addon.options).sort());
    expect(Object.keys(addon.schema.helpers).sort()).toEqual([...HELPERS].sort());
  });

  it('ships the screensaver options with photos off (no album link)', () => {
    expect(addon.options).toMatchObject({
      screensaver_album_url: '',
      screensaver_idle_minutes: 5,
      screensaver_interval_seconds: 15,
      screensaver_quiet_start: '22:00',
      screensaver_quiet_end: '06:00',
      screensaver_quiet_mode: 'clock',
    });
    expect(addon.schema.screensaver_album_url).toBe('str?');
    expect(addon.schema.screensaver_quiet_mode).toBe('list(clock|dim|off)');
    expect(addon.schema.defaultView).toContain('photos');
    expect(normalizeConfig(addon.options).screensaver.album).toBeNull();
    expect(normalizeConfig(example).screensaver.album).toBeNull();
  });

  it('declares entity_id in every list item schema', () => {
    for (const [k, v] of Object.entries(addon.schema)) {
      if (k === 'calendars_exclude') continue; // a plain list of entity ids
      if (k === 'printers') continue; // label + *_entity fields (below)
      if (k === 'screens') continue; // id + label + services (below)
      if (k === 'package_event_types') continue; // a plain list of strings
      if (Array.isArray(v)) expect((v[0] as Record<string, string>).entity_id, k).toBe('str');
    }
    expect(addon.schema.calendars_exclude).toEqual(['str']);
  });

  it('is version 0.1.12 with matching changelog entries and package versions', () => {
    expect(addon.version).toBe('0.1.12');
    for (const f of ['ha-addon/CHANGELOG.md', 'CHANGELOG.md']) {
      expect(fs.readFileSync(path.join(ROOT, f), 'utf8'), f).toMatch(/^## 0\.1\.11/m);
    }
    for (const f of ['package.json', 'apps/server/package.json', 'apps/web/package.json']) {
      expect(JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8')).version, f).toBe(addon.version);
    }
    const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
    expect(lock.version).toBe(addon.version);
    for (const k of ['', 'apps/server', 'apps/web']) expect(lock.packages[k].version, k || 'root').toBe(addon.version);
  });

  it('labels the image with the build version, not a hardcoded one', () => {
    const dockerfile = fs.readFileSync(path.join(ROOT, 'ha-addon/Dockerfile'), 'utf8');
    expect(dockerfile).toMatch(/io\.hass\.version="\$\{BUILD_VERSION\}"/);
    const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/addon-image.yml'), 'utf8');
    expect(workflow).toContain('BUILD_VERSION=${{ steps.ver.outputs.version }}');
  });

  it('exposes calendar_idle_reset_minutes (default 5, 0 disables)', () => {
    expect(addon.options.calendar_idle_reset_minutes).toBe(5);
    expect(addon.schema.calendar_idle_reset_minutes).toBe('int(0,1440)');
    expect(normalizeConfig(addon.options).calendarIdleResetMinutes).toBe(5);
    expect(normalizeConfig(example).calendarIdleResetMinutes).toBe(5);
  });

  it('exposes locks_controls (bool, default true)', () => {
    expect(addon.options.locks_controls).toBe(true);
    expect(addon.schema.locks_controls).toBe('bool');
    expect(normalizeConfig(addon.options).locks_controls).toBe(true);
    expect(normalizeConfig(example).locks_controls).toBe(true);
  });

  it('exposes screens and the package options (off by default)', () => {
    expect(addon.options).toMatchObject({ screens: [], package_entity: '', package_alert_hours: 0, package_event_types: [] });
    expect(addon.schema.screens).toEqual([
      {
        id: 'match(^[A-Za-z0-9_-]{1,40}$)',
        label: 'str',
        brightness_service: 'str?',
        brightness_key: 'str?',
        brightness_max: 'int(1,255)?',
        default_brightness: 'int(0,100)?',
        screen_on_service: 'str?',
        screen_off_service: 'str?',
        status_entity: 'str?',
      },
    ]);
    expect(addon.schema.package_alert_hours).toBe('int(0,168)');
    expect(addon.schema.package_event_types).toEqual(['str']);
    const c = normalizeConfig(addon.options);
    expect(c.screens.map((s) => s.id)).toEqual(['default']);
    expect(c.package).toEqual({ entity: null, alertHours: 0, eventTypes: [] });
    const ex = normalizeConfig(example);
    expect(ex.screens.map((s) => s.id)).toEqual(['kitchen', 'hallway', 'default']);
    expect(ex.screens[0]!.brightnessKey).toBe('value');
    expect(ex.warnings).toEqual([]);
  });

  it('exposes climate_card (unset by default, old climate list unchanged) and climate_controls (default true)', () => {
    expect(addon.options.climate_card).toEqual({ thermostat_entity: '', thermostat_label: '', sensors: [] });
    expect(addon.schema.climate_card).toEqual({
      thermostat_entity: 'str?',
      thermostat_label: 'str?',
      sensors: [{ entity_id: 'str', label: 'str?', humidity_entity: 'str?' }],
    });
    expect(addon.options.climate_controls).toBe(true);
    expect(addon.schema.climate_controls).toBe('bool');
    expect(addon.schema.climate).toEqual([{ entity_id: 'str', label: 'str?' }]);
    const c = normalizeConfig(addon.options);
    expect(c.climateCard).toBeNull();
    expect(c.climateControls).toBe(true);
    expect(c.climate.map((x) => x.entity_id)).toEqual(['climate.main_floor']);
    // The example shows a planned card (thermostat + 4 bedroom sensors).
    const ex = normalizeConfig(example);
    expect(ex.climateCard!.thermostat).toEqual({ entity_id: 'climate.home', label: 'Thermostat' });
    expect(ex.climateCard!.sensors).toHaveLength(4);
    expect(ex.climateControls).toBe(true);
  });

  it('exposes printers (empty by default; label + optional *_entity fields)', () => {
    expect(addon.options.printers).toEqual([]);
    expect(addon.schema.printers).toEqual([
      {
        label: 'str',
        status_entity: 'str?',
        progress_entity: 'str?',
        remaining_entity: 'str?',
        task_entity: 'str?',
        online_entity: 'str?',
        error_entity: 'str?',
        image_entity: 'str?',
      },
    ]);
    expect(normalizeConfig(addon.options).printers).toEqual([]);
    expect(normalizeConfig(example).printers).toEqual([]);
  });

  it('exposes home_info_title (default Security) and house3d_lights_entity (default empty)', () => {
    expect(addon.options.home_info_title).toBe('Security');
    expect(addon.schema.home_info_title).toBe('str?');
    expect(addon.options.house3d_lights_entity).toBe('');
    expect(addon.schema.house3d_lights_entity).toBe('str?');
    for (const raw of [addon.options, example]) {
      expect(normalizeConfig(raw).homeInfoTitle).toBe('Security');
      expect(normalizeConfig(raw).house3dLightsEntity).toBeNull();
    }
  });

  it('defaults the forecast to twice_daily and calendar auto-discovery off', () => {
    expect(addon.options.weather.forecast).toBe('twice_daily');
    expect(addon.schema.calendars_auto).toBe('bool');
    expect(normalizeConfig(addon.options).calendars_auto).toBe(false);
    expect(normalizeConfig(example).weather!.forecast).toBe('twice_daily');
  });
});
