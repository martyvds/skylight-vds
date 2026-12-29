import type { AlbumRef } from './album.js';

/**
 * Read-only access to public iCloud shared albums, the same requests the
 * icloud.com web viewers make. No Apple ID, no cookies.
 *
 * Classic links (`www.icloud.com/sharedalbum/#<token>`), "shared streams":
 *   1. POST {"streamCtag":null} to
 *      https://p<NN>-sharedstreams.icloud.com/<token>/sharedstreams/webstream
 *      (NN is derived from the token, see `webstreamPartition`). A wrong
 *      partition answers HTTP 330 with the right host in X-Apple-MMe-Host
 *      (header or JSON body); retry there.
 *   2. POST {"photoGuids":[…]} (batches of 25) to …/webasseturls on the same
 *      host; each derivative checksum maps to `https://<url_location><url_path>`.
 *
 * Newer links (`photos.icloud.com/shared/album/<token>`) are CloudKit public
 * shares of the Photos container (com.apple.photos.cloud):
 *   1. POST {"shortGUIDs":[{"value":<token>}]} to
 *      https://ckdatabasews.icloud.com/database/1/com.apple.photos.cloud/production/public/records/resolve?sharing_url_key=<token>
 *      → the share's zoneID plus `anonymousPublicAccess` (a short-lived
 *      token and the database partition host).
 *   2. POST records/query (recordType
 *      CPLAssetAndMasterByAssetDateWithoutHiddenOrDeleted, paged with
 *      continuationMarker) to <partition>/database/1/com.apple.photos.cloud/production/shared/
 *      with sharing_url_key + publicAccessAuthToken. CPLAsset records point
 *      at CPLMaster records, which carry JPEG derivatives (resJPEGThumb,
 *      resJPEGMed, …) with width/height and a downloadURL. Edited photos
 *      carry their rendered derivatives on the CPLAsset itself.
 *
 * Derivatives from both APIs are already display-oriented JPEGs. Videos are
 * skipped. Nothing here logs URLs or tokens.
 */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface Derivative {
  url: string;
  w: number;
  h: number;
}

export interface AlbumPhoto {
  /** Stable source key (photo guid / asset record name). Never sent to the browser. */
  key: string;
  w: number;
  h: number;
  /** Derivative used for the full-screen image (closest to FULL_TARGET from above). */
  full: Derivative;
  /** Derivative used for thumbnails (closest to THUMB_TARGET from above). */
  thumb: Derivative;
}

export interface AlbumListing {
  api: 'webstream' | 'cloudkit';
  photos: AlbumPhoto[];
}

export class AlbumError extends Error {
  constructor(
    message: string,
    /** HTTP status from Apple (0 = network / parse error). */
    readonly status = 0,
  ) {
    super(message);
  }
}

/** Long edge we serve full-screen images at (the panel is 1280×720 CSS px). */
export const FULL_TARGET = 1280;
export const THUMB_TARGET = 320;
export const WEBASSET_BATCH = 25;
export const MAX_PHOTOS = 2000;
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 3;
const MAX_QUERY_PAGES = 60;

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** Shared-streams partition (the NN in pNN-sharedstreams.icloud.com) encoded in a classic token. */
export function webstreamPartition(token: string): number {
  const b62 = (s: string) => {
    let n = 0;
    for (const c of s) {
      const i = BASE62.indexOf(c);
      if (i < 0) return NaN;
      n = n * 62 + i;
    }
    return n;
  };
  const n = token.charAt(0) === 'A' ? b62(token.charAt(1)) : b62(token.slice(1, 3));
  return Number.isInteger(n) && n >= 1 && n <= 300 ? n : 23;
}

export function webstreamHost(token: string): string {
  return `p${String(webstreamPartition(token)).padStart(2, '0')}-sharedstreams.icloud.com`;
}

const STREAM_HOST_RE = /^p\d{1,3}-sharedstreams\.icloud\.com$/;
const CK_PARTITION_RE = /^https:\/\/p\d{1,3}-ckdatabasews\.icloud\.com(:443)?$/;

/** Only Apple's content hosts may be fetched for image bytes. */
export function isAppleContentUrl(u: string): boolean {
  try {
    const url = new URL(u);
    if (url.protocol !== 'https:' || url.username || url.password) return false;
    const h = url.hostname.toLowerCase();
    return h.endsWith('.icloud-content.com') || h.endsWith('.icloud.com') || h.endsWith('.cdn-apple.com');
  } catch {
    return false;
  }
}

/**
 * Pick the derivative closest to `target` long edge, from above: the
 * smallest one whose long edge is >= target (so we only ever downscale),
 * else the largest available.
 */
export function pickDerivative<T extends { w: number; h: number }>(list: readonly T[], target: number): T | null {
  const valid = list.filter((d) => d.w > 0 && d.h > 0);
  if (valid.length === 0) return null;
  const edge = (d: T) => Math.max(d.w, d.h);
  const sorted = [...valid].sort((a, b) => edge(a) - edge(b));
  return sorted.find((d) => edge(d) >= target) ?? sorted[sorted.length - 1]!;
}

async function timedFetch(fetchImpl: FetchLike, url: string, init: RequestInit): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetchImpl(url, { ...init, signal: ctrl.signal });
  } catch (err) {
    throw new AlbumError(`request failed: ${(err as Error).name === 'AbortError' ? 'timeout' : 'network error'}`);
  } finally {
    clearTimeout(timer);
  }
}

function postJson(fetchImpl: FetchLike, url: string, body: unknown): Promise<Response> {
  return timedFetch(fetchImpl, url, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'text/plain', Accept: 'application/json', Origin: 'https://www.icloud.com' },
    body: JSON.stringify(body),
  });
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    throw new AlbumError('invalid JSON from iCloud', res.status);
  }
}

const num = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/* ------------------------------------------------------------------ */
/* Classic shared streams                                               */
/* ------------------------------------------------------------------ */

interface StreamDerivative {
  checksum: string;
  w: number;
  h: number;
}

export async function fetchWebstream(token: string, fetchImpl: FetchLike = fetch): Promise<AlbumListing> {
  let host = webstreamHost(token);
  let data: unknown = null;
  for (let attempt = 0; ; attempt++) {
    const res = await postJson(fetchImpl, `https://${host}/${token}/sharedstreams/webstream`, { streamCtag: null });
    if (res.status === 330) {
      let next = res.headers.get('x-apple-mme-host');
      if (!next) {
        const body = await readJson(res).catch(() => null);
        if (isObj(body) && typeof body['X-Apple-MMe-Host'] === 'string') next = body['X-Apple-MMe-Host'];
      }
      next = (next ?? '').trim().toLowerCase();
      if (!STREAM_HOST_RE.test(next)) throw new AlbumError('redirect to an unexpected host', 330);
      if (attempt >= MAX_REDIRECTS) throw new AlbumError('too many redirects', 330);
      host = next;
      continue;
    }
    if (!res.ok) throw new AlbumError(`webstream -> ${res.status}`, res.status);
    data = await readJson(res);
    break;
  }
  if (!isObj(data) || !Array.isArray(data.photos)) throw new AlbumError('unexpected webstream response', 200);

  const items: Array<{ guid: string; derivs: StreamDerivative[] }> = [];
  for (const p of data.photos as unknown[]) {
    if (!isObj(p) || typeof p.photoGuid !== 'string') continue;
    if (p.mediaAssetType === 'video') continue;
    const derivs: StreamDerivative[] = [];
    if (isObj(p.derivatives)) {
      for (const [k, d] of Object.entries(p.derivatives)) {
        if (!isObj(d) || typeof d.checksum !== 'string' || /poster|video/i.test(k)) continue;
        derivs.push({ checksum: d.checksum, w: num(d.width), h: num(d.height) });
      }
    }
    if (derivs.length > 0) items.push({ guid: p.photoGuid, derivs });
    if (items.length >= MAX_PHOTOS) break;
  }

  const urls = new Map<string, string>();
  for (let i = 0; i < items.length; i += WEBASSET_BATCH) {
    const batch = items.slice(i, i + WEBASSET_BATCH).map((x) => x.guid);
    const res = await postJson(fetchImpl, `https://${host}/${token}/sharedstreams/webasseturls`, { photoGuids: batch });
    if (!res.ok) throw new AlbumError(`webasseturls -> ${res.status}`, res.status);
    const body = await readJson(res);
    if (!isObj(body) || !isObj(body.items)) continue;
    for (const [checksum, loc] of Object.entries(body.items)) {
      if (!isObj(loc) || typeof loc.url_location !== 'string' || typeof loc.url_path !== 'string') continue;
      const u = `https://${loc.url_location}${loc.url_path}`;
      if (isAppleContentUrl(u)) urls.set(checksum, u);
    }
  }

  const photos: AlbumPhoto[] = [];
  for (const it of items) {
    const withUrl = it.derivs.filter((d) => urls.has(d.checksum)).map((d) => ({ ...d, url: urls.get(d.checksum)! }));
    const full = pickDerivative(withUrl, FULL_TARGET);
    const thumb = pickDerivative(withUrl, THUMB_TARGET);
    if (!full || !thumb) continue;
    photos.push({
      key: it.guid,
      w: full.w,
      h: full.h,
      full: { url: full.url, w: full.w, h: full.h },
      thumb: { url: thumb.url, w: thumb.w, h: thumb.h },
    });
  }
  return { api: 'webstream', photos };
}

/* ------------------------------------------------------------------ */
/* CloudKit public share                                                */
/* ------------------------------------------------------------------ */

const CK_CONTAINER = 'database/1/com.apple.photos.cloud/production';
const CK_RESOLVE_HOST = 'https://ckdatabasews.icloud.com';
export const CK_QUERY_TYPE = 'CPLAssetAndMasterByAssetDateWithoutHiddenOrDeleted';
const CK_PAGE_SIZE = 200;

interface CkRecord {
  recordName: string;
  recordType: string;
  fields: Record<string, { value?: unknown; type?: string } | undefined>;
}

/** JPEG derivatives on a CPLMaster / CPLAsset record (`res<Name>Res` + Width/Height/FileType). */
export function ckDerivatives(rec: CkRecord): Derivative[] {
  const out: Derivative[] = [];
  for (const [k, f] of Object.entries(rec.fields)) {
    const m = /^res(\w+)Res$/.exec(k);
    if (!m || !f || !isObj(f.value)) continue;
    const name = m[1]!;
    if (/vid/i.test(name)) continue;
    const type = rec.fields[`res${name}FileType`]?.value;
    const isJpeg = type === 'public.jpeg' || (type === undefined && /^JPEG/.test(name));
    if (!isJpeg) continue;
    const raw = f.value.downloadURL;
    if (typeof raw !== 'string') continue;
    const url = raw.replace('${f}', 'photo.jpg');
    if (!isAppleContentUrl(url)) continue;
    const w = num(rec.fields[`res${name}Width`]?.value);
    const h = num(rec.fields[`res${name}Height`]?.value);
    if (w > 0 && h > 0) out.push({ url, w, h });
  }
  return out;
}

function ckQs(params: Record<string, string>): string {
  return new URLSearchParams({ remapEnums: 'true', ...params }).toString();
}

export async function fetchCloudKitShare(token: string, fetchImpl: FetchLike = fetch): Promise<AlbumListing> {
  const resolveUrl = `${CK_RESOLVE_HOST}/${CK_CONTAINER}/public/records/resolve?${ckQs({ sharing_url_key: token })}`;
  const res = await postJson(fetchImpl, resolveUrl, { shortGUIDs: [{ value: token }] });
  if (!res.ok) throw new AlbumError(`resolve -> ${res.status}`, res.status);
  const body = await readJson(res);
  const result = isObj(body) && Array.isArray(body.results) ? body.results[0] : null;
  if (!isObj(result)) throw new AlbumError('unexpected resolve response', 200);
  if (typeof result.serverErrorCode === 'string') {
    throw new AlbumError(`resolve: ${result.serverErrorCode}`, result.serverErrorCode === 'NOT_FOUND' ? 404 : 502);
  }
  const apa = result.anonymousPublicAccess;
  const zoneID = result.zoneID;
  if (!isObj(apa) || typeof apa.token !== 'string' || typeof apa.databasePartition !== 'string' || !isObj(zoneID)) {
    throw new AlbumError('share is not publicly accessible', 403);
  }
  const partition = apa.databasePartition.trim().replace(/\/+$/, '');
  if (!CK_PARTITION_RE.test(partition)) throw new AlbumError('unexpected database partition', 502);
  const scope = typeof result.databaseScope === 'string' && /^(shared|public)$/i.test(result.databaseScope)
    ? result.databaseScope.toLowerCase()
    : 'shared';
  const queryUrl = `${partition.replace(/:443$/, '')}/${CK_CONTAINER}/${scope}/records/query?${ckQs({
    sharing_url_key: token,
    publicAccessAuthToken: apa.token,
  })}`;

  const masters = new Map<string, CkRecord>();
  const assets: CkRecord[] = [];
  const seenAssets = new Set<string>();
  let marker: unknown = undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page++) {
    const q: Record<string, unknown> = {
      query: {
        recordType: CK_QUERY_TYPE,
        filterBy: [{ fieldName: 'direction', comparator: 'EQUALS', fieldValue: { value: 'ASCENDING', type: 'STRING' } }],
      },
      zoneID,
      resultsLimit: CK_PAGE_SIZE,
    };
    if (marker) q.continuationMarker = marker;
    const r = await postJson(fetchImpl, queryUrl, q);
    if (!r.ok) throw new AlbumError(`query -> ${r.status}`, r.status);
    const data = await readJson(r);
    if (!isObj(data) || !Array.isArray(data.records)) throw new AlbumError('unexpected query response', 200);
    for (const rec of data.records as unknown[]) {
      if (!isObj(rec) || typeof rec.recordName !== 'string' || !isObj(rec.fields)) continue;
      const cr = rec as unknown as CkRecord;
      if (cr.recordType === 'CPLMaster') masters.set(cr.recordName, cr);
      else if (cr.recordType === 'CPLAsset' && !seenAssets.has(cr.recordName)) {
        seenAssets.add(cr.recordName);
        assets.push(cr);
      }
    }
    marker = data.continuationMarker;
    if (!marker || assets.length >= MAX_PHOTOS) break;
  }

  const photos: AlbumPhoto[] = [];
  for (const a of assets) {
    if (a.fields.isHidden?.value === 1 || a.fields.isDeleted?.value === 1) continue;
    const ref = a.fields.masterRef?.value;
    const master = isObj(ref) && typeof ref.recordName === 'string' ? masters.get(ref.recordName) : undefined;
    if (!master) continue;
    const itemType = master.fields.itemType?.value;
    if (typeof itemType === 'string' && /movie|video|mpeg/i.test(itemType)) continue;
    // An edited photo has its rendered derivatives on the asset record.
    const edited = ckDerivatives(a);
    const derivs = edited.length > 0 ? edited : ckDerivatives(master);
    const full = pickDerivative(derivs, FULL_TARGET);
    const thumb = pickDerivative(derivs, THUMB_TARGET);
    if (!full || !thumb) continue;
    photos.push({ key: a.recordName, w: full.w, h: full.h, full, thumb });
    if (photos.length >= MAX_PHOTOS) break;
  }
  return { api: 'cloudkit', photos };
}

/**
 * List an album. The API matching the link format is tried first; if it
 * says the album doesn't exist there (or answers garbage), the other one is
 * tried, so either link format works for either kind of album.
 */
export async function fetchAlbum(ref: AlbumRef, fetchImpl: FetchLike = fetch): Promise<AlbumListing> {
  const order =
    ref.form === 'sharedalbum' ? [fetchWebstream, fetchCloudKitShare] : [fetchCloudKitShare, fetchWebstream];
  let first: unknown = null;
  for (const fn of order) {
    try {
      return await fn(ref.token, fetchImpl);
    } catch (err) {
      first ??= err;
    }
  }
  throw first instanceof AlbumError ? first : new AlbumError('album fetch failed');
}

/** Download image bytes from an Apple content host (size-capped, no redirects to other hosts). */
export async function downloadImage(
  url: string,
  fetchImpl: FetchLike = fetch,
  maxBytes = 25 * 1024 * 1024,
): Promise<{ contentType: string; body: Buffer }> {
  if (!isAppleContentUrl(url)) throw new AlbumError('refusing non-Apple image URL', 403);
  const res = await timedFetch(fetchImpl, url, { redirect: 'follow', headers: { Accept: 'image/*' } });
  if (res.url && !isAppleContentUrl(res.url)) throw new AlbumError('image redirected off Apple hosts', 403);
  if (!res.ok) throw new AlbumError(`image -> ${res.status}`, res.status);
  const contentType = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  const len = Number(res.headers.get('content-length') ?? '0');
  if (Number.isFinite(len) && len > maxBytes) throw new AlbumError('image too large', 413);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new AlbumError('image too large', 413);
  return { contentType, body: buf };
}
