import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { Broadcaster } from '../src/broadcast.js';
import { normalizeConfig } from '../src/config.js';
import { DemoHaClient } from '../src/ha/demo.js';
import { evaluatePackage, PackageMonitor } from '../src/package.js';
import { SettingsStore } from '../src/settings/store.js';
import { mockHaWith, runtimeFor, st } from './mock-ha.js';

const monitors: PackageMonitor[] = [];
afterEach(() => {
  for (const m of monitors.splice(0)) m.stop();
});

async function setup(id: string, initial = 'on') {
  const states = [ { ...st(id, initial), last_changed: new Date(Date.now() - 60_000).toISOString() } ];
  const ha = mockHaWith(states);
  const dashboard = normalizeConfig({
    package_entity: id,
    package_alert_hours: 1,
    package_event_types: ['package_detected'],
  });
  const store = new SettingsStore({ path: null });
  const broadcaster = new Broadcaster();
  const published: unknown[] = [];
  broadcaster.subscribe((m) => published.push(m));
  const mon = new PackageMonitor({
    config: dashboard.package,
    ha,
    store,
    log: () => undefined,
    onChange: (s) => broadcaster.publish({ type: 'package', ...s }),
  });
  monitors.push(mon);
  await mon.start();
  const app = createApp({
    config: runtimeFor(dashboard),
    ha,
    log: () => undefined,
    broadcaster,
    settingsStore: store,
    packages: mon,
  });
  let offset = 0;
  const change = (value: string) => {
    offset += 1000;
    states[0] = { ...st(id, value), last_changed: new Date(Date.now() + offset).toISOString() };
    ha.emit(id, states[0]!);
  };
  return { ha, dashboard, store, app, mon, published, change, states };
}

describe.each(['input_boolean', 'switch'])('HA-owned package flag (%s)', (domain) => {
  const id = domain + '.package_waiting';

  it('accepts the entity and shows the pill only while it is on', async () => {
    const t = await setup(id, 'off');
    expect(t.dashboard.package.entity).toBe(id);
    expect(t.mon.status().active).toBe(false);

    t.change('on');
    expect(t.mon.status().active).toBe(true);
    expect((await request(t.app).get('/api/package').expect(200)).body.active).toBe(true);
    expect(t.published).toContainEqual(expect.objectContaining({ type: 'package', active: true }));

    t.change('off');
    expect(t.mon.status().active).toBe(false);
    expect(t.published).toContainEqual(expect.objectContaining({ type: 'package', active: false }));
    expect((await request(t.app).get('/api/package').expect(200)).body.active).toBe(false);

    for (const value of ['unknown', 'unavailable', '', 'true']) {
      t.change(value);
      expect(t.mon.status().active).toBe(false);
    }
  });

  it('follows HA even when old local dismissals or expiry settings exist', () => {
    const now = Date.parse('2026-06-10T12:00:00Z');
    const state = { ...st(id, 'on'), last_changed: '2026-06-01T12:00:00Z' };
    const markers = { dismissedAt: '2026-06-09T12:00:00Z', expiredAt: '2026-06-09T12:00:00Z' };
    expect(evaluatePackage(state, { alertHours: 1, eventTypes: ['package_detected'] }, markers, now)).toMatchObject({
      active: true,
      expired: false,
    });
  });

  it('POST dismiss turns off only the configured entity and hides the pill', async () => {
    const t = await setup(id);
    (t.ha.callService as any).mockImplementation(async (d: string, s: string) => {
      if (d === domain && s === 'turn_off') t.change('off');
      return {};
    });
    const res = await request(t.app)
      .post('/api/package/dismiss')
      .send({ entity_id: domain + '.something_else' })
      .expect(200);
    expect(t.ha.callService).toHaveBeenCalledTimes(1);
    expect(t.ha.callService).toHaveBeenCalledWith(domain, 'turn_off', { entity_id: id });
    expect(res.body.active).toBe(false);
    expect(t.store.packageMarkers().dismissedAt).toBeNull();
    expect(t.published).toContainEqual(expect.objectContaining({ type: 'package', active: false }));

    t.change('on');
    expect(t.mon.status().active).toBe(true);
  });

  it('keeps the pill until the state actually changes to off', async () => {
    const t = await setup(id);
    const res = await request(t.app).post('/api/package/dismiss').expect(200);
    expect(t.ha.callService).toHaveBeenCalledWith(domain, 'turn_off', { entity_id: id });
    expect(res.body.active).toBe(true);
    t.change('off');
    expect(t.mon.status().active).toBe(false);
    expect(JSON.stringify(t.published)).not.toContain('turn_off');
  });

  it('returns 502 and keeps the pill when Home Assistant fails; a retry works', async () => {
    const t = await setup(id);
    t.ha.callService.mockRejectedValueOnce(new Error('private upstream detail'));
    const res = await request(t.app).post('/api/package/dismiss').expect(502);
    expect(JSON.stringify(res.body)).not.toContain('private upstream detail');
    expect(t.mon.status().active).toBe(true);

    (t.ha.callService as any).mockImplementationOnce(async () => {
      t.change('off');
      return {};
    });
    const retry = await request(t.app).put('/api/package/dismiss').expect(200);
    expect(retry.body.active).toBe(false);
  });

  it('combines simultaneous dismissals into one service call', async () => {
    const t = await setup(id);
    await Promise.all([t.mon.requestDismiss(), t.mon.requestDismiss()]);
    expect(t.ha.callService).toHaveBeenCalledTimes(1);
  });
});

describe('binary_sensor package dismissal', () => {
  it('dismisses locally until the state changes again, without calling HA', async () => {
    const t = await setup('binary_sensor.package');
    const res = await request(t.app).post('/api/package/dismiss').expect(200);
    expect(res.body.active).toBe(false);
    expect(t.ha.callService).not.toHaveBeenCalled();
    expect(t.store.packageMarkers().dismissedAt).not.toBeNull();
    expect((await t.mon.refresh()).active).toBe(false);

    t.change('off');
    expect(t.mon.status().active).toBe(false);
    t.change('on');
    expect(t.mon.status().active).toBe(true);
  });
});

describe('package configuration', () => {
  it('rejects unsupported domains', () => {
    expect(() => normalizeConfig({ package_entity: 'light.kitchen' })).toThrow();
  });

  it('POST dismiss is 404 without a package entity', async () => {
    const ha = mockHaWith([]);
    const app = createApp({ config: runtimeFor(normalizeConfig({})), ha, log: () => undefined });
    await request(app).post('/api/package/dismiss').expect(404);
    expect(ha.callService).not.toHaveBeenCalled();
  });

  it('demo uses an input_boolean that turns off on dismiss', async () => {
    const { loadConfig } = await import('../src/config.js');
    const config = loadConfig({ env: { DEMO: '1' } } as any);
    expect(config.dashboard.package.entity).toBe('input_boolean.package_waiting');
    const ha = new DemoHaClient(config.dashboard);
    const mon = new PackageMonitor({ config: config.dashboard.package, ha, store: new SettingsStore({ path: null }) });
    monitors.push(mon);
    await mon.start();
    expect(mon.status().active).toBe(true);
    expect((await mon.requestDismiss()).active).toBe(false);
    expect((await ha.getState('input_boolean.package_waiting'))?.state).toBe('off');
    await ha.close();
  });
});
