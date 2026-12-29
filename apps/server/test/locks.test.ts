import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import { DEMO_DASHBOARD_RAW, loadConfig, normalizeConfig, publicConfig } from '../src/config.js';
import { formatHomeInfoItem } from '../src/format.js';
import { DEMO_LOCK_DELAY_MS, DemoHaClient } from '../src/ha/demo.js';
import { attachLiveSocket } from '../src/ws.js';
import { mockHaWith, runtimeFor, st } from './mock-ha.js';

const base = {
  title: 'Locks',
  locks: [
    { entity_id: 'lock.front_door', label: 'Front Door' },
    { entity_id: 'lock.back_door', label: 'Back Door' },
  ],
  // A lock that is only a homeInfo tile is display-only.
  homeInfo: [{ entity_id: 'lock.shed', label: 'Shed' }],
  lights: [{ entity_id: 'light.porch', label: 'Porch' }],
};

const states = () => [
  st('lock.front_door', 'locked'),
  st('lock.back_door', 'unlocked'),
  st('lock.shed', 'locked'),
  st('light.porch', 'off'),
];

function setup(raw: Record<string, unknown> = base) {
  const ha = mockHaWith(states());
  const log = vi.fn();
  const app = createApp({ config: runtimeFor(normalizeConfig(raw)), ha, log });
  const svc = (body: Record<string, unknown>) => request(app).post('/api/ha/service').send(body);
  return { ha, log, app, svc };
}

describe('locks_controls option', () => {
  it('defaults to true and can be turned off (option or LOCKS_CONTROLS env)', () => {
    expect(normalizeConfig(base).locks_controls).toBe(true);
    expect(normalizeConfig({ ...base, locks_controls: null }).locks_controls).toBe(true);
    expect(normalizeConfig({ ...base, locks_controls: false }).locks_controls).toBe(false);
    const rc = loadConfig({ env: { DEMO: '1', LOCKS_CONTROLS: 'false' }, fileExists: () => false });
    expect(rc.dashboard.locks_controls).toBe(false);
  });

  it('is exposed to the UI as locksControls (false when no locks are configured)', () => {
    const rc = runtimeFor(normalizeConfig(base));
    expect(publicConfig(rc).locksControls).toBe(true);
    expect(publicConfig(runtimeFor(normalizeConfig({ ...base, locks_controls: false }))).locksControls).toBe(false);
    expect(publicConfig(runtimeFor(normalizeConfig({ ...base, locks: [] }))).locksControls).toBe(false);
  });

  it('demo config ships three generic locks', () => {
    expect(normalizeConfig(DEMO_DASHBOARD_RAW).locks.map((l) => l.label)).toEqual(['Front Door', 'Back Door', 'Garage Door']);
  });
});

describe('lock service allowlist', () => {
  it('lock.lock is a single call for a configured lock', async () => {
    const { ha, svc } = setup();
    await svc({ domain: 'lock', service: 'lock', entityId: 'lock.back_door' }).expect(200);
    expect(ha.callService).toHaveBeenCalledWith('lock', 'lock', { entity_id: 'lock.back_door' });
  });

  it('lock.unlock requires confirm: true in the body', async () => {
    const { ha, svc, log } = setup();
    const res = await svc({ domain: 'lock', service: 'unlock', entityId: 'lock.front_door' }).expect(403);
    expect(res.body.error).toMatch(/confirm/);
    await svc({ domain: 'lock', service: 'unlock', entityId: 'lock.front_door', confirm: 'true' }).expect(403);
    await svc({ domain: 'lock', service: 'unlock', entityId: 'lock.front_door', confirm: 1 }).expect(403);
    // confirm inside data doesn't count (and is never forwarded)
    await svc({ domain: 'lock', service: 'unlock', entityId: 'lock.front_door', data: { confirm: true } }).expect(403);
    expect(ha.callService).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(4);
    expect(log.mock.calls[0]![0]).toMatch(/\[security\] service call rejected \(403\): lock\.unlock/);

    await svc({ domain: 'lock', service: 'unlock', entityId: 'lock.front_door', confirm: true }).expect(200);
    expect(ha.callService).toHaveBeenCalledWith('lock', 'unlock', { entity_id: 'lock.front_door' });
  });

  it.each([
    ['lock', 'open', 'lock.front_door', 'lock.open is not allowlisted'],
    ['lock', 'unlock', 'lock.shed', 'homeInfo-only lock'],
    ['lock', 'lock', 'lock.shed', 'homeInfo-only lock'],
    ['lock', 'lock', 'lock.garage_side', 'unconfigured lock'],
    ['lock', 'lock', 'light.porch', 'domain mismatch'],
    ['light', 'turn_on', 'lock.front_door', 'domain mismatch'],
    ['homeassistant', 'turn_on', 'lock.front_door', 'unsafe domain'],
  ])('rejects %s.%s on %s (%s) and logs it', async (domain, service, entityId) => {
    const { ha, svc, log } = setup();
    await svc({ domain, service, entityId, confirm: true }).expect(403);
    expect(ha.callService).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('[security] service call rejected'));
  });

  it('rejects mixed batches that include an unconfigured lock', async () => {
    const { ha, svc } = setup();
    await svc({ domain: 'lock', service: 'lock', entityId: ['lock.front_door', 'lock.shed'] }).expect(403);
    expect(ha.callService).not.toHaveBeenCalled();
  });

  describe('with locks_controls: false', () => {
    it.each([
      ['lock', {}],
      ['unlock', { confirm: true }],
    ])('rejects lock.%s for every configured lock', async (service, extra) => {
      const { ha, svc, log } = setup({ ...base, locks_controls: false });
      for (const entityId of ['lock.front_door', 'lock.back_door']) {
        const res = await svc({ domain: 'lock', service, entityId, ...extra }).expect(403);
        expect(res.body.error).toMatch(/locks_controls/);
      }
      expect(ha.callService).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledTimes(2);
    });

    it('still allows other configured controls', async () => {
      const { ha, svc } = setup({ ...base, locks_controls: false });
      await svc({ domain: 'light', service: 'turn_on', entityId: 'light.porch' }).expect(200);
      expect(ha.callService).toHaveBeenCalledTimes(1);
    });
  });
});

describe('lock tile states', () => {
  const cfg = { entity_id: 'lock.front_door', label: 'Front Door' };
  it.each([
    ['locked', 'Locked', false],
    ['unlocked', 'Unlocked', true],
    ['jammed', 'Jammed', true],
    ['locking', 'Locking', true],
    ['unavailable', 'Unavailable', true],
    ['unknown', 'Unavailable', true],
  ])('%s → %s', (state, display, attention) => {
    expect(formatHomeInfoItem(cfg, st('lock.front_door', state))).toMatchObject({ state, display, attention });
  });
  it('a missing entity is unavailable', () => {
    expect(formatHomeInfoItem(cfg, null)).toMatchObject({ state: 'unavailable', display: 'Unavailable' });
  });
});

describe('demo locks', () => {
  it('seed locked / unlocked / unavailable and go through a transitional state', async () => {
    vi.useFakeTimers();
    try {
      // The demo config is status-only; turn lock controls on for this test.
      const d = normalizeConfig({ ...DEMO_DASHBOARD_RAW, locks_controls: true });
      const ha = new DemoHaClient(d);
      const app = createApp({ config: { ...runtimeFor(d), demo: true }, ha, log: () => undefined });
      const home = await request(app).get('/api/home-info').expect(200);
      expect(home.body.locks.map((l: { state: string }) => l.state)).toEqual(['locked', 'unlocked', 'unavailable']);
      await request(app).post('/api/ha/service').send({ domain: 'lock', service: 'lock', entityId: 'lock.back_door' }).expect(200);
      expect((await ha.getState('lock.back_door'))!.state).toBe('locking');
      vi.advanceTimersByTime(DEMO_LOCK_DELAY_MS);
      expect((await ha.getState('lock.back_door'))!.state).toBe('locked');
      // an unavailable lock doesn't change
      await request(app).post('/api/ha/service').send({ domain: 'lock', service: 'lock', entityId: 'lock.garage_door' }).expect(200);
      expect((await ha.getState('lock.garage_door'))!.state).toBe('unavailable');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('/ws offers no service path', () => {
  let server: http.Server;
  let live: ReturnType<typeof attachLiveSocket>;
  let ha: ReturnType<typeof mockHaWith>;

  beforeEach(async () => {
    ha = mockHaWith([...states(), st('media_player.tv', 'playing', { entity_picture: '/api/media_player_proxy/x?token=abc' })]);
    const config = runtimeFor(normalizeConfig({ ...base, media_players: ['media_player.tv'] }));
    server = http.createServer(createApp({ config, ha, log: () => undefined }));
    live = attachLiveSocket(server, config, ha);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  });
  afterEach(async () => {
    live.close();
    await new Promise((r) => server.close(r));
  });

  it('ignores call_service-style messages and strips entity_picture from streamed states', async () => {
    const { port } = server.address() as AddressInfo;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const msgs: Array<Record<string, unknown>> = [];
    await new Promise<void>((resolve, reject) => {
      ws.on('error', reject);
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        msgs.push(msg);
        if (msg.type === 'snapshot') {
          for (const m of [
            { type: 'call_service', domain: 'lock', service: 'unlock', service_data: { entity_id: 'lock.front_door' } },
            { domain: 'lock', service: 'unlock', entityId: 'lock.front_door', confirm: true },
          ]) {
            ws.send(JSON.stringify(m));
          }
          ws.send('ping');
        }
        if (msg.type === 'pong') resolve();
      });
    });
    ws.close();
    expect(ha.callService).not.toHaveBeenCalled();
    const snap = msgs[0] as { states: Record<string, { attributes: Record<string, unknown> }> };
    expect(snap.states['media_player.tv']!.attributes).not.toHaveProperty('entity_picture');
    expect(JSON.stringify(msgs)).not.toContain('token=abc');
  });
});
