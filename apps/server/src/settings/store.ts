import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { normalizeHm } from '../config.js';

/**
 * Persistent dashboard state in /data/settings.json (SETTINGS_PATH
 * overrides): per-screen settings, scheduler last-fired markers, and the
 * package pill markers. Zod-validated on load; a corrupt file is logged and
 * replaced by defaults (never a crash). Writes are atomic: a temp file in the
 * same directory, fsync, rename.
 */

const hm = z.string().transform((v, ctx) => {
  const t = normalizeHm(v);
  if (t === null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'must be HH:MM (24 h)' });
    return z.NEVER;
  }
  return t;
});
const pct = z.number().int().min(0).max(100);

/** Fields a PUT /api/settings may change; null resets an override. */
export const settingsPatchSchema = z
  .object({
    brightness: pct.nullable(),
    screensaverIntervalSeconds: z.number().int().min(5).max(3600).nullable(),
    screensaverIdleMinutes: z.number().int().min(0).max(1440).nullable(),
    dimLevel: pct.nullable(),
    dimStart: hm.nullable(),
    dimEnd: hm.nullable(),
    screenOffEnabled: z.boolean(),
    screenOffTime: hm,
    screenOnEnabled: z.boolean(),
    screenOnTime: hm,
  })
  .partial()
  .strict();
export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

export interface ScreenSettings {
  /** Saved screen brightness 0-100 (null = not set; scheduled restores use 100). */
  brightness: number | null;
  /** Overrides screensaver_interval_seconds. */
  screensaverIntervalSeconds: number | null;
  /** Overrides screensaver_idle_minutes (0 = never). */
  screensaverIdleMinutes: number | null;
  /** Night dim brightness 0-100 (null = no scheduled dimming). */
  dimLevel: number | null;
  /** null = screensaver_quiet_start. */
  dimStart: string | null;
  /** null = screensaver_quiet_end. */
  dimEnd: string | null;
  screenOffEnabled: boolean;
  screenOffTime: string;
  screenOnEnabled: boolean;
  screenOnTime: string;
}

export const DEFAULT_SCREEN_SETTINGS: Readonly<ScreenSettings> = Object.freeze({
  brightness: null,
  screensaverIntervalSeconds: null,
  screensaverIdleMinutes: null,
  dimLevel: null,
  dimStart: null,
  dimEnd: null,
  screenOffEnabled: false,
  screenOffTime: '23:00',
  screenOnEnabled: false,
  screenOnTime: '06:30',
});

const screenRecordSchema = settingsPatchSchema.strip().extend({ updatedAt: z.string().nullable().optional() });

const fileSchema = z.object({
  version: z.literal(1).optional(),
  screens: z.record(z.unknown()).optional(),
  scheduler: z.object({ lastFired: z.record(z.string()).optional() }).optional(),
  package: z
    .object({
      lastSeen: z.string().nullable().optional(),
      dismissedAt: z.string().nullable().optional(),
      expiredAt: z.string().nullable().optional(),
    })
    .optional(),
});

export interface PackageMarkers {
  /** Timestamp of the last detection seen (ISO). */
  lastSeen: string | null;
  /** When the pill was last dismissed (ISO). */
  dismissedAt: string | null;
  /** Timestamp of the last detection that expired (ISO). */
  expiredAt: string | null;
}

interface StoredScreen extends ScreenSettings {
  updatedAt: string | null;
}

/**
 * Where settings.json lives: SETTINGS_PATH, else /data (the add-on's
 * persistent folder) when it is writable, else the OS temp dir (same
 * fallback as the screensaver cache).
 */
export function resolveSettingsPath(
  env: NodeJS.ProcessEnv = process.env,
  probe: { exists: (p: string) => boolean; writable: (p: string) => boolean } = {
    exists: (p) => fs.existsSync(p),
    writable: (p) => {
      try {
        fs.accessSync(p, fs.constants.W_OK);
        return true;
      } catch {
        return false;
      }
    },
  },
): string {
  if (env.SETTINGS_PATH) return env.SETTINGS_PATH;
  if (probe.exists('/data') && probe.writable('/data')) return '/data/settings.json';
  return path.join(os.tmpdir(), 'skylight-dashboard', 'settings.json');
}

/** Write `text` to `file` atomically (temp file in the same dir, fsync, rename). */
export function atomicWriteFileSync(file: string, text: string): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmp, 'w', 0o600);
    fs.writeFileSync(fd, text);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, file);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw err;
  }
  // Persist the rename itself (best effort; not supported everywhere).
  try {
    const dfd = fs.openSync(dir, 'r');
    try {
      fs.fsyncSync(dfd);
    } finally {
      fs.closeSync(dfd);
    }
  } catch {
    /* ignore */
  }
}

export interface SettingsStoreOptions {
  /** null = in memory only (tests, createApp default). */
  path: string | null;
  log?: (msg: string) => void;
  now?: () => number;
}

export class SettingsStore {
  readonly path: string | null;
  private readonly log: (msg: string) => void;
  private readonly now: () => number;
  private screens = new Map<string, StoredScreen>();
  private lastFired: Record<string, string> = {};
  private pkg: PackageMarkers = { lastSeen: null, dismissedAt: null, expiredAt: null };

  constructor(opts: SettingsStoreOptions) {
    this.path = opts.path;
    this.log = opts.log ?? ((m) => console.warn(m));
    this.now = opts.now ?? Date.now;
    this.load();
  }

  private load(): void {
    if (!this.path) return;
    let text: string;
    try {
      text = fs.readFileSync(this.path, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.log(`[settings] could not read ${this.path}: ${(err as Error).message}; using defaults`);
      }
      return;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      this.log(`[settings] ${this.path} is not valid JSON; using defaults`);
      return;
    }
    const parsed = fileSchema.safeParse(raw);
    if (!parsed.success) {
      this.log(`[settings] ${this.path} has an unexpected shape; using defaults`);
      return;
    }
    const f = parsed.data;
    for (const [id, rec] of Object.entries(f.screens ?? {})) {
      const r = screenRecordSchema.safeParse(rec);
      if (!r.success) {
        this.log(`[settings] ignoring invalid settings for screen "${id.slice(0, 40)}"`);
        continue;
      }
      const { updatedAt, ...rest } = r.data;
      this.screens.set(id, { ...DEFAULT_SCREEN_SETTINGS, ...rest, updatedAt: updatedAt ?? null });
    }
    this.lastFired = { ...(f.scheduler?.lastFired ?? {}) };
    this.pkg = {
      lastSeen: f.package?.lastSeen ?? null,
      dismissedAt: f.package?.dismissedAt ?? null,
      expiredAt: f.package?.expiredAt ?? null,
    };
  }

  private save(): void {
    if (!this.path) return;
    const screens: Record<string, StoredScreen> = {};
    for (const [id, s] of this.screens) screens[id] = s;
    const body = { version: 1, screens, scheduler: { lastFired: this.lastFired }, package: this.pkg };
    try {
      atomicWriteFileSync(this.path, JSON.stringify(body, null, 2) + '\n');
    } catch (err) {
      // Keep running with the in-memory copy.
      this.log(`[settings] could not write ${this.path}: ${(err as Error).message}`);
    }
  }

  /** Saved settings of a screen (defaults when never saved). */
  get(screenId: string): ScreenSettings {
    const s = this.screens.get(screenId);
    if (!s) return { ...DEFAULT_SCREEN_SETTINGS };
    const { updatedAt: _u, ...rest } = s;
    return rest;
  }

  updatedAt(screenId: string): string | null {
    return this.screens.get(screenId)?.updatedAt ?? null;
  }

  /** Apply a validated patch to one screen and persist. */
  update(screenId: string, patch: SettingsPatch): ScreenSettings {
    const cur = this.get(screenId);
    const next: StoredScreen = { ...cur, ...patch, updatedAt: new Date(this.now()).toISOString() };
    this.screens.set(screenId, next);
    this.save();
    return this.get(screenId);
  }

  lastFiredFor(key: string): string | null {
    return this.lastFired[key] ?? null;
  }

  markFired(key: string, minuteKey: string): void {
    if (this.lastFired[key] === minuteKey) return;
    this.lastFired[key] = minuteKey;
    this.save();
  }

  packageMarkers(): PackageMarkers {
    return { ...this.pkg };
  }

  updatePackage(patch: Partial<PackageMarkers>): void {
    const next = { ...this.pkg, ...patch };
    if (next.lastSeen === this.pkg.lastSeen && next.dismissedAt === this.pkg.dismissedAt && next.expiredAt === this.pkg.expiredAt) {
      return;
    }
    this.pkg = next;
    this.save();
  }
}
