import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveHouse3dFile, validateHouse3dPath, type FsLike, type House3dReason } from './path.js';

/** Server-only 3D model settings (RuntimeConfig.house3d). Never sent to the browser. */
export interface House3dSettings {
  /** Configured model path ('' = not configured). */
  path: string;
  /** Allowed roots (HOUSE3D_ALLOWED_ROOTS or /share, /homeassistant, /config). */
  allowedRoots: string[];
  /** Serve the bundled stand-in model when unconfigured (demo mode, unless HOUSE3D_DISABLE_DEMO=1). */
  demoModel: boolean;
}

/** GET /api/house3d/status. */
export interface House3dStatus {
  configured: boolean;
  available: boolean;
  demo: boolean;
  reason?: House3dReason;
}

export type House3dSource = House3dStatus & { file?: string; dir?: string };

/**
 * The generic stand-in model shipped in apps/server/demo. `../../demo` from
 * both src/house3d and dist/house3d; the Docker image copies the folder next
 * to dist/.
 */
export function demoModelPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '../../demo/house3d-demo.html');
}

/** Where the model comes from right now (checked per request: the file may appear later). */
export function resolveHouse3dSource(
  s: House3dSettings,
  f: FsLike = fs,
  demoFile: string = demoModelPath(),
): House3dSource {
  if (s.path.trim() === '') {
    if (s.demoModel) {
      try {
        if (f.statSync(demoFile).isFile()) {
          return { configured: false, available: true, demo: true, file: demoFile, dir: path.dirname(demoFile) };
        }
      } catch {
        /* demo file missing: report unconfigured */
      }
    }
    return { configured: false, available: false, demo: false, reason: 'not-configured' };
  }
  const r = resolveHouse3dFile(s.path, s.allowedRoots, f);
  if (!r.ok) return { configured: true, available: false, demo: false, reason: r.reason };
  return { configured: true, available: true, demo: false, file: r.file, dir: r.dir };
}

/** UI-safe projection (no paths). */
export function publicHouse3dStatus(src: House3dSource): House3dStatus {
  const out: House3dStatus = { configured: src.configured, available: src.available, demo: src.demo };
  if (src.reason) out.reason = src.reason;
  return out;
}

/** Boot-time warning for a configured but invalid path (never echoes the path). */
export function house3dWarning(s: House3dSettings): string | null {
  if (s.path.trim() === '') return null;
  const v = validateHouse3dPath(s.path, s.allowedRoots);
  return v.ok ? null : v.message;
}
