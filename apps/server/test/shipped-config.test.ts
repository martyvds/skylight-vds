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

  it('declares entity_id in every list item schema', () => {
    for (const [k, v] of Object.entries(addon.schema)) {
      if (Array.isArray(v)) expect((v[0] as Record<string, string>).entity_id, k).toBe('str');
    }
  });
});
