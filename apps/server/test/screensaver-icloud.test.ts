import { describe, expect, it, vi } from 'vitest';
import { parseAlbumUrl, validateAlbumUrl } from '../src/screensaver/album.js';
import {
  AlbumError,
  CK_QUERY_TYPE,
  downloadImage,
  fetchAlbum,
  fetchCloudKitShare,
  fetchWebstream,
  isAppleContentUrl,
  pickDerivative,
  webstreamHost,
  webstreamPartition,
  type FetchLike,
} from '../src/screensaver/icloud.js';

// Made-up tokens (not real albums).
const OLD = 'B0aBcDeFgHiJkLm';
const NEW = 'ZZexampleTokenForTests01';

describe('parseAlbumUrl', () => {
  it('accepts the classic www.icloud.com/sharedalbum/#<token> form', () => {
    for (const u of [
      `https://www.icloud.com/sharedalbum/#${OLD}`,
      `http://www.icloud.com/sharedalbum/#${OLD}`,
      `https://icloud.com/sharedalbum/#${OLD}`,
      `https://www.icloud.com/sharedalbum/en-us/#${OLD}`,
      `https://www.icloud.com/sharedalbum/#${OLD}/`,
      `https://www.icloud.com/sharedalbum/?x=1#${OLD}`,
      `  https://www.icloud.com/sharedalbum#${OLD}  `,
      `https://www.icloud.com/sharedalbum/#/${OLD}`,
    ]) {
      expect(parseAlbumUrl(u), u).toEqual({ form: 'sharedalbum', token: OLD });
    }
  });

  it('accepts the photos.icloud.com/shared/album/<token> form', () => {
    for (const u of [
      `https://photos.icloud.com/shared/album/${NEW}`,
      `http://photos.icloud.com/shared/album/${NEW}`,
      `https://photos.icloud.com/shared/album/${NEW}/`,
      `https://photos.icloud.com/shared/album/${NEW}?ref=share`,
      `https://photos.icloud.com/shared/album/${NEW}/?a=b#c`,
    ]) {
      expect(parseAlbumUrl(u), u).toEqual({ form: 'shared-album', token: NEW });
    }
  });

  it('rejects everything else', () => {
    for (const u of [
      '',
      'not a url',
      `ftp://www.icloud.com/sharedalbum/#${OLD}`,
      `https://www.icloud.com/sharedalbum/`,
      `https://www.icloud.com/sharedalbum/#short`,
      `https://www.icloud.com/photos/#${OLD}`,
      `https://evil.example.com/sharedalbum/#${OLD}`,
      `https://photos.icloud.com.evil.example/shared/album/${NEW}`,
      `https://photos.icloud.com/shared/album/`,
      `https://photos.icloud.com/shared/gallery/${NEW}`,
      `https://photos.icloud.com/shared/album/${NEW}/extra`,
      `https://user:pw@photos.icloud.com/shared/album/${NEW}`,
      `https://photos.icloud.com:8443/shared/album/${NEW}`,
      `https://photos.icloud.com/shared/album/bad$token!x`,
      `javascript:alert(1)`,
    ]) {
      expect(parseAlbumUrl(u), u).toBeNull();
    }
    expect(parseAlbumUrl(42)).toBeNull();
    expect(parseAlbumUrl(null)).toBeNull();
  });

  it('validateAlbumUrl: blank is fine, invalid warns without echoing the value', () => {
    expect(validateAlbumUrl('')).toEqual({ ref: null, warning: null });
    expect(validateAlbumUrl(undefined)).toEqual({ ref: null, warning: null });
    const bad = validateAlbumUrl('https://example.com/secret-ish-value');
    expect(bad.ref).toBeNull();
    expect(bad.warning).toMatch(/not an iCloud shared album link/);
    expect(bad.warning).not.toContain('secret-ish-value');
  });
});

/* ------------------------------------------------------------------ */

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

type Route = (url: string, body: any) => Response | Promise<Response>;

function mockFetch(route: Route) {
  const calls: Array<{ url: string; body: any }> = [];
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, body });
    return route(url, body);
  });
  return { fetch: f as unknown as FetchLike, calls };
}

function streamPhoto(i: number) {
  return {
    photoGuid: `guid-${i}`,
    mediaAssetType: undefined,
    derivatives: {
      '342': { checksum: `c${i}-s`, width: '342', height: '256', fileSize: '1' },
      '1024': { checksum: `c${i}-m`, width: '1024', height: '768', fileSize: '1' },
      '2049': { checksum: `c${i}-l`, width: '2049', height: '1537', fileSize: '1' },
    },
  };
}

describe('classic shared streams', () => {
  it('derives the partition host from the token', () => {
    // 'A' + 1 base62 char, else 2 base62 chars after the first.
    expect(webstreamPartition('AdXXXXXXXXXXXXX')).toBe(13 + 26);
    expect(webstreamPartition('B0aXXXXXXXXXXXX')).toBe(0 * 62 + 36);
    expect(webstreamHost('B0aXXXXXXXXXXXX')).toBe('p36-sharedstreams.icloud.com');
    expect(webstreamHost('B01XXXXXXXXXXXX')).toBe('p01-sharedstreams.icloud.com');
    expect(webstreamPartition('B_-XXXXXXXXXXXX')).toBe(23); // not base62: default
  });

  it('follows HTTP 330 (X-Apple-MMe-Host header or body) and batches webasseturls by 25', async () => {
    const photos = Array.from({ length: 60 }, (_, i) => streamPhoto(i));
    photos.push({ photoGuid: 'vid', mediaAssetType: 'video', derivatives: { '720': { checksum: 'v', width: '720', height: '480', fileSize: '1' } } } as never);
    let hop = 0;
    const m = mockFetch((url, body) => {
      if (url.endsWith('/webstream')) {
        hop++;
        if (hop === 1) return json(330, {}, { 'X-Apple-MMe-Host': 'p99-sharedstreams.icloud.com' });
        if (hop === 2) return json(330, { 'X-Apple-MMe-Host': 'p42-sharedstreams.icloud.com' });
        return json(200, { streamName: 'x', photos });
      }
      if (url.endsWith('/webasseturls')) {
        const items: Record<string, unknown> = {};
        for (const g of body.photoGuids as string[]) {
          const i = g.replace('guid-', '');
          for (const s of ['s', 'm', 'l']) items[`c${i}-${s}`] = { url_location: 'cvws.icloud-content.com', url_path: `/B/${i}/${s}.JPG?o=1` };
        }
        return json(200, { items, locations: {} });
      }
      return json(404, {});
    });
    const res = await fetchWebstream(OLD, m.fetch);
    expect(m.calls[0]!.url).toBe(`https://${webstreamHost(OLD)}/${OLD}/sharedstreams/webstream`);
    expect(m.calls[0]!.body).toEqual({ streamCtag: null });
    expect(m.calls[1]!.url).toContain('https://p99-sharedstreams.icloud.com/');
    expect(m.calls[2]!.url).toContain('https://p42-sharedstreams.icloud.com/');
    const batches = m.calls.filter((c) => c.url.endsWith('/webasseturls'));
    expect(batches.map((b) => b.body.photoGuids.length)).toEqual([25, 25, 10]);
    expect(batches.every((b) => b.url.startsWith('https://p42-sharedstreams.icloud.com/'))).toBe(true);
    expect(res.api).toBe('webstream');
    expect(res.photos).toHaveLength(60); // video skipped
    expect(res.photos[0]).toMatchObject({ key: 'guid-0', w: 2049, h: 1537 });
    expect(res.photos[0]!.full.url).toBe('https://cvws.icloud-content.com/B/0/l.JPG?o=1');
    expect(res.photos[0]!.thumb.url).toBe('https://cvws.icloud-content.com/B/0/s.JPG?o=1');
  });

  it('refuses redirects to non-Apple hosts and redirect loops', async () => {
    const evil = mockFetch(() => json(330, {}, { 'X-Apple-MMe-Host': 'evil.example.com' }));
    await expect(fetchWebstream(OLD, evil.fetch)).rejects.toThrow(/unexpected host/);
    const loop = mockFetch(() => json(330, {}, { 'X-Apple-MMe-Host': 'p01-sharedstreams.icloud.com' }));
    await expect(fetchWebstream(OLD, loop.fetch)).rejects.toThrow(/too many redirects/);
    expect(loop.calls.length).toBe(4);
  });

  it('drops asset URLs that are not on Apple content hosts', async () => {
    const m = mockFetch((url) =>
      url.endsWith('/webstream')
        ? json(200, { photos: [streamPhoto(0)] })
        : json(200, { items: { 'c0-s': { url_location: 'evil.example.com', url_path: '/x' } } }),
    );
    expect((await fetchWebstream(OLD, m.fetch)).photos).toEqual([]);
  });

  it('surfaces HTTP errors as AlbumError with the status', async () => {
    const m = mockFetch(() => json(404, {}));
    await expect(fetchWebstream(OLD, m.fetch)).rejects.toMatchObject({ status: 404 });
  });
});

describe('pickDerivative', () => {
  const d = (w: number, h: number) => ({ w, h, url: `${w}x${h}` });
  it('prefers the smallest derivative at or above the target long edge', () => {
    const list = [d(2048, 1536), d(342, 256), d(1280, 960), d(1024, 768)];
    expect(pickDerivative(list, 1280)).toEqual(d(1280, 960));
    expect(pickDerivative(list, 320)).toEqual(d(342, 256));
    expect(pickDerivative([d(1536, 2048), d(360, 480)], 1280)).toEqual(d(1536, 2048)); // portrait: long edge = height
    expect(pickDerivative([d(360, 480), d(1536, 2048)], 320)).toEqual(d(360, 480));
  });
  it('falls back to the largest when all are smaller, and ignores empty sizes', () => {
    expect(pickDerivative([d(640, 480), d(800, 600)], 1280)).toEqual(d(800, 600));
    expect(pickDerivative([d(0, 0)], 1280)).toBeNull();
    expect(pickDerivative([], 1280)).toBeNull();
  });
});

/* ------------------------------------------------------------------ */

const CONTENT = 'https://cvws.icloud-content.com/B/';
const res = (name: string, w: number, h: number, type = 'public.jpeg') => ({
  [`res${name}Res`]: { value: { downloadURL: `${CONTENT}${name}/\${f}?o=1`, size: 1 }, type: 'ASSETID' },
  [`res${name}Width`]: { value: w, type: 'INT64' },
  [`res${name}Height`]: { value: h, type: 'INT64' },
  [`res${name}FileType`]: { value: type, type: 'STRING' },
});
const master = (id: string, itemType = 'public.heic', extra: Record<string, unknown> = {}) => ({
  recordName: id,
  recordType: 'CPLMaster',
  fields: {
    itemType: { value: itemType, type: 'STRING' },
    ...res('Original', 4032, 3024, 'public.heic'),
    ...res('JPEGMed', 1536, 2048),
    ...res('JPEGThumb', 360, 480),
    ...extra,
  },
});
const asset = (id: string, masterId: string, extra: Record<string, unknown> = {}) => ({
  recordName: id,
  recordType: 'CPLAsset',
  fields: { masterRef: { value: { recordName: masterId, action: 'DELETE_SELF' }, type: 'REFERENCE' }, isHidden: { value: 0 }, ...extra },
});

function cloudKitRoutes(pages: unknown[][], resolveExtra: Record<string, unknown> = {}): Route {
  return (url, body) => {
    if (url.startsWith('https://ckdatabasews.icloud.com/') && url.includes('/public/records/resolve')) {
      return json(200, {
        results: [
          {
            shortGUID: { value: body.shortGUIDs[0].value },
            zoneID: { zoneName: 'zone-x', ownerRecordName: '_owner', zoneType: 'REGULAR_CUSTOM_ZONE' },
            databaseScope: 'SHARED',
            anonymousPublicAccess: { token: 'pat-123', tokenTTL: 1200000, databasePartition: 'https://p170-ckdatabasews.icloud.com:443', resolvedPartitionNumber: 170 },
            ...resolveExtra,
          },
        ],
      });
    }
    if (url.startsWith('https://p170-ckdatabasews.icloud.com/') && url.includes('/shared/records/query')) {
      const page = body.continuationMarker ? Number(body.continuationMarker) : 0;
      return json(200, { records: pages[page] ?? [], ...(page + 1 < pages.length ? { continuationMarker: String(page + 1) } : {}) });
    }
    return json(404, {});
  };
}

describe('CloudKit public share (photos.icloud.com/shared/album)', () => {
  it('resolves the share, pages through the query and maps assets to master derivatives', async () => {
    const m = mockFetch(
      cloudKitRoutes([
        [master('M1'), master('M2'), asset('A1', 'M1'), asset('A2', 'M2')],
        [
          master('M3', 'com.apple.quicktime-movie'),
          asset('A3', 'M3'),
          master('M4'),
          // Edited photo: rendered derivatives on the asset win.
          asset('A4', 'M4', res('JPEGFull', 3000, 2000)),
          asset('A5', 'missing-master'),
        ],
      ]),
    );
    const out = await fetchCloudKitShare(NEW, m.fetch);
    const resolve = m.calls[0]!;
    expect(resolve.url).toContain('/database/1/com.apple.photos.cloud/production/public/records/resolve?');
    expect(new URL(resolve.url).searchParams.get('sharing_url_key')).toBe(NEW);
    expect(resolve.body).toEqual({ shortGUIDs: [{ value: NEW }] });
    const queries = m.calls.slice(1);
    expect(queries).toHaveLength(2);
    const q = new URL(queries[0]!.url);
    expect(q.origin).toBe('https://p170-ckdatabasews.icloud.com');
    expect(q.searchParams.get('publicAccessAuthToken')).toBe('pat-123');
    expect(q.searchParams.get('sharing_url_key')).toBe(NEW);
    expect(queries[0]!.body.query.recordType).toBe(CK_QUERY_TYPE);
    expect(queries[0]!.body.zoneID.zoneName).toBe('zone-x');
    expect(queries[1]!.body.continuationMarker).toBe('1');

    expect(out.api).toBe('cloudkit');
    expect(out.photos.map((p) => p.key)).toEqual(['A1', 'A2', 'A4']);
    expect(out.photos[0]).toMatchObject({ w: 1536, h: 2048 });
    expect(out.photos[0]!.full.url).toBe(`${CONTENT}JPEGMed/photo.jpg?o=1`);
    expect(out.photos[0]!.thumb.url).toBe(`${CONTENT}JPEGThumb/photo.jpg?o=1`);
    expect(out.photos[2]).toMatchObject({ w: 3000, h: 2000 });
    expect(out.photos[2]!.full.url).toBe(`${CONTENT}JPEGFull/photo.jpg?o=1`);
  });

  it('errors when the share is not public or the partition host is odd', async () => {
    const notPublic = mockFetch(cloudKitRoutes([[]], { anonymousPublicAccess: undefined }));
    await expect(fetchCloudKitShare(NEW, notPublic.fetch)).rejects.toMatchObject({ status: 403 });
    const odd = mockFetch(
      cloudKitRoutes([[]], {
        anonymousPublicAccess: { token: 't', tokenTTL: 1, databasePartition: 'https://evil.example.com', resolvedPartitionNumber: 1 },
      }),
    );
    await expect(fetchCloudKitShare(NEW, odd.fetch)).rejects.toThrow(/partition/);
    const missing = mockFetch(() => json(200, { results: [{ serverErrorCode: 'NOT_FOUND' }] }));
    await expect(fetchCloudKitShare(NEW, missing.fetch)).rejects.toMatchObject({ status: 404 });
  });
});

describe('fetchAlbum', () => {
  it('tries the API matching the link form first, then the other one', async () => {
    const m = mockFetch((url, body) => (url.includes('sharedstreams') ? json(404, {}) : cloudKitRoutes([[master('M1'), asset('A1', 'M1')]])(url, body)));
    const viaClassicLink = await fetchAlbum({ form: 'sharedalbum', token: OLD }, m.fetch);
    expect(viaClassicLink.api).toBe('cloudkit');
    expect(m.calls[0]!.url).toContain('sharedstreams');

    const m2 = mockFetch(cloudKitRoutes([[master('M1'), asset('A1', 'M1')]]));
    const direct = await fetchAlbum({ form: 'shared-album', token: NEW }, m2.fetch);
    expect(direct.api).toBe('cloudkit');
    expect(m2.calls[0]!.url).toContain('ckdatabasews');
  });

  it('throws the first error when both fail', async () => {
    const m = mockFetch(() => json(503, {}));
    await expect(fetchAlbum({ form: 'sharedalbum', token: OLD }, m.fetch)).rejects.toBeInstanceOf(AlbumError);
  });

  it('network failures become AlbumError (status 0)', async () => {
    const f = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as FetchLike;
    await expect(fetchAlbum({ form: 'shared-album', token: NEW }, f)).rejects.toMatchObject({ status: 0 });
  });
});

describe('downloadImage', () => {
  it('only fetches Apple content hosts', async () => {
    expect(isAppleContentUrl('https://cvws.icloud-content.com/B/x')).toBe(true);
    expect(isAppleContentUrl('http://cvws.icloud-content.com/B/x')).toBe(false);
    expect(isAppleContentUrl('https://icloud-content.com.evil.example/x')).toBe(false);
    const f = vi.fn();
    await expect(downloadImage('https://evil.example.com/x.jpg', f as unknown as FetchLike)).rejects.toMatchObject({ status: 403 });
    expect(f).not.toHaveBeenCalled();
  });

  it('returns the bytes and enforces the size cap', async () => {
    const ok = (async () => new Response(Buffer.from([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } })) as unknown as FetchLike;
    expect((await downloadImage(`${CONTENT}x`, ok)).body).toEqual(Buffer.from([1, 2, 3]));
    await expect(downloadImage(`${CONTENT}x`, ok, 2)).rejects.toMatchObject({ status: 413 });
    const gone = (async () => new Response('', { status: 410 })) as unknown as FetchLike;
    await expect(downloadImage(`${CONTENT}x`, gone)).rejects.toMatchObject({ status: 410 });
  });
});
