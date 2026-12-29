import fs from 'node:fs';
import path from 'node:path';

/**
 * Path rules for the user-supplied 3D house model (`house3d_path`).
 *
 * The add-on maps `/share` and the HA config folder (`/homeassistant`, often
 * referred to as `/config` by users) read-only. Only files inside those roots
 * may be served, and symlinks must not escape them. Error reasons never
 * contain the configured path, so they are safe to send to the browser.
 */

export const DEFAULT_HOUSE3D_ROOTS: readonly string[] = ['/share', '/homeassistant', '/config'];

export type House3dReason =
  | 'not-configured'
  | 'invalid-path'
  | 'outside-allowed-roots'
  | 'not-found'
  | 'not-a-file';

export type PathCheck = { ok: true; path: string } | { ok: false; reason: House3dReason; message: string };

/** `HOUSE3D_ALLOWED_ROOTS` (comma-separated absolute paths) or the defaults. */
export function parseAllowedRoots(v: string | undefined): string[] {
  if (v === undefined || v.trim() === '') return [...DEFAULT_HOUSE3D_ROOTS];
  const roots = v
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '' && path.posix.isAbsolute(s) && !s.includes('\0'))
    .map((s) => trimSlash(path.posix.normalize(s)))
    .filter((s) => s !== '/');
  return roots.length ? [...new Set(roots)] : [...DEFAULT_HOUSE3D_ROOTS];
}

function trimSlash(p: string): string {
  return p.length > 1 ? p.replace(/\/+$/, '') : p;
}

/** True when `child` is `parent` or inside it (both already normalized/absolute). */
export function isInside(child: string, parent: string, sep: string = path.sep): boolean {
  if (child === parent) return true;
  const base = parent.endsWith(sep) ? parent : parent + sep;
  return child.startsWith(base);
}

/**
 * Static checks on the configured value (no disk access): absolute POSIX
 * path, no NUL, no `..` segments, `.html`/`.htm`, inside an allowed root.
 * Empty = not configured.
 */
export function validateHouse3dPath(raw: string, roots: readonly string[] = DEFAULT_HOUSE3D_ROOTS): PathCheck {
  const p = raw.trim();
  if (p === '') return { ok: false, reason: 'not-configured', message: 'house3d_path is empty' };
  const bad = (message: string): PathCheck => ({ ok: false, reason: 'invalid-path', message });
  if (p.includes('\0')) return bad('house3d_path must not contain NUL bytes');
  if (p.includes('\\')) return bad('house3d_path must be a POSIX path (no backslashes)');
  if (!p.startsWith('/')) return bad('house3d_path must be an absolute path like /share/skylight/house.html');
  if (p.split('/').some((seg) => seg === '..')) return bad('house3d_path must not contain ".." segments');
  if (!/\.html?$/i.test(p)) return bad('house3d_path must point to a .html or .htm file');
  const norm = path.posix.normalize(p);
  if (!roots.some((r) => isInside(norm, r, '/') && norm !== r)) {
    return {
      ok: false,
      reason: 'outside-allowed-roots',
      message: `house3d_path must be inside one of: ${roots.join(', ')}`,
    };
  }
  return { ok: true, path: norm };
}

export interface FsLike {
  realpathSync(p: string): string;
  statSync(p: string): { isFile(): boolean; isDirectory(): boolean };
}

export type ResolvedFile =
  | { ok: true; file: string; dir: string }
  | { ok: false; reason: House3dReason; message: string };

function realOrNull(f: FsLike, p: string): string | null {
  try {
    return f.realpathSync(p);
  } catch {
    return null;
  }
}

/**
 * Resolve a validated path to a real file on disk. `/config/...` falls back
 * to `/homeassistant/...` (the add-on mount point of the HA config folder)
 * when the former doesn't exist. The real path must stay inside the real
 * path of the allowed root it was matched against (blocks symlink escapes).
 */
export function resolveHouse3dFile(
  raw: string,
  roots: readonly string[] = DEFAULT_HOUSE3D_ROOTS,
  f: FsLike = fs,
): ResolvedFile {
  const v = validateHouse3dPath(raw, roots);
  if (!v.ok) return v;
  const candidates = [v.path];
  if (isInside(v.path, '/config', '/') && roots.includes('/homeassistant')) {
    candidates.push('/homeassistant' + v.path.slice('/config'.length));
  }
  let sawEscape = false;
  for (const cand of candidates) {
    const real = realOrNull(f, cand);
    if (real === null) continue;
    const root = roots.find((r) => isInside(cand, r, '/') && cand !== r);
    const realRoot = root ? realOrNull(f, root) : null;
    if (!realRoot || !isInside(real, realRoot) || real === realRoot) {
      sawEscape = true;
      continue;
    }
    let st: { isFile(): boolean };
    try {
      st = f.statSync(real);
    } catch {
      continue;
    }
    if (!st.isFile()) return { ok: false, reason: 'not-a-file', message: 'house3d_path is not a regular file' };
    return { ok: true, file: real, dir: path.dirname(real) };
  }
  if (sawEscape) {
    return { ok: false, reason: 'outside-allowed-roots', message: 'house3d_path resolves outside the allowed folders' };
  }
  return { ok: false, reason: 'not-found', message: 'house3d_path does not exist' };
}

/** Extensions served from the model's folder (models, textures, fonts, scripts, media). */
export const ASSET_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'ico', 'bmp',
  'glb', 'gltf', 'bin', 'obj', 'mtl', 'fbx', 'stl', 'ply', 'drc', 'ktx2', 'basis', 'hdr', 'exr',
  'woff', 'woff2', 'ttf', 'otf',
  'js', 'mjs', 'css', 'json', 'wasm',
  'mp4', 'webm', 'mp3', 'ogg', 'wav', 'm4a',
]);

export type ResolvedAsset = { ok: true; file: string } | { ok: false; status: 400 | 403 | 404; error: string };

/**
 * Resolve `rel` (the URL path after `/assets/`, already percent-decoded)
 * inside `dir` (the real path of the model's folder). Rejects `..`, NUL,
 * backslashes, dotfiles/dot-folders, unknown extensions, the folder itself
 * and anything whose real path leaves the folder.
 */
export function resolveAssetFile(dir: string, rel: string, f: FsLike = fs): ResolvedAsset {
  if (!rel || rel.includes('\0') || rel.includes('\\') || rel.startsWith('/')) {
    return { ok: false, status: 400, error: 'invalid asset path' };
  }
  const segs = rel.split('/');
  if (segs.some((s) => s === '' || s === '.' || s === '..')) return { ok: false, status: 400, error: 'invalid asset path' };
  if (segs.some((s) => s.startsWith('.'))) return { ok: false, status: 403, error: 'hidden files are not served' };
  const ext = (/\.([a-z0-9]+)$/i.exec(rel)?.[1] ?? '').toLowerCase();
  if (!ASSET_EXTENSIONS.has(ext)) return { ok: false, status: 403, error: 'file type not allowed' };
  const joined = path.join(dir, ...segs);
  if (!isInside(joined, dir) || joined === dir) return { ok: false, status: 400, error: 'invalid asset path' };
  const real = realOrNull(f, joined);
  const realDir = realOrNull(f, dir);
  if (real === null || realDir === null) return { ok: false, status: 404, error: 'not found' };
  if (!isInside(real, realDir) || real === realDir) return { ok: false, status: 403, error: 'outside the model folder' };
  try {
    if (!f.statSync(real).isFile()) return { ok: false, status: 404, error: 'not found' };
  } catch {
    return { ok: false, status: 404, error: 'not found' };
  }
  return { ok: true, file: real };
}
