import type { Express, NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { DEFAULT_SCREEN_ID, type DashboardConfig, type ScreenConfig } from '../config.js';
import type { HaClient } from '../ha/types.js';
import type { Broadcaster, SettingsMessage } from '../broadcast.js';
import { PackageDismissError, type PackageMonitor } from '../package.js';
import type { ScreenActions } from './actions.js';
import { capabilitiesOf, defaultsFor, effectiveSettings, type Capabilities, type EffectiveSettings } from './schedule.js';
import { settingsPatchSchema, type ScreenSettings, type SettingsStore } from './store.js';
import { statusBrightnessPct, statusFlag } from './deviceStatus.js';
export { statusBrightnessPct };

/** Minimum gap between test actions on one screen. */
export const TEST_COOLDOWN_MS = 3_000;

export interface ScreenStatus {
  entity_id: string;
  state: string | null;
  /** Numeric `brightness` attribute when the entity has one. */
  brightness: number | null;
  /** The tablet's current brightness as 0-100 (null = unknown). See statusBrightnessPct. */
  brightnessPct: number | null;
  /** Device-reported screen power (null = unknown). */
  screenOn?: boolean | null;
  /** Device-reported screensaver state (null = unknown). */
  screensaverActive?: boolean | null;
}

/** GET/PUT /api/settings response. Never contains service strings. */
export interface SettingsResponse {
  demo: boolean;
  screen: string;
  label: string;
  screens: Array<{ id: string; label: string }>;
  settings: ScreenSettings;
  defaults: EffectiveSettings;
  effective: EffectiveSettings;
  capabilities: Capabilities;
  status?: ScreenStatus | null;
  updatedAt: string | null;
  /** PUT only: the brightness could not be applied (the setting is still saved). */
  applyError?: string;
}

export function settingsMessage(d: Pick<DashboardConfig, 'screensaver'> & Partial<Pick<DashboardConfig, 'defaultBrightness' | 'screens'>>, store: SettingsStore, screenId: string): SettingsMessage {
  const eff = effectiveSettings(store.get(screenId), defaultsFor(d, d.screens?.find((s) => s.id === screenId)));
  return {
    type: 'settings',
    screen: screenId,
    effective: {
      screensaverIntervalSeconds: eff.screensaverIntervalSeconds,
      screensaverIdleMinutes: eff.screensaverIdleMinutes,
    },
    updatedAt: store.updatedAt(screenId),
  };
}

export interface SettingsRouteDeps {
  dashboard: DashboardConfig;
  demo: boolean;
  ha: Pick<HaClient, 'getState'>;
  store: SettingsStore;
  actions: ScreenActions;
  packages: PackageMonitor;
  broadcaster: Broadcaster;
  now?: () => number;
  log?: (msg: string) => void;
}

const testSchema = z
  .object({
    action: z.enum(['brightness', 'screen_cycle']),
    brightness: z.number().int().min(0).max(100).optional(),
  })
  .strict();

type Handler = (req: Request, res: Response) => Promise<unknown>;
const wrap =
  (fn: Handler) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };

const issues = (e: z.ZodError) => e.issues.map((i) => `${i.path.join('.') || '(body)'}: ${i.message}`).join('; ');

export function mountSettingsRoutes(app: Express, deps: SettingsRouteDeps): void {
  const { dashboard: d, store, actions, broadcaster } = deps;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((m: string) => console.warn(m));
  const lastTest = new Map<string, number>();
  const cycling = new Set<string>();

  function screenFor(req: Request): ScreenConfig | null {
    const q = req.query.screen;
    const id = typeof q === 'string' && q !== '' ? q : DEFAULT_SCREEN_ID;
    return d.screens.find((s) => s.id === id) ?? null;
  }

  async function statusOf(screen: ScreenConfig): Promise<ScreenStatus | null> {
    if (!screen.statusEntity) return null;
    let st = null;
    try {
      st = await deps.ha.getState(screen.statusEntity);
    } catch {
      /* show as unknown */
    }
    const b = st?.attributes?.brightness;
    const screenOn = statusFlag(st, 'screen_on');
    const screensaverActive = statusFlag(st, 'screensaver_active');
    return {
      entity_id: screen.statusEntity,
      state: st?.state ?? null,
      brightness: typeof b === 'number' && Number.isFinite(b) ? b : null,
      brightnessPct: statusBrightnessPct(screen.statusEntity, st, screen.brightnessMax),
      ...(screenOn !== null ? { screenOn } : {}),
      ...(screensaverActive !== null ? { screensaverActive } : {}),
    };
  }

  async function response(screen: ScreenConfig): Promise<SettingsResponse> {
    const saved = store.get(screen.id);
    const defaults = defaultsFor(d, screen);
    const caps = capabilitiesOf(screen);
    return {
      demo: deps.demo,
      screen: screen.id,
      label: screen.label,
      screens: d.screens.map((s) => ({ id: s.id, label: s.label })),
      settings: saved,
      defaults,
      effective: effectiveSettings(saved, defaults),
      capabilities: caps,
      ...(caps.status ? { status: await statusOf(screen) } : {}),
      updatedAt: store.updatedAt(screen.id),
    };
  }

  const unknown = (res: Response) => res.status(404).json({ error: 'screen not configured' });

  app.get(
    '/api/settings',
    wrap(async (req, res) => {
      const screen = screenFor(req);
      if (!screen) return unknown(res);
      res.json(await response(screen));
    }),
  );

  app.put(
    '/api/settings',
    wrap(async (req, res) => {
      const screen = screenFor(req);
      if (!screen) return unknown(res);
      const parsed = settingsPatchSchema.safeParse(req.body ?? {});
      if (!parsed.success) return res.status(400).json({ error: issues(parsed.error) });
      store.update(screen.id, parsed.data);
      broadcaster.publish(settingsMessage(d, store, screen.id));
      let applyError: string | undefined;
      if (typeof parsed.data.brightness === 'number' && screen.brightness) {
        try {
          await actions.setBrightness(screen, parsed.data.brightness);
        } catch (err) {
          applyError = 'could not set the brightness';
          log(`[screens] ${screen.id}: brightness failed: ${(err as Error).message}`);
        }
      }
      res.json({ ...(await response(screen)), ...(applyError ? { applyError } : {}) });
    }),
  );

  app.post(
    '/api/settings/test',
    wrap(async (req, res) => {
      const screen = screenFor(req);
      if (!screen) return unknown(res);
      const parsed = testSchema.safeParse(req.body ?? {});
      if (!parsed.success) return res.status(400).json({ error: issues(parsed.error) });
      const { action } = parsed.data;
      if (action === 'brightness' && !screen.brightness) {
        return res.status(409).json({ error: 'no brightness service configured for this screen' });
      }
      if (action === 'screen_cycle' && (!screen.screenOff || !screen.screenOn)) {
        return res.status(409).json({ error: 'screen on/off services are not configured for this screen' });
      }
      const t = now();
      const prev = lastTest.get(screen.id);
      if (cycling.has(screen.id) || (prev !== undefined && t - prev < TEST_COOLDOWN_MS)) {
        res.setHeader('Retry-After', '3');
        return res.status(429).json({ error: 'a test is already running; try again in a moment' });
      }
      lastTest.set(screen.id, t);
      const saved = store.get(screen.id);
      if (action === 'brightness') {
        const brightness = parsed.data.brightness ?? effectiveSettings(saved, defaultsFor(d, screen)).brightness;
        await actions.setBrightness(screen, brightness);
        return res.json({ ok: true, demo: deps.demo, action, brightness });
      }
      // Screen-on after the cycle: saved brightness, else this screen's default.
      const onBrightness = saved.brightness ?? defaultsFor(d, screen).brightness;
      // Runs ~10 s: answer right away, finish in the background.
      cycling.add(screen.id);
      void actions
        .screenCycle(screen, onBrightness)
        .catch((err) => log(`[screens] ${screen.id}: screen cycle failed: ${(err as Error).message}`))
        .finally(() => {
          cycling.delete(screen.id);
          lastTest.set(screen.id, now());
        });
      res.status(202).json({ ok: true, demo: deps.demo, action, offSeconds: 10 });
    }),
  );

  /* ------------------------------ package pill ------------------------------ */

  app.get(
    '/api/package',
    wrap(async (_req, res) => {
      res.json({ demo: deps.demo, ...(await deps.packages.refresh()) });
    }),
  );

  const dismissPackage = wrap(async (_req, res) => {
    if (!deps.packages.configured) return res.status(404).json({ error: 'package entity not configured' });
    try {
      const st = await deps.packages.requestDismiss();
      return res.json({ demo: deps.demo, ...st });
    } catch (err) {
      if (err instanceof PackageDismissError) return res.status(502).json({ error: err.message });
      throw err;
    }
  });
  app.post('/api/package/dismiss', dismissPackage);
  // Older clients used PUT.
  app.put('/api/package/dismiss', dismissPackage);
}
