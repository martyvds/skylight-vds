import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  clampSetpoint,
  ClimateController,
  modeLabel,
  presetLabel,
  serverSetpoint,
  SETPOINT_DEBOUNCE_MS,
  stepRange,
  stepSetpoint,
} from '../src/lib/climate';
import { demoClimate, demoConfig } from '../src/lib/demo';
import type { ClimateCall, ClimateData, ThermostatData } from '../src/lib/types';
import { ClimateBody, climateCardConfigured, climateEntityIds, ClimateWidget, sensorView } from '../src/widgets/climate';

const T = (over: Partial<ThermostatData> = {}): ThermostatData => ({ ...demoClimate().thermostat!, ...over });
const DUAL = () =>
  T({ hvac_mode: 'heat_cool', temperature: null, target_temp_low: 66, target_temp_high: 72, dual: true, setpoint_kind: 'range' });

/** Manual timers: run() fires everything due. */
function fakeTimers() {
  let now = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimer: (fn: () => void, ms: number) => {
      const id = ++seq;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimer: (t: unknown) => void timers.delete(t as number),
    advance(ms: number) {
      now += ms;
      for (const [id, t] of [...timers.entries()].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at <= now && timers.has(id)) {
          timers.delete(id);
          t.fn();
        }
      }
    },
  };
}

function controller(send: (c: ClimateCall) => Promise<unknown> = vi.fn(async (_c: ClimateCall) => undefined)) {
  const timers = fakeTimers();
  const c = new ClimateController({ send, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  return { c, send, timers };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('setpoint math', () => {
  const lim = { min_temp: 50, max_temp: 90, step: 1 };
  it('steps by target_temp_step (default 1) and clamps to min/max', () => {
    expect(stepSetpoint(68, 1, lim)).toBe(69);
    expect(stepSetpoint(68, -1, lim)).toBe(67);
    expect(stepSetpoint(90, 1, lim)).toBe(90);
    expect(stepSetpoint(50, -1, lim)).toBe(50);
    expect(stepSetpoint(20.5, 1, { min_temp: 7, max_temp: 35, step: 0.5 })).toBe(21);
    expect(stepSetpoint(21, -1, { min_temp: 7, max_temp: 35, step: 0.1 })).toBe(20.9);
    expect(stepSetpoint(68, 1, { ...lim, step: 0 })).toBe(69);
    expect(clampSetpoint(68.4, lim)).toBe(68);
    expect(clampSetpoint(120, lim)).toBe(90);
  });

  it('range: each end steps and clamps, keeping 2 °F between low and high', () => {
    expect(stepRange(66, 72, 'low', 1, lim)).toEqual({ low: 67, high: 72 });
    expect(stepRange(66, 72, 'high', -1, lim)).toEqual({ low: 66, high: 71 });
    expect(stepRange(70, 72, 'low', 1, lim)).toEqual({ low: 70, high: 72 });
    expect(stepRange(70, 72, 'high', -1, lim)).toEqual({ low: 70, high: 72 });
    expect(stepRange(70, 71, 'low', 1, lim)).toEqual({ low: 70, high: 71 });
    expect(stepRange(70, 71, 'low', -1, lim)).toEqual({ low: 69, high: 71 });
    expect(stepRange(50, 90, 'low', -1, lim)).toEqual({ low: 50, high: 90 });
    expect(stepRange(50, 90, 'high', 1, lim)).toEqual({ low: 50, high: 90 });
  });

  it('serverSetpoint and mode labels', () => {
    expect(serverSetpoint(T())).toEqual({ kind: 'single', temperature: 68 });
    expect(serverSetpoint(DUAL())).toEqual({ kind: 'range', low: 66, high: 72 });
    expect(serverSetpoint(T({ temperature: null, hvac_mode: 'off', setpoint_kind: 'none' }))).toBeNull();
    // The kind follows the mode, never stale values of the other kind.
    expect(serverSetpoint(T({ target_temp_low: 66, target_temp_high: 74 }))).toEqual({ kind: 'single', temperature: 68 });
    expect(serverSetpoint({ ...DUAL(), temperature: 68 })).toEqual({ kind: 'range', low: 66, high: 72 });
    expect(serverSetpoint(T({ hvac_mode: 'off', setpoint_kind: 'none' }))).toBeNull();
    // Older cached payloads without setpoint_kind fall back to dual.
    expect(serverSetpoint({ ...DUAL(), setpoint_kind: undefined })).toEqual({ kind: 'range', low: 66, high: 72 });
    expect(modeLabel('heat_cool', ['off', 'heat', 'cool', 'heat_cool'])).toBe('Auto');
    expect(modeLabel('heat_cool', ['heat_cool', 'auto'])).toBe('Heat/Cool');
    expect(modeLabel('fan_only')).toBe('Fan');
  });
});

describe('ClimateController', () => {
  it('debounces repeated taps into one set_temperature call (~1 s after the last tap)', async () => {
    const { c, send, timers } = controller();
    c.observe(T());
    c.stepSingle(1);
    timers.advance(400);
    c.stepSingle(1);
    timers.advance(400);
    c.stepSingle(1);
    expect(c.shown(T())).toEqual({ kind: 'single', temperature: 71 }); // optimistic
    expect(send).not.toHaveBeenCalled();
    timers.advance(SETPOINT_DEBOUNCE_MS - 1);
    expect(send).not.toHaveBeenCalled();
    timers.advance(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ service: 'set_temperature', temperature: 71 });
    await flush();
    // Kept until HA reports the new value, then HA's value is shown.
    expect(c.state.setpoint).toEqual({ kind: 'single', temperature: 71 });
    c.observe(T({ temperature: 71 }));
    expect(c.state.setpoint).toBeNull();
    expect(c.shown(T({ temperature: 71 }))).toEqual({ kind: 'single', temperature: 71 });
  });

  it('clamps at max_temp and sends nothing when the value ends where it started', async () => {
    const { c, send, timers } = controller();
    c.observe(T({ temperature: 99 }));
    c.stepSingle(1);
    expect(c.state.setpoint).toEqual({ kind: 'single', temperature: 99 });
    timers.advance(SETPOINT_DEBOUNCE_MS);
    expect(send).not.toHaveBeenCalled();
    c.stepSingle(-1);
    c.stepSingle(1);
    timers.advance(SETPOINT_DEBOUNCE_MS);
    expect(send).not.toHaveBeenCalled();
    expect(c.state.setpoint).toBeNull();
  });

  it('rolls back to HA’s value and shows an error when the call fails', async () => {
    const send = vi.fn(async () => {
      throw new Error('thermostat offline');
    });
    const { c, timers } = controller(send);
    c.observe(T());
    c.stepSingle(-1);
    expect(c.shown(T())).toEqual({ kind: 'single', temperature: 67 });
    timers.advance(SETPOINT_DEBOUNCE_MS);
    await flush();
    expect(c.state.setpoint).toBeNull();
    expect(c.shown(T())).toEqual({ kind: 'single', temperature: 68 });
    expect(c.state.error).toMatch(/Couldn't set temperature: thermostat offline/);
    timers.advance(6000);
    expect(c.state.error).toBeNull();
  });

  it('a stale failure does not roll back a newer edit', async () => {
    let reject: (e: Error) => void = () => undefined;
    const send = vi.fn(() => new Promise<void>((_res, rej) => (reject = rej)));
    const { c, timers } = controller(send);
    c.observe(T());
    c.stepSingle(1);
    timers.advance(SETPOINT_DEBOUNCE_MS);
    c.stepSingle(1); // newer edit while the first call is in flight
    reject(new Error('boom'));
    await flush();
    expect(c.state.setpoint).toEqual({ kind: 'single', temperature: 70 });
    expect(c.state.error).toBeNull();
  });

  it('dual setpoint: sends target_temp_low and target_temp_high together, low <= high', () => {
    const { c, send, timers } = controller();
    c.observe(DUAL());
    c.stepRange('low', 1);
    c.stepRange('high', -1);
    timers.advance(SETPOINT_DEBOUNCE_MS);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ service: 'set_temperature', target_temp_low: 67, target_temp_high: 71 });

    const b = controller();
    b.c.observe({ ...DUAL(), target_temp_low: 69, target_temp_high: 71 });
    b.c.stepRange('low', 1);
    b.c.stepRange('low', 1);
    expect(b.c.state.setpoint).toEqual({ kind: 'range', low: 69, high: 71 });
    b.c.stepRange('high', -1);
    expect(b.c.state.setpoint).toEqual({ kind: 'range', low: 69, high: 71 });
  });

  it('dual setpoint in Celsius keeps 1 °C between low and high', () => {
    const { c } = controller();
    c.setUnit('°C');
    c.observe({ ...DUAL(), min_temp: 10, max_temp: 35, target_temp_low: 20, target_temp_high: 22 });
    c.stepRange('low', 1);
    expect(c.state.setpoint).toEqual({ kind: 'range', low: 21, high: 22 });
    c.stepRange('low', 1);
    expect(c.state.setpoint).toEqual({ kind: 'range', low: 21, high: 22 });
    c.stepRange('high', -1);
    expect(c.state.setpoint).toEqual({ kind: 'range', low: 21, high: 22 });
  });

  it('steppers follow the mode: single only in heat / cool, range only in heat_cool, none when off', () => {
    const { c, send, timers } = controller();
    c.observe(T({ target_temp_low: 66, target_temp_high: 74 })); // heat with stale range values
    c.stepRange('low', 1);
    expect(c.state.setpoint).toBeNull();
    c.stepSingle(1);
    expect(c.state.setpoint).toEqual({ kind: 'single', temperature: 69 });
    timers.advance(SETPOINT_DEBOUNCE_MS);
    expect(send).toHaveBeenLastCalledWith({ service: 'set_temperature', temperature: 69 });

    const r = controller();
    r.c.observe({ ...DUAL(), temperature: 68 }); // heat_cool with a stale single setpoint
    r.c.stepSingle(1);
    expect(r.c.state.setpoint).toBeNull();
    r.c.stepRange('high', 1);
    expect(r.c.state.setpoint).toEqual({ kind: 'range', low: 66, high: 73 });

    const o = controller();
    o.c.observe(T({ hvac_mode: 'off', temperature: null, setpoint_kind: 'none' }));
    expect(o.c.canStep()).toBe(false);
    o.c.stepSingle(1);
    expect(o.c.state.setpoint).toBeNull();
  });

  it('no setpoint taps while a mode change is in flight; a mode switch drops a pending setpoint of the old kind', () => {
    const { c, send, timers } = controller();
    c.observe(T());
    c.setMode('heat_cool');
    expect(c.canStep()).toBe(false);
    c.stepSingle(1);
    expect(send).toHaveBeenCalledTimes(1); // only set_hvac_mode
    c.observe(DUAL());
    expect(c.canStep()).toBe(true);

    const b = controller();
    b.c.observe(T());
    b.c.stepSingle(1);
    b.c.observe(DUAL()); // mode changed elsewhere before the debounce fired
    timers.advance(SETPOINT_DEBOUNCE_MS);
    b.timers.advance(SETPOINT_DEBOUNCE_MS);
    expect(b.c.state.setpoint).toBeNull();
    expect(b.send).not.toHaveBeenCalled();
  });

  it('after a call, the value HA reports wins even if the thermostat schedule overrode it', async () => {
    const { c, send, timers } = controller();
    c.observe(T());
    c.stepSingle(1);
    c.stepSingle(1);
    timers.advance(SETPOINT_DEBOUNCE_MS);
    expect(send).toHaveBeenCalledWith({ service: 'set_temperature', temperature: 70 });
    await flush();
    c.observe(T()); // a stale refetch with the old value keeps the optimistic one
    expect(c.shown(T())).toEqual({ kind: 'single', temperature: 70 });
    c.observe(T({ temperature: 66 })); // schedule step to 66
    expect(c.state.setpoint).toBeNull();
    expect(c.shown(T({ temperature: 66 }))).toEqual({ kind: 'single', temperature: 66 });
  });

  it('mode chips send set_hvac_mode right away (optimistic, rollback on error)', async () => {
    const { c, send } = controller();
    c.observe(T());
    c.setMode('cool');
    expect(send).toHaveBeenCalledWith({ service: 'set_hvac_mode', hvac_mode: 'cool' });
    expect(c.shownMode(T())).toBe('cool');
    c.observe(T({ hvac_mode: 'cool' }));
    expect(c.state.mode).toBeNull();
    c.setMode('dry'); // not in hvac_modes
    expect(send).toHaveBeenCalledTimes(1);

    const failing = controller(vi.fn(async () => Promise.reject(new Error('nope'))));
    failing.c.observe(T());
    failing.c.setMode('off');
    expect(failing.c.shownMode(T())).toBe('off');
    await flush();
    expect(failing.c.shownMode(T())).toBe('heat');
    expect(failing.c.state.error).toMatch(/Couldn't set mode/);
  });

  it('drops pending edits when the thermostat goes offline', () => {
    const { c, send, timers } = controller();
    c.observe(T());
    c.stepSingle(1);
    c.observe(T({ status: 'unavailable' }));
    timers.advance(SETPOINT_DEBOUNCE_MS);
    expect(send).not.toHaveBeenCalled();
    expect(c.state.setpoint).toBeNull();
  });
});

describe('Climate card', () => {
  const ctl = () => {
    const { c } = controller();
    return { controller: c, state: c.state };
  };
  const body = (data: ClimateData | null, controls = true) => {
    const k = controls ? ctl() : null;
    if (data?.thermostat) k?.controller.observe(data.thermostat);
    return renderToStaticMarkup(<ClimateBody data={data} controls={k} sensorsConfigured={4} />);
  };

  it('off with a null temperature shows Off and no stepper', () => {
    for (const over of [
      { hvac_mode: 'off', temperature: null, setpoint_kind: 'none' as const },
      { hvac_mode: 'off', temperature: null, setpoint_kind: undefined },
    ]) {
      for (const controls of [true, false]) {
        const html = body({ ...demoClimate(), thermostat: T(over), sensors: [] }, controls);
        expect(html).not.toContain('data-stepper=');
        expect(html).toMatch(/>Off</);
      }
    }
  });

  it('disables the dual stepper buttons at the minimum gap', () => {
    const t = { ...DUAL(), target_temp_low: 70, target_temp_high: 72 };
    const html = body({ ...demoClimate(), unit: '°F', thermostat: t, sensors: [] });
    expect(html).toMatch(/<button[^>]*aria-label="Raise heat setpoint"[^>]*disabled=""|<button[^>]*disabled=""[^>]*aria-label="Raise heat setpoint"/);
    expect(html).toMatch(/<button[^>]*aria-label="Lower cool setpoint"[^>]*disabled=""|<button[^>]*disabled=""[^>]*aria-label="Lower cool setpoint"/);
  });

  it('is hidden when climate_card is unset or empty', () => {
    expect(climateCardConfigured({ climateCard: null })).toBe(false);
    expect(climateCardConfigured({})).toBe(false);
    expect(climateCardConfigured({ climateCard: { thermostat: null, sensors: [] } })).toBe(false);
    expect(climateCardConfigured(demoConfig())).toBe(true);
    expect(climateEntityIds(demoConfig().climateCard)).toEqual([
      'climate.home',
      'sensor.bedroom_1_temperature',
      'sensor.bedroom_1_humidity',
      'sensor.bedroom_2_temperature',
      'sensor.bedroom_2_humidity',
      'sensor.bedroom_3_temperature',
      'sensor.bedroom_3_humidity',
      'sensor.bedroom_4_temperature',
    ]);
  });

  it('connected: current temperature, setpoint with -/+ (44 px), mode chips, subtle action, 4 sensors', () => {
    const html = body(demoClimate());
    expect(html).toContain('data-thermostat="ok"');
    expect(html).toMatch(/data-current="">69°</);
    expect(html).toMatch(/data-humidity="">.*34%<\/span>/);
    expect(html).toMatch(/data-preset="">Home</);
    expect(html).toMatch(/data-setpoint="temperature">68°</);
    expect(html).toContain('aria-label="Lower temperature"');
    expect(html).toContain('aria-label="Raise temperature"');
    expect(html).toContain('h-[44px] w-[44px]');
    expect(html.match(/role="radio"/g)).toHaveLength(4);
    expect(html).toMatch(/aria-checked="true"[^>]*><span class="truncate">Heat</);
    expect(html).toContain('data-action="idle"');
    expect(html).toContain('min-h-[44px] min-w-0 flex-1'); // mode chips
    expect(html.match(/data-sensor="ok"/g)).toHaveLength(4);
    expect(html).toContain('44%');
    expect(html).toContain('>F<'); // unit from HA
  });

  it('status only (climate_controls: false): no buttons', () => {
    const html = body({ ...demoClimate(), controls: false });
    expect(html).not.toContain('<button');
    expect(html).toMatch(/data-setpoint="temperature">68°</);
    expect(html).toContain('Heat'); // mode as text
  });

  it('dual setpoint shows two steppers', () => {
    const d = demoClimate();
    const html = body({ ...d, thermostat: { ...d.thermostat!, ...DUAL() } });
    expect(html).toContain('data-dual="true"');
    expect(html).toMatch(/data-setpoint="heat setpoint">66°</);
    expect(html).toMatch(/data-setpoint="cool setpoint">72°</);
    expect(html.match(/aria-label="(Lower|Raise) (heat|cool) setpoint"/g)).toHaveLength(4);
    expect(html).not.toContain('data-setpoint="temperature"');
  });

  it('heat / cool with stale low/high show one stepper; off shows none', () => {
    const d = demoClimate();
    for (const mode of ['heat', 'cool']) {
      const html = body({ ...d, thermostat: { ...d.thermostat!, hvac_mode: mode, target_temp_low: 66, target_temp_high: 74 } });
      expect(html, mode).toMatch(/data-setpoint="temperature">68°</);
      expect(html, mode).not.toContain('heat setpoint');
    }
    const off = body({ ...d, thermostat: { ...d.thermostat!, hvac_mode: 'off', temperature: null, setpoint_kind: 'none' } });
    expect(off).not.toContain('data-stepper');
    expect(off).toContain('>Off<');
  });

  it('preset label: going_to_sleep → "Going to sleep", none hidden; no humidity when not reported', () => {
    expect(presetLabel('going_to_sleep')).toBe('Going to sleep');
    expect(presetLabel('home')).toBe('Home');
    expect(presetLabel('vacation')).toBe('Vacation');
    expect(presetLabel('none')).toBeNull();
    expect(presetLabel(null)).toBeNull();
    const d = demoClimate();
    const html = body({ ...d, thermostat: { ...d.thermostat!, preset_mode: 'none', current_humidity: null } });
    expect(html).not.toContain('data-preset');
    expect(html).not.toContain('data-humidity');
    const sleep = body({ ...d, thermostat: { ...d.thermostat!, preset_mode: 'going_to_sleep' } });
    expect(sleep).toMatch(/data-preset="">Going to sleep</);
    expect(sleep).not.toMatch(/<button[^>]*preset/i); // read-only
  });

  it('°C thermostat with half-degree values', () => {
    const d = demoClimate();
    const html = body({ ...d, unit: '°C', thermostat: { ...d.thermostat!, current_temperature: 21.5, temperature: 20.5, step: 0.5 } });
    expect(html).toMatch(/data-current="">21.5°</);
    expect(html).toMatch(/data-setpoint="temperature">20.5°</);
    expect(html).toContain('>C<');
  });

  it('sensors only (no thermostat): just the grid', () => {
    const html = body({ ...demoClimate(), thermostat: null, controls: false });
    expect(html).not.toContain('data-thermostat');
    expect(html.match(/data-sensor=/g)).toHaveLength(4);
  });

  it('thermostat missing from HA: "Thermostat not connected yet" row; sensors "Not connected"', () => {
    const d = demoClimate();
    const html = body({
      ...d,
      controls: false,
      thermostat: { ...d.thermostat!, status: 'missing' },
      sensors: d.sensors.map((s) => ({ ...s, status: 'missing', temperature: null, humidity: s.humidity && { ...s.humidity, status: 'missing', value: null } })),
    });
    expect(html).toContain('Thermostat not connected yet');
    expect(html).not.toContain('<button');
    expect(html.match(/Not connected</g)).toHaveLength(4);
    expect(html.match(/>—</g)).toHaveLength(4);
  });

  it('thermostat unavailable: "Thermostat offline" without controls; sensor offline ≠ not connected', () => {
    const d = demoClimate();
    const html = body({
      ...d,
      controls: false,
      thermostat: { ...d.thermostat!, status: 'unavailable' },
      sensors: [
        { ...d.sensors[0]!, status: 'unavailable', temperature: null },
        { ...d.sensors[1]!, status: 'missing', temperature: null },
        d.sensors[2]!,
      ],
    });
    expect(html).toContain('Thermostat offline');
    expect(html).not.toContain('Lower temperature');
    expect(html).toContain('data-sensor="unavailable"');
    expect(html).toContain('data-sensor="missing"');
    expect(sensorView({ ...d.sensors[0]!, status: 'unavailable' })).toMatchObject({ value: '—', note: 'Offline' });
    expect(sensorView({ ...d.sensors[0]!, status: 'missing' })).toMatchObject({ value: '—', note: 'Not connected' });
    expect(sensorView(d.sensors[0]!)).toEqual({ value: '71°', note: null, dim: false, humidity: '44%' });
  });

  it('widget renders with the "Climate Control" title', () => {
    expect(renderToStaticMarkup(<ClimateWidget config={demoConfig()} />)).toContain('>Climate Control</h2>');
  });
});
