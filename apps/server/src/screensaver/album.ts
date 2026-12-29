/**
 * iCloud shared album links.
 *
 * Two public link formats exist:
 *
 * - `https://www.icloud.com/sharedalbum/#<token>`: classic Shared Albums
 *   (the "shared streams" web API, see icloud.ts `fetchWebstream`).
 * - `https://photos.icloud.com/shared/album/<token>`: newer links, served by
 *   a CloudKit public share (see icloud.ts `fetchCloudKitShare`).
 *
 * Both are accepted over http or https, with or without `www.`, trailing
 * slashes, a query string, a locale segment (`/sharedalbum/en-us/#…`) or a
 * leading `#/`. The token itself is a secret-ish capability: it is never
 * logged and never sent to the browser.
 */

export type AlbumForm = 'sharedalbum' | 'shared-album';

export interface AlbumRef {
  /** Which link format it came from (decides which API is tried first). */
  form: AlbumForm;
  token: string;
}

const TOKEN_RE = /^[A-Za-z0-9_-]{8,128}$/;

/** Parse a shared album link. Returns null for anything that isn't one. */
export function parseAlbumUrl(input: unknown): AlbumRef | null {
  if (typeof input !== 'string') return null;
  const raw = input.trim();
  if (raw === '' || raw.length > 512 || /\s/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password || (url.port && url.port !== '443' && url.port !== '80')) return null;
  const host = url.hostname.toLowerCase();
  const segs = url.pathname.split('/').filter(Boolean);

  if (host === 'www.icloud.com' || host === 'icloud.com') {
    // /sharedalbum/#<token> or /sharedalbum/<locale>/#<token>
    if (segs[0]?.toLowerCase() !== 'sharedalbum' || segs.length > 2) return null;
    if (segs.length === 2 && !/^[a-z]{2}(-[a-z]{2,4})?$/i.test(segs[1]!)) return null;
    const token = url.hash.replace(/^#\/?/, '').split(/[;/?&]/)[0] ?? '';
    return TOKEN_RE.test(token) ? { form: 'sharedalbum', token } : null;
  }

  if (host === 'photos.icloud.com') {
    // /shared/album/<token>
    if (segs.length !== 3 || segs[0]!.toLowerCase() !== 'shared' || segs[1]!.toLowerCase() !== 'album') return null;
    const token = segs[2]!;
    return TOKEN_RE.test(token) ? { form: 'shared-album', token } : null;
  }

  return null;
}

/** Validation result for config loading: never echoes the URL back. */
export function validateAlbumUrl(input: unknown): { ref: AlbumRef | null; warning: string | null } {
  if (input === undefined || input === null || (typeof input === 'string' && input.trim() === '')) {
    return { ref: null, warning: null };
  }
  const ref = parseAlbumUrl(input);
  if (ref) return { ref, warning: null };
  return {
    ref: null,
    warning:
      'screensaver_album_url is not an iCloud shared album link ' +
      '(expected https://www.icloud.com/sharedalbum/#<token> or https://photos.icloud.com/shared/album/<token>); photos are disabled',
  };
}
