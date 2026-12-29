import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { formatPerson, personShortName } from '../src/format.js';
import { RealHaClient } from '../src/ha/client.js';
import { DEMO_AVATAR_PATH, DemoHaClient } from '../src/ha/demo.js';
import { HaError } from '../src/ha/types.js';
import { fetchPicture, MAX_PICTURE_BYTES, pictureVersion, resolvePicture } from '../src/picture.js';
import { mockHaWith, runtimeFor, st } from './mock-ha.js';

const SUP = 'http://supervisor/core/api';
const STANDALONE = 'http://homeassistant.local:8123/api';

describe('person formatting', () => {
  const labeled = { entity_id: 'person.parent_1', label: 'Parent 1', configuredLabel: 'Parent 1' };
  const unlabeled = { entity_id: 'person.kid_1', label: 'Kid 1', configuredLabel: null };

  it('home, away and zones', () => {
    expect(formatPerson(labeled, st('person.parent_1', 'home'))).toMatchObject({ home: true, display: 'Home', available: true });
    expect(formatPerson(labeled, st('person.parent_1', 'not_home'))).toMatchObject({ home: false, display: 'Away' });
    expect(formatPerson(labeled, st('person.parent_1', 'Work'))).toMatchObject({ home: false, display: 'Work', state: 'Work' });
    expect(formatPerson(labeled, st('person.parent_1', 'unknown'))).toMatchObject({ available: false, display: 'Unknown' });
    expect(formatPerson(labeled, null)).toMatchObject({ available: false, display: 'Unknown', picture: null });
  });

  it('unlabeled persons use the first word of the friendly_name; the full name stays available', () => {
    const p = formatPerson(unlabeled, st('person.kid_1', 'home', { friendly_name: 'Kid One Example' }));
    expect(p.label).toBe('Kid');
    expect(p.name).toBe('Kid One Example');
    expect(personShortName(unlabeled, st('person.kid_1', 'home', { friendly_name: '  Solo  ' }))).toBe('Solo');
    // no friendly_name: object id label
    expect(personShortName(unlabeled, st('person.kid_1', 'home'))).toBe('Kid 1');
    // configured label wins
    expect(formatPerson(labeled, st('person.parent_1', 'home', { friendly_name: 'Parent One Example' })).label).toBe('Parent 1');
  });

  it('config tracks whether a person label was configured', () => {
    const d = normalizeConfig({ persons: [{ entity_id: 'person.kid_1' }, { entity_id: 'person.parent_1', label: 'P1' }, 'person.kid_2'] });
    expect(d.persons.map((p) => p.configuredLabel)).toEqual([null, 'P1', null]);
  });

  it('exposes only a picture version token, never the picture URL', () => {
    const p = formatPerson(labeled, st('person.parent_1', 'home', { entity_picture: '/api/image/serve/abc/512x512?token=x' }));
    expect(p.picture).toMatch(/^[0-9a-f]{12}$/);
    expect(JSON.stringify(p)).not.toContain('image/serve');
    expect(pictureVersion('')).toBeNull();
  });
});

describe('GET /api/persons and the picture proxy', () => {
  const dash = normalizeConfig({
    persons: [{ entity_id: 'person.parent_1', label: 'Parent 1' }, { entity_id: 'person.kid_1' }, 'person.kid_2'],
    lights: ['light.porch'],
  });
  const states = () => [
    st('person.parent_1', 'home', { friendly_name: 'Parent One', entity_picture: '/api/image/serve/abc/512x512' }),
    st('person.kid_1', 'School', { friendly_name: 'Kid One' }),
    st('person.kid_2', 'not_home', { friendly_name: 'Kid Two', entity_picture: 'https://avatars.example.com/k2.png' }),
    st('person.stranger', 'home', { entity_picture: '/api/image/serve/zzz/512x512' }),
    st('light.porch', 'on', { entity_picture: '/local/x.png' }),
  ];
  function setup() {
    const ha = mockHaWith(states());
    const log = vi.fn();
    return { ha, log, app: createApp({ config: runtimeFor(dash), ha, log }) };
  }

  it('lists configured persons with short names, zones and picture tokens', async () => {
    const { app } = setup();
    const res = await request(app).get('/api/persons').expect(200);
    expect(res.body.persons).toEqual([
      expect.objectContaining({ entity_id: 'person.parent_1', label: 'Parent 1', home: true, display: 'Home', picture: expect.any(String) }),
      expect.objectContaining({ entity_id: 'person.kid_1', label: 'Kid', name: 'Kid One', home: false, display: 'School', picture: null }),
      expect.objectContaining({ entity_id: 'person.kid_2', label: 'Kid', display: 'Away', picture: expect.any(String) }),
    ]);
    expect(JSON.stringify(res.body)).not.toMatch(/image\/serve|avatars\.example|stranger/);
  });

  it('handles zero persons', async () => {
    const app = createApp({ config: runtimeFor(normalizeConfig({ lights: ['light.porch'] })), ha: mockHaWith([]), log: () => undefined });
    expect((await request(app).get('/api/persons').expect(200)).body.persons).toEqual([]);
  });

  it('proxies the configured person picture by entity id or object id', async () => {
    const { app, ha } = setup();
    const res = await request(app).get('/api/persons/person.parent_1/picture').expect(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(ha.getEntityPicture).toHaveBeenCalledWith('/api/image/serve/abc/512x512');
    await request(app).get('/api/persons/parent_1/picture').expect(200);
    // cached: HA is not asked again while the picture is unchanged
    expect(ha.getEntityPicture).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['person.stranger', 'unconfigured person'],
    ['light.porch', 'not a person'],
    ['..%2F..%2Fapi%2Fstates', 'path tricks'],
    ['person.parent_1.x', 'garbage'],
  ])('refuses %s (%s) without fetching anything', async (id) => {
    const { app, ha, log } = setup();
    await request(app).get(`/api/persons/${id}/picture`).expect(404);
    expect(ha.getEntityPicture).not.toHaveBeenCalled();
    expect(ha.getState).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('[security] picture refused'));
  });

  it('404s for a configured person without a picture', async () => {
    const { app, ha } = setup();
    await request(app).get('/api/persons/person.kid_1/picture').expect(404);
    expect(ha.getEntityPicture).not.toHaveBeenCalled();
  });

  it('refuses non-raster content returned by the client (e.g. SVG) and oversize bodies', async () => {
    const { app, ha, log } = setup();
    ha.getEntityPicture.mockResolvedValueOnce({ contentType: 'image/svg+xml', body: Buffer.from('<svg/>') });
    await request(app).get('/api/persons/person.parent_1/picture').expect(415);
    ha.getEntityPicture.mockResolvedValueOnce({ contentType: 'image/png', body: Buffer.alloc(MAX_PICTURE_BYTES + 1) });
    await request(app).get('/api/persons/person.parent_1/picture').expect(415);
    expect(log).toHaveBeenCalledTimes(2);
  });

  it('surfaces client refusals as errors', async () => {
    const { app, ha } = setup();
    ha.getEntityPicture.mockRejectedValueOnce(new HaError('entity_picture is not a fetchable image URL', 403));
    await request(app).get('/api/persons/person.parent_1/picture').expect(403);
  });

  it('demo mode serves a generated PNG for the demo avatar', async () => {
    const d = normalizeConfig({ persons: ['person.parent_1', 'person.parent_2'] });
    const app = createApp({ config: { ...runtimeFor(d), demo: true }, ha: new DemoHaClient(d), log: () => undefined });
    const list = await request(app).get('/api/persons').expect(200);
    expect(list.body.persons[1]).toMatchObject({ display: 'Work', picture: expect.any(String) });
    const img = await request(app).get('/api/persons/person.parent_2/picture').expect(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect((img.body as Buffer).subarray(1, 4).toString()).toBe('PNG');
    await expect(new DemoHaClient(d).getEntityPicture('/api/other')).rejects.toThrow();
    expect(DEMO_AVATAR_PATH.startsWith('/api/')).toBe(true);
  });
});

describe('resolvePicture (SSRF guard)', () => {
  it('fetches HA paths from the HA core with auth', () => {
    expect(resolvePicture('/api/image/serve/abc/512x512', SUP)).toEqual({
      url: 'http://supervisor/core/api/image/serve/abc/512x512',
      auth: true,
    });
    expect(resolvePicture('/local/avatars/p1.jpg', STANDALONE)).toEqual({
      url: 'http://homeassistant.local:8123/local/avatars/p1.jpg',
      auth: true,
    });
  });

  it('only sends auth to absolute URLs on the HA origin', () => {
    expect(resolvePicture('http://homeassistant.local:8123/api/image/serve/a/512x512', STANDALONE)).toEqual({
      url: 'http://homeassistant.local:8123/api/image/serve/a/512x512',
      auth: true,
    });
    expect(resolvePicture('https://avatars.example.com/a.png', STANDALONE)).toEqual({
      url: 'https://avatars.example.com/a.png',
      auth: false,
    });
    // same host, different port/protocol = different origin
    expect(resolvePicture('http://homeassistant.local:9000/api/x.png', STANDALONE)!.auth).toBe(false);
    expect(resolvePicture('https://homeassistant.local:8123/api/x.png', STANDALONE)!.auth).toBe(false);
    // supervisor mode: nothing external gets the token
    expect(resolvePicture('http://supervisor/core/api/x.png', SUP)!.auth).toBe(true);
    expect(resolvePicture('http://supervisor/other.png', SUP)!.auth).toBe(false);
  });

  it.each([
    '//evil.example.com/a.png',
    '/\\evil.example.com/a.png',
    '/api/../../etc/passwd',
    '/api/%2e%2e/%2e%2e/x',
    '/admin/x.png',
    '/api/x y.png',
    'file:///etc/passwd',
    'data:image/png;base64,AAAA',
    'javascript:alert(1)',
    'ftp://example.com/a.png',
    'http://user:pass@example.com/a.png',
    'gopher://example.com/',
    '',
    '   ',
  ])('rejects %j', (pic) => {
    expect(resolvePicture(pic, SUP)).toBeNull();
  });

  it('rejects non-strings and HA paths in demo mode (no HA base)', () => {
    expect(resolvePicture(42, SUP)).toBeNull();
    expect(resolvePicture('/api/image/serve/a/512x512', '')).toBeNull();
  });
});

describe('fetchPicture', () => {
  const okFetch = (headers: Record<string, string>, body: Uint8Array | string = new Uint8Array([1, 2, 3]), status = 200) =>
    vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(body, { status, headers }));

  it('sends the token only to HA and never follows redirects', async () => {
    const f = okFetch({ 'content-type': 'image/jpeg' });
    await fetchPicture({ url: 'http://supervisor/core/api/image/a', auth: true }, 'tok', f as unknown as typeof fetch);
    expect((f.mock.calls[0]![1]!.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(f.mock.calls[0]![1]!.redirect).toBe('manual');

    const g = okFetch({ 'content-type': 'image/png' });
    await fetchPicture({ url: 'https://avatars.example.com/a.png', auth: false }, 'tok', g as unknown as typeof fetch);
    expect(g.mock.calls[0]![1]!.headers).not.toHaveProperty('Authorization');
  });

  it('refuses redirects, non-image types and oversize images', async () => {
    const target = { url: 'https://avatars.example.com/a.png', auth: false };
    await expect(fetchPicture(target, '', okFetch({ location: 'http://internal.example/' }, '', 302) as unknown as typeof fetch)).rejects.toThrow(/redirect/);
    await expect(fetchPicture(target, '', okFetch({ 'content-type': 'text/html' }) as unknown as typeof fetch)).rejects.toMatchObject({ status: 415 });
    await expect(fetchPicture(target, '', okFetch({ 'content-type': 'image/svg+xml' }) as unknown as typeof fetch)).rejects.toMatchObject({ status: 415 });
    await expect(
      fetchPicture(target, '', okFetch({ 'content-type': 'image/png', 'content-length': String(MAX_PICTURE_BYTES + 1) }) as unknown as typeof fetch),
    ).rejects.toMatchObject({ status: 413 });
    // no content-length: capped while streaming
    const big = new Uint8Array(MAX_PICTURE_BYTES + 10);
    await expect(fetchPicture(target, '', okFetch({ 'content-type': 'image/png' }, big) as unknown as typeof fetch)).rejects.toMatchObject({ status: 413 });
  });

  it('RealHaClient.getEntityPicture refuses unsafe pictures before any request', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      const client = new RealHaClient({ mode: 'supervisor', restBase: SUP, wsUrl: 'ws://supervisor/core/websocket', token: 'tok' }, () => undefined);
      await expect(client.getEntityPicture('//evil.example.com/x.png')).rejects.toMatchObject({ status: 403 });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
