import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import {
  configuredEntities,
  ConfigError,
  DEMO_DASHBOARD_RAW,
  liveEntityFilter,
  normalizeConfig,
  printerEntities,
  publicConfig,
} from '../src/config.js';
import { DemoHaClient } from '../src/ha/demo.js';
import { mockHaWith, runtimeFor, st } from './mock-ha.js';

const PRINTER = {
  label: 'Printer 1',
  status_entity: 'sensor.printer_1_print_status',
  progress_entity: 'sensor.printer_1_print_progress',
  remaining_entity: 'sensor.printer_1_remaining_time',
  task_entity: 'sensor.printer_1_task_name',
  online_entity: 'binary_sensor.printer_1_online',
  error_entity: 'binary_sensor.printer_1_print_error',
  image_entity: 'image.printer_1_cover_image',
};

describe('printers config', () => {
  it('defaults to an empty list (null and missing too)', () => {
    expect(normalizeConfig({}).printers).toEqual([]);
    expect(normalizeConfig({ printers: null }).printers).toEqual([]);
    expect(publicConfig(runtimeFor(normalizeConfig({}))).printers).toEqual([]);
  });

  it('normalizes items: optional entities become null, blanks too', () => {
    const d = normalizeConfig({
      printers: [PRINTER, { label: ' Printer 2 ', status_entity: 'sensor.printer_2_print_status', task_entity: '' }],
    });
    expect(d.printers[0]).toEqual(PRINTER);
    expect(d.printers[1]).toEqual({
      label: 'Printer 2',
      status_entity: 'sensor.printer_2_print_status',
      progress_entity: null,
      remaining_entity: null,
      task_entity: null,
      online_entity: null,
      error_entity: null,
      image_entity: null,
    });
  });

  it('requires a label and checks entity domains', () => {
    expect(() => normalizeConfig({ printers: [{ status_entity: 'sensor.x' }] })).toThrow(ConfigError);
    expect(() => normalizeConfig({ printers: [{ label: '' }] })).toThrow(ConfigError);
    expect(() => normalizeConfig({ printers: [{ label: 'P', online_entity: 'sensor.x' }] })).toThrow(/binary_sensor/);
    expect(() => normalizeConfig({ printers: [{ label: 'P', status_entity: 'binary_sensor.x' }] })).toThrow(ConfigError);
    expect(() => normalizeConfig({ printers: [{ label: 'P', image_entity: 'sensor.x' }] })).toThrow(ConfigError);
    expect(normalizeConfig({ printers: [{ label: 'P', image_entity: 'camera.printer_1' }] }).printers[0]!.image_entity).toBe(
      'camera.printer_1',
    );
  });

  it('streams every printer entity over /ws but keeps them out of the service allowlist', () => {
    const d = normalizeConfig({ printers: [PRINTER] });
    const ids = Object.entries(PRINTER)
      .filter(([k]) => k !== 'label')
      .map(([, v]) => v);
    expect(printerEntities(d)).toEqual(ids);
    const live = liveEntityFilter(d);
    for (const id of ids) {
      expect(live(id), id).toBe(true);
      expect(configuredEntities(d).has(id), id).toBe(false);
    }
  });

  it('the built-in demo config has two generic printers', () => {
    const d = normalizeConfig(DEMO_DASHBOARD_RAW);
    expect(d.printers.map((p) => p.label)).toEqual(['Printer 1', 'Printer 2']);
    expect(d.telemetry_sensors).toEqual([]);
    expect(d.locks_controls).toBe(false);
    expect(d.covers.map((c) => c.label)).toEqual(['Main Garage', 'Small Garage']);
    expect(d.homeInfoTitle).toBe('Security');
  });
});

describe('home_info_title', () => {
  it('defaults to Security; blank falls back; custom titles are trimmed', () => {
    expect(normalizeConfig({}).homeInfoTitle).toBe('Security');
    expect(normalizeConfig({ home_info_title: '' }).homeInfoTitle).toBe('Security');
    expect(normalizeConfig({ home_info_title: '   ' }).homeInfoTitle).toBe('Security');
    expect(normalizeConfig({ home_info_title: null }).homeInfoTitle).toBe('Security');
    expect(normalizeConfig({ home_info_title: ' House ' }).homeInfoTitle).toBe('House');
    expect(publicConfig(runtimeFor(normalizeConfig({ home_info_title: 'House' }))).home_info_title).toBe('House');
  });
});

describe('GET /api/printers', () => {
  const states = [
    st('sensor.printer_1_print_status', 'running'),
    st('sensor.printer_1_print_progress', '47'),
    st('sensor.printer_1_remaining_time', '83'),
    st('sensor.printer_1_task_name', 'desk_organizer_v2.3mf'),
    st('binary_sensor.printer_1_online', 'on'),
    st('binary_sensor.printer_1_print_error', 'off'),
    st('image.printer_1_cover_image', '2026-01-01T00:00:00', {
      entity_picture: '/api/image_proxy/image.printer_1_cover_image?token=secret-token-value',
    }),
  ];
  const app = (printers: unknown[], s = states, log: (m: string) => void = () => undefined) => {
    const ha = mockHaWith(s);
    return { ha, app: createApp({ config: runtimeFor(normalizeConfig({ printers })), ha, log }) };
  };

  it('returns raw states per printer and an image version token (never the picture URL)', async () => {
    const { app: a } = app([PRINTER, { label: 'Printer 2' }]);
    const res = await request(a).get('/api/printers').expect(200);
    expect(res.body.printers[0]).toMatchObject({
      index: 0,
      label: 'Printer 1',
      status: 'running',
      progress: '47',
      remaining: '83',
      task: 'desk_organizer_v2.3mf',
      online: 'on',
      error: 'off',
    });
    expect(res.body.printers[0].image).toMatch(/^[0-9a-f]{12}$/);
    expect(res.body.printers[1]).toEqual({
      index: 1,
      label: 'Printer 2',
      status: null,
      progress: null,
      remaining: null,
      task: null,
      online: null,
      error: null,
      image: null,
    });
    expect(JSON.stringify(res.body)).not.toContain('secret-token-value');
    expect(JSON.stringify(res.body)).not.toContain('image_proxy');
  });

  it('empty config: empty list', async () => {
    const res = await request(app([]).app).get('/api/printers').expect(200);
    expect(res.body.printers).toEqual([]);
  });

  it('image.* thumbnail goes through the entity_picture proxy', async () => {
    const { app: a, ha } = app([PRINTER]);
    const res = await request(a).get('/api/printers/0/image').expect(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(ha.getEntityPicture).toHaveBeenCalledWith('/api/image_proxy/image.printer_1_cover_image?token=secret-token-value');
  });

  it('camera.* thumbnail is a snapshot', async () => {
    const { app: a, ha } = app([{ label: 'P', image_entity: 'camera.printer_1' }], [st('camera.printer_1', 'idle')]);
    const res = await request(a).get('/api/printers/0/image').expect(200);
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(ha.getCameraSnapshot).toHaveBeenCalledWith('camera.printer_1');
  });

  it('404 without an image entity, an unknown index, or no entity_picture', async () => {
    const { app: a } = app([PRINTER, { label: 'Printer 2' }], [st('image.printer_1_cover_image', 'x')]);
    await request(a).get('/api/printers/1/image').expect(404);
    await request(a).get('/api/printers/5/image').expect(404);
    await request(a).get('/api/printers/-1/image').expect(404);
    await request(a).get('/api/printers/abc/image').expect(404);
    await request(a).get('/api/printers/0/image').expect(404);
  });

  it('refuses non-raster images (SVG)', async () => {
    const logs: string[] = [];
    const { app: a, ha } = app([PRINTER], states, (m) => logs.push(m));
    ha.getEntityPicture.mockResolvedValueOnce({ contentType: 'image/svg+xml', body: Buffer.from('<svg/>') });
    await request(a).get('/api/printers/0/image').expect(415);
    expect(logs.join('\n')).toMatch(/printer image refused/);
  });

  it('printer entities are not callable through the service proxy', async () => {
    const { app: a } = app([{ label: 'P', image_entity: 'camera.printer_1' }]);
    await request(a)
      .post('/api/ha/service')
      .send({ domain: 'camera', service: 'turn_on', entityId: 'camera.printer_1' })
      .expect(403);
  });

  it('demo mode: Printer 1 mid-job, Printer 2 idle', async () => {
    const d = normalizeConfig(DEMO_DASHBOARD_RAW);
    const rc = { ...runtimeFor(d), demo: true };
    const res = await request(createApp({ config: rc, ha: new DemoHaClient(d), log: () => undefined }))
      .get('/api/printers')
      .expect(200);
    expect(res.body.printers).toEqual([
      {
        index: 0,
        label: 'Printer 1',
        status: 'running',
        progress: '47',
        remaining: '83',
        task: 'desk_organizer_v2.3mf',
        online: 'on',
        error: 'off',
        image: null,
      },
      { index: 1, label: 'Printer 2', status: 'idle', progress: '0', remaining: '0', task: '', online: 'on', error: 'off', image: null },
    ]);
  });
});
