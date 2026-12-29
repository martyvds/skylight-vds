import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { isInside, type FsLike } from './path.js';

/**
 * Three.js is vendored from node_modules (pinned to 0.160.0 in
 * apps/server/package.json) so models that load it from a CDN work offline.
 */
export const THREE_VERSION = '0.160.0';

/** Root of the installed `three` package, or null when it isn't installed. */
export function findThreeRoot(): string | null {
  try {
    const require = createRequire(import.meta.url);
    // `three` resolves to <root>/build/three.cjs (package.json isn't exported).
    return path.resolve(path.dirname(require.resolve('three')), '..');
  } catch {
    return null;
  }
}

const VENDOR_ALLOW = [/^build\/three\.module\.js$/, /^build\/three\.core\.js$/, /^examples\/jsm\/[A-Za-z0-9_\-./]+\.js$/];

export type VendorFile = { ok: true; file: string } | { ok: false; status: 400 | 403 | 404; error: string };

/**
 * Map `rel` (the path after `/vendor/three/`) to a file in the three package.
 * Strict allowlist: build/three.module.js, build/three.core.js and
 * examples/jsm/**.js; no `..`, NUL, backslashes, or symlinks leaving the package.
 */
export function resolveVendorFile(root: string | null, rel: string, f: FsLike = fs): VendorFile {
  if (!root) return { ok: false, status: 404, error: 'three is not installed' };
  if (!rel || rel.includes('\0') || rel.includes('\\')) return { ok: false, status: 400, error: 'invalid path' };
  const segs = rel.split('/');
  if (segs.some((s) => s === '' || s === '.' || s === '..')) return { ok: false, status: 400, error: 'invalid path' };
  if (!rel.endsWith('.js')) return { ok: false, status: 403, error: 'only .js files are served' };
  if (!VENDOR_ALLOW.some((re) => re.test(rel))) return { ok: false, status: 403, error: 'not in the vendor allowlist' };
  let realRoot: string;
  let real: string;
  try {
    realRoot = f.realpathSync(root);
    real = f.realpathSync(path.join(root, ...segs));
  } catch {
    return { ok: false, status: 404, error: 'not found' };
  }
  if (!isInside(real, realRoot) || real === realRoot) return { ok: false, status: 403, error: 'outside the three package' };
  try {
    if (!f.statSync(real).isFile()) return { ok: false, status: 404, error: 'not found' };
  } catch {
    return { ok: false, status: 404, error: 'not found' };
  }
  return { ok: true, file: real };
}
