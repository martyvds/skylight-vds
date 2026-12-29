import { createHash } from 'node:crypto';
import { HaError } from './ha/types.js';

/**
 * Person avatars (`entity_picture`) proxied through the BFF so the tablet
 * never needs an HA token. Only the entity_picture of a configured person is
 * ever fetched (the route enforces that); this module decides *how*:
 *
 * - A path on HA (`/api/...` or `/local/...`) is fetched from the HA core
 *   with the BFF's token.
 * - An absolute http(s) URL on the same origin as HA (standalone mode) is
 *   treated the same way.
 * - Any other absolute http(s) URL (e.g. an avatar service) is fetched
 *   WITHOUT credentials.
 * - Anything else (protocol-relative, `data:`, `file:`, `..`, backslashes,
 *   credentials in the URL, odd characters) is rejected.
 *
 * Redirects are never followed and only raster image types up to
 * MAX_PICTURE_BYTES are accepted (no SVG: it can carry script).
 */

export const MAX_PICTURE_BYTES = 2 * 1024 * 1024;
export const PICTURE_TIMEOUT_MS = 10_000;
export const PICTURE_CONTENT_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

export interface PictureTarget {
  url: string;
  /** Send the HA bearer token (only for HA's own origin). */
  auth: boolean;
}

const HA_PATH_RE = /^\/(api|local)\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*(\?[A-Za-z0-9._~!$&'()*+,;=:@%/?-]*)?$/;

/** HA core base (origin + optional supervisor prefix) from the REST base `<core>/api`. */
export function coreBase(restBase: string): string {
  return restBase.replace(/\/+$/, '').replace(/\/api$/, '');
}

/**
 * Resolve an entity_picture value to a fetch target, or null when it isn't
 * safe to fetch. `restBase` is the HA REST base (e.g. `http://supervisor/core/api`).
 */
export function resolvePicture(picture: unknown, restBase: string): PictureTarget | null {
  if (typeof picture !== 'string') return null;
  const pic = picture.trim();
  if (pic === '' || pic.length > 2048 || pic.includes('\\') || /[\s\u0000-\u001f]/.test(pic)) return null;
  const base = coreBase(restBase);

  if (pic.startsWith('/')) {
    if (pic.startsWith('//') || !HA_PATH_RE.test(pic) || hasDotSegment(pic)) return null;
    if (!base) return null; // demo mode: nothing to fetch from
    let url: URL;
    try {
      url = new URL(base + pic);
    } catch {
      return null;
    }
    if (url.origin !== new URL(base).origin) return null;
    return { url: url.toString(), auth: true };
  }

  let url: URL;
  try {
    url = new URL(pic);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (hasDotSegment(url.pathname)) return null;
  // The token only goes back to HA itself: same origin AND under HA's
  // /api/ or /local/ (below the supervisor prefix, if any).
  let onHa = false;
  if (base) {
    try {
      const b = new URL(base);
      const prefix = b.pathname.replace(/\/+$/, '');
      onHa =
        url.origin === b.origin &&
        (url.pathname.startsWith(`${prefix}/api/`) || url.pathname.startsWith(`${prefix}/local/`));
    } catch {
      onHa = false;
    }
  }
  return { url: url.toString(), auth: onHa };
}

function hasDotSegment(p: string): boolean {
  const path = p.split('?')[0]!;
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return true;
  }
  return decoded.split('/').some((seg) => seg === '..' || seg === '.');
}

/** Normalized MIME type, e.g. "image/jpeg; charset=x" → "image/jpeg". */
export function baseContentType(ct: string | null | undefined): string {
  return (ct ?? '').split(';')[0]!.trim().toLowerCase();
}

export function isAllowedPictureType(ct: string | null | undefined): boolean {
  return PICTURE_CONTENT_TYPES.has(baseContentType(ct));
}

/** Short, stable version token for cache busting (never exposes the picture URL). */
export function pictureVersion(picture: unknown): string | null {
  if (typeof picture !== 'string' || picture.trim() === '') return null;
  return createHash('sha256').update(picture).digest('hex').slice(0, 12);
}

export interface FetchedPicture {
  contentType: string;
  body: Buffer;
}

/**
 * Fetch a resolved picture: no redirects, timeout, allowed types only, size
 * capped while streaming. `token` is only sent when `target.auth` is true.
 */
export async function fetchPicture(
  target: PictureTarget,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<FetchedPicture> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PICTURE_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = { Accept: 'image/jpeg, image/png, image/webp, image/gif' };
    if (target.auth && token) headers.Authorization = `Bearer ${token}`;
    let res: Response;
    try {
      res = await fetchImpl(target.url, { headers, redirect: 'manual', signal: ctrl.signal });
    } catch (err) {
      throw new HaError(`picture fetch failed: ${(err as Error).message}`, 502);
    }
    if (res.status >= 300 && res.status < 400) throw new HaError('picture redirect refused', 502);
    if (!res.ok) throw new HaError(`picture fetch -> ${res.status}`, res.status === 404 ? 404 : 502);
    const ct = res.headers.get('content-type');
    if (!isAllowedPictureType(ct)) throw new HaError('picture content type not allowed', 415);
    const len = Number(res.headers.get('content-length') ?? '0');
    if (Number.isFinite(len) && len > MAX_PICTURE_BYTES) throw new HaError('picture too large', 413);
    const body = await readCapped(res, MAX_PICTURE_BYTES);
    return { contentType: baseContentType(ct), body };
  } finally {
    clearTimeout(timer);
  }
}

async function readCapped(res: Response, max: number): Promise<Buffer> {
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > max) throw new HaError('picture too large', 413);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      void reader.cancel().catch(() => undefined);
      throw new HaError('picture too large', 413);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}
