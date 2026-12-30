import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import {
  formatClimate,
  formatThermostat,
  resolveTemperatureUnit,
  setpointKindFor,
  validateClimateCall,
} from '../src/climate.js';
import {
  climateCardEntities,
  configuredEntities,
  DEMO_DASHBOARD_RAW,
  liveEntityFilter,
  loadConfig,
  normalizeConfig,
  publicConfig,
} from '../src/config.js';
import { DemoHaClient } from '../src/ha/demo.js';
import type { HaState } from '../src/ha/types.js';
import { mockHaWith, runtimeFor, st } from './mock-ha.js';

const CARD = {
  thermostat_entity: 'climate.home',
  thermostat_label: 'Thermostat',
  sensors: [
    { entity_id: 'sensor.bedroom_1_temperature', label: 'Bedroom 1', humidity_entity: 'sensor.bedroom_1_humidity' },
    { entity_id: 'sensor.bedroom_2_temperature', label: 'Bedroom 2', humidity_entity: 'sensor.bedroom_2_humidity' },
    { entity_id: 'sensor.bedroom_3_temperature', label: 'Bedroom 3' },
    { entity_id: 'sensor.bedroom_4_temperature', label: 'Bedroom 4' },
  ],
};

const heat = (attrs: Record<string, unknown> = {}) =>
  st('climate.home', 'heat', {
    hvac_modes: ['off', 'heat', 'cool', 'heat_cool'],
    hvac_action: 'idle',
    current_temperature: 70,
    temperature: 68,
    min_temp: 50,
    max_temp: 90,
    target_temp_step: 1,
    supported_features: 1 | 2,
    ...attrs,
  });

const rangeState = (attrs: Record<string, unknown> = {}) =>
  heat({ temperature: null, target_temp_low: 66, target_temp_high: 74, ...attrs, });

function setup(states: HaState[], raw: Record<string, unknown> = { climate_card: CARD }) {
  const d = normalizeConfig(raw);
  const ha = mockHaWith(states);
  const logs: string[] = [];
  const app = createApp({ config: runtimeFor(d), ha, log: (m) => logs.push(m) });
  return { app, ha, logs, d };
}

describe('climate_card config', () => {
  it('is unset when missing, null, blank or empty (no default card outside demo)', () => {
    for (const raw of [{}, { climate_card: null }, { climate_card: '' }, { climate_card: { sensors: [] } }, { climate_card: { thermostat_entity: '', thermostat_label: '', sensors: [] } }]) {
      const d = normalizeConfig(raw);
      expect(d.climateCard, JSON.stringify(raw)).toBeNull();
      expect(publicConfig(runtimeFor(d)).climateCard).toBeNull();
    }
    expect(normalizeConfig({}).climateControls).toBe(true);
  });

  it('parses thermostat + up to 6 sensors, defaults the thermostat label, keeps the old climate list', () => {
    const d = normalizeConfig({
      climate: [{ entity_id: 'climate.main_floor', label: 'Main Floor' }],
      climate_card: { thermostat_entity: 'climate.home', sensors: ['sensor.bedroom_1_temperature', { entity: 'sensor.bedroom_2_temperature' }] },
      climate_controls: false,
    });
    expect(d.climate).toEqual([{ entity_id: 'climate.main_floor', label: 'Main Floor' }]);
    expect(d.climateCard).toEqual({
      thermostat: { entity_id: 'climate.home', label: 'Thermostat' },
      sensors: [
        { entity_id: 'sensor.bedroom_1_temperature', label: 'Bedroom 1 Temperature', humidity_entity: null },
        { entity_id: 'sensor.bedroom_2_temperature', label: 'Bedroom 2 Temperature', humidity_entity: null },
      ],
    });
    expect(d.climateControls).toBe(false);
    expect(publicConfig(runtimeFor(d)).climateControls).toBe(false);
  });

  it('sensors only (no thermostat) is a card; controls are off without a thermostat', () => {
    const d = normalizeConfig({ climate_card: { sensors: CARD.sensors } });
    expect(d.climateCard!.thermostat).toBeNull();
    expect(d.climateCard!.sensors).toHaveLength(4);
    expect(publicConfig(runtimeFor(d)).climateControls).toBe(false);
  });

  it('rejects wrong domains and more than 6 sensors', () => {
    expect(() => normalizeConfig({ climate_card: { thermostat_entity: 'sensor.home' } })).toThrow(/climate/);
    expect(() => normalizeConfig({ climate_card: { sensors: [{ entity_id: 'climate.x' }] } })).toThrow(/sensor/);
    expect(() =>
      normalizeConfig({ climate_card: { sensors: [{ entity_id: 'sensor.t', humidity_entity: 'binary_sensor.h' }] } }),
    ).toThrow(/sensor/);
    const seven = Array.from({ length: 7 }, (_, i) => ({ entity_id: `sensor.room_${i}_temperature` }));
    expect(() => normalizeConfig({ climate_card: { sensors: seven } })).toThrow(/at most 6/);
  });

  it('streams the thermostat and every sensor over /ws but keeps them out of the generic service allowlist', () => {
    const d = normalizeConfig({ climate_card: CARD });
    const live = liveEntityFilter(d);
    for (const id of climateCardEntities(d)) expect(live(id), id).toBe(true);
    expect(climateCardEntities(d)).toEqual([
      'climate.home',
      'sensor.bedroom_1_temperature',
      'sensor.bedroom_1_humidity',
      'sensor.bedroom_2_temperature',
      'sensor.bedroom_2_humidity',
      'sensor.bedroom_3_temperature',
      'sensor.bedroom_4_temperature',
    ]);
    expect(configuredEntities(d).has('climate.home')).toBe(false);
  });

  it('demo config ships the card; DEMO_CLIMATE=none removes it (demo only)', () => {
    expect(normalizeConfig(DEMO_DASHBOARD_RAW).climateCard!.sensors).toHaveLength(4);
    const files = { fileExists: () => false };
    expect(loadConfig({ env: { DEMO: '1' }, ...files }).dashboard.climateCard).not.toBeNull();
    expect(loadConfig({ env: { DEMO: '1', DEMO_CLIMATE: 'none' }, ...files }).dashboard.climateCard).toBeNull();
    expect(loadConfig({ env: { DEMO: '1', CLIMATE_CONTROLS: '0' }, ...files }).dashboard.climateControls).toBe(false);
  });
});

describe('temperature unit', () => {
  it('HA core config first, then thermostat attribute, sensor unit, a guess, else °C', () => {
    expect(resolveTemperatureUnit('°F', null, [])).toBe('°F');
    expect(resolveTemperatureUnit('°C', heat(), [])).toBe('°C');
    expect(resolveTemperatureUnit(undefined, heat({ temperature_unit: '°C' }), [])).toBe('°C');
    expect(resolveTemperatureUnit(undefined, null, [st('sensor.t', '21', { unit_of_measurement: '°C' })])).toBe('°C');
    expect(resolveTemperatureUnit(undefined, null, [null, st('sensor.t', '70', { unit_of_measurement: '°F' })])).toBe('°F');
    expect(resolveTemperatureUnit(undefined, heat(), [])).toBe('°F'); // 70 indoors can't be °C
    expect(resolveTemperatureUnit(undefined, heat({ current_temperature: 21, temperature: 20, max_temp: 35 }), [])).toBe('°C');
    expect(resolveTemperatureUnit(undefined, null, [])).toBe('°C');
  });

  it('default min/max follow the unit when the entity has none', () => {
    const t = { entity_id: 'climate.home', label: 'T' };
    const s = heat({ min_temp: undefined, max_temp: undefined });
    expect(formatThermostat(t, s, '°F')).toMatchObject({ min_temp: 45, max_temp: 95 });
    expect(formatThermostat(t, s, '°C')).toMatchObject({ min_temp: 7, max_temp: 35 });
  });
});

describe('formatClimate (degradation states)', () => {
  const card = normalizeConfig({ climate_card: CARD }).climateCard;
  const map = (states: HaState[]) => new Map(states.map((s) => [s.entity_id, s]));

  it('unset → not configured', () => {
    expect(formatClimate(null, true, map([]), '°F')).toMatchObject({ configured: false, thermostat: null, sensors: [] });
  });

  it('nothing paired yet: thermostat and sensors are "missing" (not connected), no controls', () => {
    const out = formatClimate(card, true, map([]), '°F');
    expect(out.configured).toBe(true);
    expect(out.controls).toBe(false);
    expect(out.thermostat).toMatchObject({ status: 'missing', hvac_modes: [], current_temperature: null });
    expect(out.sensors.map((s) => s.status)).toEqual(['missing', 'missing', 'missing', 'missing']);
    expect(out.sensors[0]!.humidity).toEqual({ entity_id: 'sensor.bedroom_1_humidity', status: 'missing', value: null });
    expect(out.sensors[2]!.humidity).toBeNull();
  });

  it('unavailable thermostat / sensor are "unavailable" (offline), different from missing', () => {
    const out = formatClimate(
      card,
      true,
      map([
        st('climate.home', 'unavailable'),
        st('sensor.bedroom_1_temperature', 'unavailable'),
        st('sensor.bedroom_1_humidity', 'unknown'),
        st('sensor.bedroom_2_temperature', '71.5', { unit_of_measurement: '°F' }),
        st('sensor.bedroom_2_humidity', '44', { unit_of_measurement: '%' }),
      ]),
      '°F',
    );
    expect(out.thermostat!.status).toBe('unavailable');
    expect(out.controls).toBe(false);
    expect(out.sensors.map((s) => s.status)).toEqual(['unavailable', 'ok', 'missing', 'missing']);
    expect(out.sensors[0]!.humidity!.status).toBe('unavailable');
    expect(out.sensors[1]).toMatchObject({ temperature: 71.5, unit: '°F', humidity: { status: 'ok', value: 44 } });
  });

  it('connected thermostat: single setpoint, step, limits, modes, action', () => {
    const out = formatClimate(card, true, map([heat({ target_temp_step: 0.5 })]), '°F');
    expect(out.controls).toBe(true);
    expect(out.unit).toBe('°F');
    expect(out.thermostat).toMatchObject({
      status: 'ok',
      hvac_mode: 'heat',
      hvac_action: 'idle',
      current_temperature: 70,
      temperature: 68,
      dual: false,
      step: 0.5,
      min_temp: 50,
      max_temp: 90,
      hvac_modes: ['off', 'heat', 'cool', 'heat_cool'],
    });
    expect(formatClimate(card, false, map([heat()]), '°F').controls).toBe(false);
  });

  it('setpoint kind follows the current mode, ignoring stale attributes of the other mode', () => {
    const t = { entity_id: 'climate.home', label: 'T' };
    // heat / cool with stale low/high: single setpoint only.
    for (const mode of ['heat', 'cool']) {
      const out = formatThermostat(t, { ...heat({ target_temp_low: 66, target_temp_high: 74 }), state: mode }, '°F');
      expect(out, mode).toMatchObject({ setpoint_kind: 'single', dual: false, temperature: 68, target_temp_low: null, target_temp_high: null });
    }
    // heat_cool with a stale single temperature: range only.
    const hc = formatThermostat(t, { ...heat({ temperature: 68, target_temp_low: 66, target_temp_high: 74 }), state: 'heat_cool' }, '°F');
    expect(hc).toMatchObject({ setpoint_kind: 'range', dual: true, temperature: null, target_temp_low: 66, target_temp_high: 74 });
    // off: no setpoint even if values linger.
    const off = formatThermostat(t, { ...heat({ target_temp_low: 66, target_temp_high: 74 }), state: 'off' }, '°F');
    expect(off).toMatchObject({ setpoint_kind: 'none', dual: false, temperature: null, target_temp_low: null, target_temp_high: null });
    // Other modes go by what is reported.
    expect(setpointKindFor('auto', { temperature: null, low: 60, high: 80, supportsRange: true })).toBe('range');
    expect(setpointKindFor('dry', { temperature: 70, low: null, high: null, supportsRange: false })).toBe('single');
    expect(setpointKindFor('fan_only', { temperature: null, low: null, high: null, supportsRange: false })).toBe('none');
  });

  it('Matter-style thermostat: 40-99 °F, no target_temp_step (step 1), humidity and preset', () => {
    const t = { entity_id: 'climate.home', label: 'T' };
    const out = formatThermostat(
      t,
      heat({
        min_temp: 40,
        max_temp: 99,
        target_temp_step: undefined,
        current_temperature: 69,
        current_humidity: 34,
        preset_mode: 'going_to_sleep',
        preset_modes: ['home', 'away', 'going_to_sleep', 'sleep', 'vacation', 'none'],
      }),
      '°F',
    );
    expect(out).toMatchObject({
      min_temp: 40,
      max_temp: 99,
      step: 1,
      current_temperature: 69,
      current_humidity: 34,
      preset_mode: 'going_to_sleep',
      preset_modes: ['home', 'away', 'going_to_sleep', 'sleep', 'vacation', 'none'],
    });
    expect(formatThermostat(t, heat(), '°F')).toMatchObject({ preset_mode: null, preset_modes: [], current_humidity: null });
  });

  it('heat_cool with low/high is dual', () => {
    const out = formatClimate(card, true, map([rangeState({ hvac_mode: undefined })].map((s) => ({ ...s, state: 'heat_cool' }))), '°F');
    expect(out.thermostat).toMatchObject({ dual: true, temperature: null, target_temp_low: 66, target_temp_high: 74 });
  });
});

describe('validateClimateCall', () => {
  const card = normalizeConfig({ climate_card: CARD }).climateCard;
  const ok = (body: unknown, state: HaState | null = heat(), controls = true) =>
    validateClimateCall(body, { card, controls, state, unit: '°F' });

  it('accepts a single setpoint within min/max', () => {
    expect(ok({ service: 'set_temperature', temperature: 72 })).toEqual({
      ok: true,
      service: 'set_temperature',
      data: { entity_id: 'climate.home', temperature: 72 },
    });
    expect(ok({ service: 'set_temperature', temperature: 50, entity_id: 'climate.home' }).ok).toBe(true);
  });

  it('accepts low + high together (low <= high) and rejects them alone or crossed', () => {
    const s = { ...rangeState(), state: 'heat_cool' };
    expect(ok({ service: 'set_temperature', target_temp_low: 65, target_temp_high: 75 }, s)).toMatchObject({
      ok: true,
      data: { entity_id: 'climate.home', target_temp_low: 65, target_temp_high: 75 },
    });
    expect(ok({ service: 'set_temperature', target_temp_low: 70, target_temp_high: 72 }, s).ok).toBe(true);
    expect(ok({ service: 'set_temperature', target_temp_low: 70, target_temp_high: 71 }, s)).toMatchObject({ ok: false, status: 400 });
    expect(ok({ service: 'set_temperature', target_temp_low: 70, target_temp_high: 70 }, s)).toMatchObject({ ok: false, status: 400 });
    expect(
      validateClimateCall({ service: 'set_temperature', target_temp_low: 20, target_temp_high: 20.5 }, { card, controls: true, state: s, unit: '°C' }),
    ).toMatchObject({ ok: false, status: 400 });
    expect(ok({ service: 'set_temperature', target_temp_low: 76, target_temp_high: 75 }, s)).toMatchObject({ ok: false, status: 400 });
    expect(ok({ service: 'set_temperature', target_temp_low: 65 }, s)).toMatchObject({ ok: false, status: 400 });
    expect(ok({ service: 'set_temperature', temperature: 70, target_temp_low: 65, target_temp_high: 75 }, s)).toMatchObject({ ok: false, status: 400 });
    expect(ok({ service: 'set_temperature', target_temp_low: 40, target_temp_high: 75 }, s)).toMatchObject({ ok: false, status: 400 });
  });

  it('rejects non-numeric / non-finite / out-of-range temperatures and extra fields', () => {
    for (const body of [
      { service: 'set_temperature', temperature: '70' },
      { service: 'set_temperature', temperature: null },
      { service: 'set_temperature', temperature: Number.POSITIVE_INFINITY },
      { service: 'set_temperature', temperature: Number.NaN },
      { service: 'set_temperature', temperature: 49 },
      { service: 'set_temperature', temperature: 91 },
      { service: 'set_temperature' },
      { service: 'set_temperature', temperature: 70, area_id: 'upstairs' },
      { service: 'set_temperature', temperature: 70, data: { entity_id: 'climate.other' } },
      { service: 'set_temperature', temperature: 70, hvac_mode: 'heat' },
      { service: 'turn_on' },
      { service: 'set_fan_mode', fan_mode: 'on' },
      [],
      'set_temperature',
    ]) {
      expect(ok(body), JSON.stringify(body)).toMatchObject({ ok: false, status: 400 });
    }
  });

  it('hvac mode must be one of hvac_modes and comes alone', () => {
    expect(ok({ service: 'set_hvac_mode', hvac_mode: 'cool' })).toEqual({
      ok: true,
      service: 'set_hvac_mode',
      data: { entity_id: 'climate.home', hvac_mode: 'cool' },
    });
    expect(ok({ service: 'set_hvac_mode', hvac_mode: 'dry' })).toMatchObject({ ok: false, status: 400 });
    expect(ok({ service: 'set_hvac_mode' })).toMatchObject({ ok: false, status: 400 });
    expect(ok({ service: 'set_hvac_mode', hvac_mode: 'heat', temperature: 70 })).toMatchObject({ ok: false, status: 400 });
  });

  it('only the configured thermostat; disabled controls, missing or offline thermostat are refused', () => {
    expect(ok({ service: 'set_temperature', temperature: 70, entity_id: 'climate.main_floor' })).toMatchObject({ ok: false, status: 403 });
    expect(ok({ service: 'set_temperature', temperature: 70 }, heat(), false)).toMatchObject({ ok: false, status: 403 });
    expect(ok({ service: 'set_temperature', temperature: 70 }, null)).toMatchObject({ ok: false, status: 409, error: 'thermostat not connected' });
    expect(ok({ service: 'set_temperature', temperature: 70 }, st('climate.home', 'unavailable'))).toMatchObject({
      ok: false,
      status: 409,
      error: 'thermostat offline',
    });
    const sensorsOnly = normalizeConfig({ climate_card: { sensors: CARD.sensors } }).climateCard;
    expect(validateClimateCall({ service: 'set_temperature', temperature: 70 }, { card: sensorsOnly, controls: true, state: null, unit: '°F' })).toMatchObject({ ok: false, status: 404 });
  });

  it('rejects a setpoint type that does not match the current mode', () => {
    for (const mode of ['heat', 'cool']) {
      const s = { ...heat({ target_temp_low: 66, target_temp_high: 74 }), state: mode };
      expect(ok({ service: 'set_temperature', temperature: 70 }, s).ok, mode).toBe(true);
      expect(ok({ service: 'set_temperature', target_temp_low: 65, target_temp_high: 75 }, s), mode).toMatchObject({ ok: false, status: 400 });
    }
    const hc = { ...heat({ temperature: 68, target_temp_low: 66, target_temp_high: 74 }), state: 'heat_cool' };
    expect(ok({ service: 'set_temperature', target_temp_low: 65, target_temp_high: 75 }, hc).ok).toBe(true);
    expect(ok({ service: 'set_temperature', temperature: 70 }, hc)).toMatchObject({ ok: false, status: 400 });
    const off = { ...heat(), state: 'off' };
    expect(ok({ service: 'set_temperature', temperature: 70 }, off)).toMatchObject({ ok: false, status: 400 });
    expect(ok({ service: 'set_hvac_mode', hvac_mode: 'heat' }, off).ok).toBe(true);
  });

  it('respects supported_features (no range on a single-setpoint thermostat)', () => {
    const single = heat({ supported_features: 1 });
    expect(ok({ service: 'set_temperature', target_temp_low: 65, target_temp_high: 75 }, single)).toMatchObject({ ok: false, status: 400 });
    const rangeOnly = { ...rangeState({ supported_features: 2 }), state: 'heat_cool' };
    expect(ok({ service: 'set_temperature', temperature: 70 }, rangeOnly)).toMatchObject({ ok: false, status: 400 });
  });
});

describe('GET/POST /api/climate', () => {
  it('GET returns the card state with the HA unit; not configured → configured: false', async () => {
    const { app, ha } = setup([heat(), st('sensor.bedroom_1_temperature', '71', { unit_of_measurement: '°F' })]);
    ha.getCoreConfig.mockResolvedValue({ time_zone: 'UTC', temperature_unit: '°F' } as never);
    const res = await request(app).get('/api/climate').expect(200);
    expect(res.body).toMatchObject({ configured: true, controls: true, unit: '°F', thermostat: { status: 'ok', temperature: 68 } });
    expect(res.body.sensors).toHaveLength(4);
    expect(res.body.sensors[0]).toMatchObject({ label: 'Bedroom 1', status: 'ok', temperature: 71 });
    expect(res.body.sensors[3]).toMatchObject({ label: 'Bedroom 4', status: 'missing', temperature: null });
    const none = setup([], {});
    expect((await request(none.app).get('/api/climate').expect(200)).body).toMatchObject({ configured: false });
  });

  it('POST calls climate.set_temperature / set_hvac_mode on the thermostat only', async () => {
    const { app, ha } = setup([heat()]);
    await request(app).post('/api/climate').send({ service: 'set_temperature', temperature: 71 }).expect(200);
    expect(ha.callService).toHaveBeenLastCalledWith('climate', 'set_temperature', { entity_id: 'climate.home', temperature: 71 });
    await request(app).post('/api/climate').send({ service: 'set_hvac_mode', hvac_mode: 'off' }).expect(200);
    expect(ha.callService).toHaveBeenLastCalledWith('climate', 'set_hvac_mode', { entity_id: 'climate.home', hvac_mode: 'off' });
    expect(ha.callService).toHaveBeenCalledTimes(2);
  });

  it('POST rejects bad bodies, other entities, disabled controls and offline thermostats without calling HA', async () => {
    const { app, ha, logs } = setup([heat()]);
    await request(app).post('/api/climate').send({ service: 'set_temperature', temperature: 200 }).expect(400);
    await request(app).post('/api/climate').send({ service: 'set_temperature', temperature: 70, extra: 1 }).expect(400);
    await request(app).post('/api/climate').send({ service: 'set_temperature', temperature: 70, entity_id: 'climate.x' }).expect(403);
    await request(app).post('/api/climate').send({ service: 'set_preset_mode', preset_mode: 'away' }).expect(400);
    expect(logs.some((l) => l.startsWith('[security] climate call rejected'))).toBe(true);

    const off = setup([heat()], { climate_card: CARD, climate_controls: false });
    await request(off.app).post('/api/climate').send({ service: 'set_temperature', temperature: 70 }).expect(403);
    const missing = setup([]);
    await request(missing.app).post('/api/climate').send({ service: 'set_temperature', temperature: 70 }).expect(409);
    const offline = setup([st('climate.home', 'unavailable')]);
    await request(offline.app).post('/api/climate').send({ service: 'set_hvac_mode', hvac_mode: 'heat' }).expect(409);
    const unset = setup([heat()], {});
    await request(unset.app).post('/api/climate').send({ service: 'set_temperature', temperature: 70 }).expect(404);
    for (const h of [ha, off.ha, missing.ha, offline.ha, unset.ha]) expect(h.callService).not.toHaveBeenCalled();
  });

  it('the generic /api/ha/service proxy cannot reach the climate_card thermostat', async () => {
    const { app, ha } = setup([heat()]);
    await request(app)
      .post('/api/ha/service')
      .send({ domain: 'climate', service: 'set_temperature', entityId: 'climate.home', data: { temperature: 70 } })
      .expect(403);
    expect(ha.callService).not.toHaveBeenCalled();
  });
});

describe('demo climate', () => {
  const d = normalizeConfig(DEMO_DASHBOARD_RAW);

  it('Matter-style thermostat: heat, idle, 69° and 34%, setpoint 68, preset Home, plus 4 bedroom sensors', async () => {
    const ha = new DemoHaClient(d);
    const t = await ha.getState('climate.home');
    expect(t).toMatchObject({
      state: 'heat',
      attributes: { current_temperature: 69, current_humidity: 34, temperature: 68, hvac_action: 'idle', preset_mode: 'home', min_temp: 40, max_temp: 99 },
    });
    expect(t!.attributes.target_temp_step).toBeUndefined();
    const out = formatThermostat({ entity_id: 'climate.home', label: 'Thermostat' }, t, '°F');
    expect(out).toMatchObject({ setpoint_kind: 'single', temperature: 68, step: 1, target_temp_low: null, preset_mode: 'home' });
    for (const s of d.climateCard!.sensors) expect(await ha.getState(s.entity_id), s.entity_id).not.toBeNull();
    expect((await ha.getCoreConfig()).temperature_unit).toBe('°F');
  });

  it('applies set_temperature (single and range) and hvac mode changes', async () => {
    const ha = new DemoHaClient(d);
    await ha.callService('climate', 'set_temperature', { entity_id: 'climate.home', temperature: 72 });
    expect((await ha.getState('climate.home'))!.attributes).toMatchObject({ temperature: 72, hvac_action: 'heating' });
    await ha.callService('climate', 'set_hvac_mode', { entity_id: 'climate.home', hvac_mode: 'heat_cool' });
    let st2 = (await ha.getState('climate.home'))!;
    let a = st2.attributes;
    expect(a.temperature).toBe(72); // stale single setpoint stays, like a Matter thermostat
    expect(typeof a.target_temp_low).toBe('number');
    expect(formatThermostat({ entity_id: 'climate.home', label: 'T' }, st2, '°F')).toMatchObject({ setpoint_kind: 'range', temperature: null });
    await ha.callService('climate', 'set_temperature', { entity_id: 'climate.home', target_temp_low: 64, target_temp_high: 76 });
    st2 = (await ha.getState('climate.home'))!;
    a = st2.attributes;
    expect(a).toMatchObject({ target_temp_low: 64, target_temp_high: 76 });
    await ha.callService('climate', 'set_hvac_mode', { entity_id: 'climate.home', hvac_mode: 'cool' });
    st2 = (await ha.getState('climate.home'))!;
    expect(formatThermostat({ entity_id: 'climate.home', label: 'T' }, st2, '°F')).toMatchObject({ setpoint_kind: 'single', temperature: 72, target_temp_low: null });
  });

  it('DEMO_CLIMATE modes: missing (nothing paired), sensors (no thermostat), offline', async () => {
    const missing = new DemoHaClient(d, { climate: 'missing' });
    for (const id of climateCardEntities(d)) expect(await missing.getState(id), id).toBeNull();
    const sensors = new DemoHaClient(d, { climate: 'sensors' });
    expect(await sensors.getState('climate.home')).toBeNull();
    expect(await sensors.getState('sensor.bedroom_1_temperature')).not.toBeNull();
    const offline = new DemoHaClient(d, { climate: 'offline' });
    expect((await offline.getState('climate.home'))!.state).toBe('unavailable');
    expect((await offline.getState('sensor.bedroom_2_temperature'))!.state).toBe('unavailable');
  });
});
