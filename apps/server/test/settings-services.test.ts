import { describe, expect, it, vi } from 'vitest';
import { normalizeConfig } from '../src/config.js';
import { ScreenActions } from '../src/settings/actions.js';
import {
  brightnessCall,
  parseServiceString,
  scaleBrightness,
  supervisorPath,
  triggerCall,
} from '../src/settings/services.js';

describe('service string parsing', () => {
  it('maps entity domains to their service', () => {
    expect(parseServiceString('button.kitchen_screen_off')).toEqual({
      kind: 'entity',
      domain: 'button',
      service: 'press',
      entityId: 'button.kitchen_screen_off',
    });
    expect(parseServiceString('switch.kitchen_screen')).toMatchObject({ domain: 'switch', service: 'turn_on' });
    expect(parseServiceString('number.kitchen_brightness')).toMatchObject({ domain: 'number', service: 'set_value' });
  });

  it('treats anything else as domain.service', () => {
    const t = parseServiceString('rest_command.kitchen_brightness')!;
    expect(t).toEqual({ kind: 'service', domain: 'rest_command', service: 'kitchen_brightness' });
    expect(supervisorPath(t)).toBe('/core/api/services/rest_command/kitchen_brightness');
    expect(parseServiceString('  script.hallway_screen_on ')).toMatchObject({ domain: 'script', service: 'hallway_screen_on' });
  });

  it('rejects invalid strings', () => {
    for (const bad of ['', 'rest_command', 'Rest_Command.x', 'rest_command.kitchen-brightness', 'a.b.c', 'http://x/y', 42, null]) {
      expect(parseServiceString(bad), String(bad)).toBeNull();
    }
  });

  it('scales brightness by brightness_max and clamps', () => {
    expect(scaleBrightness(50, 100)).toBe(50);
    expect(scaleBrightness(50, 255)).toBe(128);
    expect(scaleBrightness(100, 255)).toBe(255);
    expect(scaleBrightness(140, 255)).toBe(255);
    expect(scaleBrightness(-5, 100)).toBe(0);
  });

  it('sends the value under brightness_key (default "value")', () => {
    const rc = parseServiceString('rest_command.kitchen_brightness')!;
    expect(brightnessCall(rc, 40)).toEqual({ domain: 'rest_command', service: 'kitchen_brightness', data: { value: 40 } });
    expect(brightnessCall(rc, 40, 'level', 255).data).toEqual({ level: 102 });
  });

  it('number.* gets { entity_id, value } with the scaled value', () => {
    const n = parseServiceString('number.kitchen_brightness')!;
    expect(brightnessCall(n, 50, 'ignored', 255)).toEqual({
      domain: 'number',
      service: 'set_value',
      data: { entity_id: 'number.kitchen_brightness', value: 128 },
    });
  });

  it('button.* triggers press with the entity id', () => {
    expect(triggerCall(parseServiceString('button.kitchen_screen_on')!)).toEqual({
      domain: 'button',
      service: 'press',
      data: { entity_id: 'button.kitchen_screen_on' },
    });
    expect(triggerCall(parseServiceString('rest_command.kitchen_screen_on')!)).toEqual({
      domain: 'rest_command',
      service: 'kitchen_screen_on',
      data: {},
    });
  });
});

describe('screens config', () => {
  const raw = {
    screens: [
      {
        id: 'kitchen',
        label: 'Kitchen',
        brightness_service: 'rest_command.kitchen_brightness',
        screen_on_service: 'rest_command.kitchen_screen_on',
        screen_off_service: 'not a service',
        status_entity: 'sensor.kitchen_tablet_brightness',
      },
      { id: 'Hallway-2', label: 'Hallway', brightness_service: 'number.hallway_brightness', brightness_max: 255 },
    ],
  };

  it('parses screens, defaults brightness_key to "value" and adds the implicit default screen', () => {
    const c = normalizeConfig(raw);
    expect(c.screens.map((s) => s.id)).toEqual(['kitchen', 'Hallway-2', 'default']);
    const k = c.screens[0]!;
    expect(k.brightnessKey).toBe('value');
    expect(k.brightnessMax).toBe(100);
    expect(k.brightness).toMatchObject({ domain: 'rest_command', service: 'kitchen_brightness' });
    expect(k.statusEntity).toBe('sensor.kitchen_tablet_brightness');
    expect(c.screens[1]!.brightnessMax).toBe(255);
    expect(c.screens[2]).toMatchObject({ id: 'default', brightness: null, screenOn: null, screenOff: null });
  });

  it('warns about invalid service strings and treats them as unconfigured', () => {
    const c = normalizeConfig(raw);
    expect(c.screens[0]!.screenOff).toBeNull();
    expect(c.warnings.join('\n')).toMatch(/screens\[0\] \(kitchen\)\.screen_off_service/);
  });

  it('keeps a configured "default" screen instead of adding one', () => {
    const c = normalizeConfig({ screens: [{ id: 'default', label: 'Living room' }] });
    expect(c.screens).toHaveLength(1);
    expect(c.screens[0]!.label).toBe('Living room');
  });

  it('rejects bad ids, missing labels and duplicates', () => {
    expect(() => normalizeConfig({ screens: [{ id: 'has space', label: 'X' }] })).toThrow(/screens\.0\.id/);
    expect(() => normalizeConfig({ screens: [{ id: 'x'.repeat(41), label: 'X' }] })).toThrow(/screens/);
    expect(() => normalizeConfig({ screens: [{ id: 'kitchen' }] })).toThrow(/label/);
    expect(() => normalizeConfig({ screens: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] })).toThrow(/duplicate/);
    expect(() => normalizeConfig({ screens: [{ id: 'a', label: 'A', brightness_max: 300 }] })).toThrow(/brightness_max/);
  });

  it('streams status_entity read-only (not in the service allowlist)', async () => {
    const { configuredEntities, liveEntityFilter } = await import('../src/config.js');
    const c = normalizeConfig(raw);
    expect(configuredEntities(c).has('sensor.kitchen_tablet_brightness')).toBe(false);
    expect(liveEntityFilter(c)('sensor.kitchen_tablet_brightness')).toBe(true);
  });
});

describe('ScreenActions', () => {
  const screen = normalizeConfig({
    screens: [
      {
        id: 'kitchen',
        label: 'Kitchen',
        brightness_service: 'rest_command.kitchen_brightness',
        screen_on_service: 'rest_command.kitchen_screen_on',
        screen_off_service: 'rest_command.kitchen_screen_off',
      },
    ],
  }).screens[0]!;

  it('morning-on calls screen_on first, then sets the brightness', async () => {
    const calls: string[] = [];
    const ha = { callService: vi.fn(async (d: string, s: string, data: Record<string, unknown>) => calls.push(`${d}.${s} ${JSON.stringify(data)}`)) };
    await new ScreenActions({ ha, demo: false, log: () => undefined }).screenOn(screen, 70);
    expect(calls).toEqual(['rest_command.kitchen_screen_on {}', 'rest_command.kitchen_brightness {"value":70}']);
  });

  it('the 10 s test does off, waits, then the on sequence', async () => {
    const calls: string[] = [];
    const ha = { callService: vi.fn(async (_d: string, s: string) => void calls.push(s)) };
    const sleep = vi.fn(async (ms: number) => void calls.push(`sleep ${ms}`));
    await new ScreenActions({ ha, demo: false, log: () => undefined, sleep }).screenCycle(screen, 100);
    expect(calls).toEqual(['kitchen_screen_off', 'sleep 10000', 'kitchen_screen_on', 'kitchen_brightness']);
  });

  it('demo mode only logs', async () => {
    const ha = { callService: vi.fn(async () => ({})) };
    const log = vi.fn();
    await new ScreenActions({ ha, demo: true, log }).screenOn(screen, 100);
    expect(ha.callService).not.toHaveBeenCalled();
    expect(log.mock.calls.map((c) => c[0]).join('\n')).toMatch(/\(demo\) kitchen: screen on/);
  });

  it('logs never contain service data', async () => {
    const log = vi.fn();
    await new ScreenActions({ ha: { callService: async () => ({}) }, demo: false, log }).setBrightness(screen, 55);
    expect(log.mock.calls.join('\n')).not.toMatch(/rest_command/);
  });
});
