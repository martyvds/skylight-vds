import { describe, expect, it, vi } from 'vitest';
import { evaluatePackage, PackageMonitor } from '../src/package.js';
import { SettingsStore } from '../src/settings/store.js';
import { mockHaWith, st } from './mock-ha.js';

const NOW = Date.parse('2026-06-01T12:00:00Z');
const cfg = { alertHours: 4, eventTypes: [] as string[] };
const none = { dismissedAt: null, expiredAt: null };
const ev = (state: string, attrs: Record<string, unknown> = { event_type: 'package_detected' }) =>
  st('event.front_door_package', state, attrs);

describe('evaluatePackage (event.*)', () => {
  it('a recent valid timestamp is active', () => {
    const r = evaluatePackage(ev('2026-06-01T11:00:00.000+00:00'), cfg, none, NOW);
    expect(r).toMatchObject({ active: true, expired: false, eventType: 'package_detected' });
    expect(r.detectedAt).toBe(Date.parse('2026-06-01T11:00:00Z'));
  });

  it('unknown, unavailable and invalid states are inactive', () => {
    for (const s of ['unknown', 'unavailable', '', 'on', 'yesterday', '2026-13-45T99:00:00Z']) {
      expect(evaluatePackage(ev(s), cfg, none, NOW).active, s).toBe(false);
    }
    expect(evaluatePackage(null, cfg, none, NOW).active).toBe(false);
  });

  it('alert hours 0 keeps an old detection until it is dismissed', () => {
    const old = ev('2026-05-01T11:00:00Z');
    expect(evaluatePackage(old, { ...cfg, alertHours: 0 }, none, NOW)).toMatchObject({ active: true, expired: false });
    expect(evaluatePackage(old, { ...cfg, alertHours: 0 }, { dismissedAt: '2026-05-02T00:00:00Z', expiredAt: null }, NOW).active).toBe(false);
  });

  it('expires after package_alert_hours', () => {
    const r = evaluatePackage(ev('2026-06-01T07:59:00Z'), cfg, none, NOW);
    expect(r).toMatchObject({ active: false, expired: true });
    expect(evaluatePackage(ev('2026-06-01T08:01:00Z'), cfg, none, NOW).active).toBe(true);
    expect(evaluatePackage(ev('2026-06-01T08:01:00Z'), { ...cfg, alertHours: 1 }, none, NOW).active).toBe(false);
  });

  it('stays inactive once expired or dismissed; a newer detection reactivates', () => {
    const at = '2026-06-01T11:00:00.000Z';
    expect(evaluatePackage(ev(at), cfg, { dismissedAt: '2026-06-01T11:30:00Z', expiredAt: null }, NOW).active).toBe(false);
    expect(evaluatePackage(ev(at), cfg, { dismissedAt: null, expiredAt: at }, NOW).active).toBe(false);
    expect(evaluatePackage(ev('2026-06-01T11:45:00Z'), cfg, { dismissedAt: '2026-06-01T11:30:00Z', expiredAt: null }, NOW).active).toBe(true);
  });

  it('filters on package_event_types when set', () => {
    const at = '2026-06-01T11:00:00Z';
    const types = { ...cfg, eventTypes: ['package_detected'] };
    expect(evaluatePackage(ev(at), types, none, NOW).active).toBe(true);
    expect(evaluatePackage(ev(at, { event_type: 'person_detected' }), types, none, NOW).active).toBe(false);
    expect(evaluatePackage(ev(at, {}), types, none, NOW).active).toBe(false);
    expect(evaluatePackage(ev(at, { event_type: 'person_detected' }), cfg, none, NOW).active).toBe(true);
  });
});

describe('evaluatePackage (binary_sensor.*)', () => {
  const bs = (state: string, last_changed = '2026-06-01T11:00:00Z') => ({
    ...st('binary_sensor.package', state),
    last_changed,
  });
  it('is active while on', () => {
    expect(evaluatePackage(bs('on'), cfg, none, NOW).active).toBe(true);
    expect(evaluatePackage(bs('off'), cfg, none, NOW).active).toBe(false);
    expect(evaluatePackage(bs('unavailable'), cfg, none, NOW).active).toBe(false);
  });
  it('a dismissal hides it until it turns on again', () => {
    const d = { dismissedAt: '2026-06-01T11:10:00Z', expiredAt: null };
    expect(evaluatePackage(bs('on'), cfg, d, NOW).active).toBe(false);
    expect(evaluatePackage(bs('on', '2026-06-01T11:20:00Z'), cfg, d, NOW).active).toBe(true);
  });
});

describe('PackageMonitor', () => {
  it('persists lastSeen, marks expiry, dismisses, and notifies on change', async () => {
    let now = NOW;
    const states = [ev('2026-06-01T11:00:00.000Z')];
    const ha = mockHaWith(states);
    const store = new SettingsStore({ path: null });
    const onChange = vi.fn();
    const mon = new PackageMonitor({
      config: { entity: 'event.front_door_package', alertHours: 4, eventTypes: [] },
      ha,
      store,
      now: () => now,
      onChange,
    });
    expect((await mon.refresh()).active).toBe(true);
    expect(store.packageMarkers().lastSeen).toBe('2026-06-01T11:00:00.000Z');
    expect(onChange).toHaveBeenCalledTimes(1);

    // Live event: a new detection
    ha.emit('event.front_door_package', ev('2026-06-01T11:50:00.000Z'));
    await mon.start();
    mon.stop();

    now = Date.parse('2026-06-01T16:00:00Z');
    expect(mon.update().active).toBe(false);
    expect(store.packageMarkers().expiredAt).toBe('2026-06-01T11:00:00.000Z');
    // Back in time (clock fix) must not reflash an expired detection.
    now = NOW;
    expect(mon.update().active).toBe(false);

    states[0] = ev('2026-06-01T11:59:00.000Z');
    expect((await mon.refresh()).active).toBe(true);
    expect(mon.dismiss().active).toBe(false);
    expect(store.packageMarkers().dismissedAt).toBe(new Date(NOW).toISOString());
  });

  it('unconfigured: never active', async () => {
    const mon = new PackageMonitor({
      config: { entity: null, alertHours: 4, eventTypes: [] },
      ha: mockHaWith([]),
      store: new SettingsStore({ path: null }),
    });
    expect(await mon.refresh()).toEqual({ configured: false, active: false, detectedAt: null, eventType: null });
  });
});
