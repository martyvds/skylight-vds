import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  ACTIVE_VIEW_OPTIONS,
  configuredEntities,
  helperEntities,
  objectId,
  publicConfig,
  resolveCalendars,
  type CalendarEntity,
  type DashboardConfig,
  type RuntimeConfig,
} from './config.js';
import {
  formatCalendarEvent,
  formatControls,
  formatHelpers,
  formatHomeInfoItem,
  formatPerson,
  formatTodoItem,
  formatWeather,
  sortEvents,
  type CalendarEventOut,
} from './format.js';
import { HaError, type HaClient, type HaState, type TodoStatus } from './ha/types.js';
import { resolveCalendarRange } from './calendarRange.js';
import { fetchForecastWithFallback, mergeForecastDaily, type ForecastTypeCache } from './weather.js';

export const VERSION = '0.1.3';

/** How long resolved HA metadata (time zone, auto calendar list) is reused. */
const TIME_ZONE_TTL_MS = 60 * 60_000;
const CALENDAR_LIST_TTL_MS = 15_000;

/**
 * Service allowlist: `domain → service → allowed data keys`. The browser may
 * only call these services, only on configured entities of the same domain,
 * and only with these data keys (everything else is dropped).
 */
export const SERVICE_ALLOWLIST: Record<string, Record<string, readonly string[]>> = {
  scene: { turn_on: [] },
  light: { turn_on: ['brightness', 'brightness_pct', 'color_temp_kelvin'], turn_off: [], toggle: [] },
  fan: { turn_on: ['percentage'], turn_off: [], toggle: [] },
  switch: { turn_on: [], turn_off: [], toggle: [] },
  cover: { open_cover: [], close_cover: [], stop_cover: [] },
  lock: { lock: [], unlock: [] },
  climate: {
    set_temperature: ['temperature', 'target_temp_low', 'target_temp_high', 'hvac_mode'],
    set_hvac_mode: ['hvac_mode'],
  },
  media_player: {
    media_play: [],
    media_pause: [],
    media_play_pause: [],
    volume_set: ['volume_level'],
    volume_up: [],
    volume_down: [],
    volume_mute: ['is_volume_muted'],
  },
  input_boolean: { turn_on: [], turn_off: [], toggle: [] },
  input_select: { select_option: ['option'] },
  todo: { update_item: ['item', 'status'] },
};

/** Domains that appear in the allowlist (kept for docs/tests). */
export const SAFE_SERVICE_DOMAINS = new Set(Object.keys(SERVICE_ALLOWLIST));

type Check = { ok: true } | { ok: false; error: string };

/** Extra per-service rules on top of the domain/service/entity checks. */
function extraServiceChecks(
  d: DashboardConfig,
  domain: string,
  ids: string[],
  data: Record<string, unknown>,
): Check {
  if (domain === 'input_select') {
    // Only the configured active_view helper, and only its known options.
    if (!d.helpers.active_view || ids.some((id) => id !== d.helpers.active_view)) {
      return { ok: false, error: 'input_select is only allowed for the active_view helper' };
    }
    if (typeof data.option !== 'string' || !(ACTIVE_VIEW_OPTIONS as readonly string[]).includes(data.option)) {
      return { ok: false, error: `option must be one of ${ACTIVE_VIEW_OPTIONS.join(', ')}` };
    }
  }
  if (domain === 'input_boolean') {
    const helpers = new Set([d.helpers.night_dim, d.helpers.kiosk_screensaver]);
    if (ids.some((id) => !helpers.has(id) && !d.homeInfo.some((h) => h.entity_id === id))) {
      return { ok: false, error: 'input_boolean is only allowed for configured helpers' };
    }
  }
  if (domain === 'todo') {
    if (ids.some((id) => !d.todos.some((t) => t.entity_id === id))) {
      return { ok: false, error: 'todo list not configured' };
    }
    if (typeof data.item !== 'string' || (data.status !== 'completed' && data.status !== 'needs_action')) {
      return { ok: false, error: 'todo.update_item needs item and status (completed | needs_action)' };
    }
  }
  return { ok: true };
}

export interface AppDeps {
  config: RuntimeConfig;
  ha: HaClient;
  startedAt?: number;
  /** Clock (tests). */
  now?: () => number;
}

type Handler = (req: Request, res: Response) => Promise<unknown>;
const wrap =
  (fn: Handler) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };

export function createApp({ config, ha, startedAt = Date.now(), now = Date.now }: AppDeps) {
  const app = express();
  const d = config.dashboard;
  const demo = config.demo;
  const allowed = configuredEntities(d);

  app.disable('x-powered-by');
  app.use(express.json({ limit: '32kb' }));
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  async function statesFor(ids: string[]): Promise<Map<string, HaState>> {
    const want = new Set(ids);
    const all = await ha.getStates();
    const m = new Map<string, HaState>();
    for (const s of all) if (want.has(s.entity_id)) m.set(s.entity_id, s);
    return m;
  }

  /** HA time zone (GET /api/config), cached; undefined = server local time. */
  let tz: { value: string | undefined; at: number } | null = null;
  async function haTimeZone(): Promise<string | undefined> {
    if (tz && now() - tz.at < TIME_ZONE_TTL_MS) return tz.value;
    try {
      const cfg = await ha.getCoreConfig();
      tz = { value: cfg.time_zone || undefined, at: now() };
      return tz.value;
    } catch {
      return tz?.value; // retry next request; keep any previous value
    }
  }

  /**
   * Effective calendar list, resolved per request (short cache) so calendars
   * added in HA show up without restarting. Falls back to the last good list
   * (or the explicit one) when HA states can't be read.
   */
  let calCache: { list: CalendarEntity[]; at: number } | null = null;
  async function currentCalendars(): Promise<CalendarEntity[]> {
    if (!d.calendars_auto) return d.calendars;
    if (calCache && now() - calCache.at < CALENDAR_LIST_TTL_MS) return calCache.list;
    try {
      const list = resolveCalendars(d, await ha.getStates());
      calCache = { list, at: now() };
      return list;
    } catch {
      return calCache?.list ?? d.calendars;
    }
  }

  const forecastTypes: ForecastTypeCache = new Map();

  /* ----------------------------- health / config ----------------------------- */

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      demo,
      mode: config.ha.mode,
      haConnected: ha.isConnected(),
      version: VERSION,
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    });
  });

  app.get(
    '/api/config',
    wrap(async (_req, res) => {
      res.json(publicConfig(config, await currentCalendars()));
    }),
  );

  /* --------------------------------- weather --------------------------------- */

  app.get(
    '/api/weather',
    wrap(async (_req, res) => {
      if (!d.weather) return res.status(404).json({ demo, error: 'weather not configured' });
      const { entity_id: entity, forecast: requested } = d.weather;
      const [state, timeZone] = await Promise.all([ha.getState(entity), haTimeZone()]);
      const { type, forecast } = await fetchForecastWithFallback(ha, entity, requested, state, forecastTypes);
      res.json({
        demo,
        updatedAt: new Date().toISOString(),
        ...formatWeather(entity, state, forecast),
        forecastType: type,
        timeZone: timeZone ?? null,
        daily: mergeForecastDaily(forecast, { type: type ?? requested, timeZone }),
      });
    }),
  );

  /* -------------------------------- calendar --------------------------------- */

  app.get(
    '/api/calendar',
    wrap(async (req, res) => {
      // No params: today + calendarDays (Home card). ?start=&end=: that range (Calendar view).
      const range = resolveCalendarRange(req.query as Record<string, unknown>, d.calendarDays, new Date(now()));
      if (!range.ok) return res.status(400).json({ demo, error: range.error });
      const { start, end } = range;
      const errors: string[] = [];
      const calendars = await currentCalendars();
      const results = await Promise.all(
        calendars.map(async (cal) => {
          try {
            const evs = await ha.getCalendarEvents(cal.entity_id, start, end);
            return evs.map((ev, i) => formatCalendarEvent(cal, ev, i));
          } catch {
            errors.push(cal.entity_id);
            return [] as CalendarEventOut[];
          }
        }),
      );
      if (calendars.length > 0 && errors.length === calendars.length) {
        throw new HaError('All calendars failed to load', 502);
      }
      res.json({
        demo,
        start: start.toISOString(),
        end: end.toISOString(),
        events: sortEvents(results.flat()),
        errors,
        calendars,
      });
    }),
  );

  /* ---------------------------------- todos ---------------------------------- */

  app.get(
    '/api/todos',
    wrap(async (_req, res) => {
      const lists = await Promise.all(
        d.todos.map(async (t) => {
          try {
            const items = await ha.getTodoItems(t.entity_id);
            return { entity_id: t.entity_id, label: t.label, person: t.person, items: items.map(formatTodoItem), error: null };
          } catch (err) {
            return { entity_id: t.entity_id, label: t.label, person: t.person, items: [], error: (err as Error).message };
          }
        }),
      );
      if (lists.length > 0 && lists.every((l) => l.error)) throw new HaError('All todo lists failed to load');
      res.json({ demo, lists });
    }),
  );

  app.post(
    '/api/todos/:entityId/toggle',
    wrap(async (req, res) => {
      const entityId = req.params.entityId!;
      if (!d.todos.some((t) => t.entity_id === entityId)) {
        return res.status(403).json({ error: 'todo list not configured' });
      }
      const body = (req.body ?? {}) as { uid?: unknown; completed?: unknown; status?: unknown };
      if (typeof body.uid !== 'string' || body.uid.length === 0) {
        return res.status(400).json({ error: 'uid is required' });
      }
      let status: TodoStatus;
      if (body.status === 'completed' || body.status === 'needs_action') status = body.status;
      else if (typeof body.completed === 'boolean') status = body.completed ? 'completed' : 'needs_action';
      else return res.status(400).json({ error: 'completed (boolean) or status is required' });
      await ha.updateTodoItem(entityId, body.uid, status);
      res.json({ ok: true, demo, entity_id: entityId, uid: body.uid, status });
    }),
  );

  /* --------------------------------- cameras --------------------------------- */

  app.get(
    '/api/cameras/:id',
    wrap(async (req, res) => {
      const id = req.params.id!;
      // Configured id first, then the full entity id, then its object id.
      const cam =
        d.cameras.find((c) => c.id === id) ??
        d.cameras.find((c) => c.entity_id === id) ??
        d.cameras.find((c) => objectId(c.entity_id) === id);
      if (!cam) return res.status(404).json({ error: 'camera not configured' });
      const snap = await ha.getCameraSnapshot(cam.entity_id);
      res.setHeader('Content-Type', snap.contentType);
      res.setHeader('Cache-Control', 'no-store');
      res.send(snap.body);
    }),
  );

  /* ----------------------------- home info / controls ----------------------------- */

  const helperIds = helperEntities(d);

  app.get(
    '/api/helpers',
    wrap(async (_req, res) => {
      const states = await statesFor(helperIds);
      res.json({ demo, entities: d.helpers, helpers: formatHelpers(d, states) });
    }),
  );

  app.get(
    '/api/home-info',
    wrap(async (_req, res) => {
      const states = await statesFor([
        ...[d.homeInfo, d.covers, d.locks, d.obstruction_sensors, d.telemetry_sensors, d.safety_sensors, d.persons]
          .flat()
          .map((e) => e.entity_id),
        ...helperIds,
      ]);
      const get = (id: string) => states.get(id) ?? null;
      res.json({
        demo,
        items: d.homeInfo.map((h) => formatHomeInfoItem(h, get(h.entity_id))),
        garage: {
          covers: d.covers.map((c) => formatHomeInfoItem(c, get(c.entity_id))),
          obstruction_sensors: d.obstruction_sensors.map((o) => formatHomeInfoItem(o, get(o.entity_id), 'obstruction')),
        },
        locks: d.locks.map((l) => formatHomeInfoItem(l, get(l.entity_id))),
        telemetry_sensors: d.telemetry_sensors.map((t) => formatHomeInfoItem(t, get(t.entity_id))),
        safety_sensors: d.safety_sensors.map((t) => formatHomeInfoItem(t, get(t.entity_id), 'safety')),
        persons: d.persons.map((p) => formatPerson(p, get(p.entity_id))),
        helpers: formatHelpers(d, states),
        cameras: d.cameras.map((c) => ({ id: c.id, label: c.label, refreshSeconds: c.refreshSeconds })),
      });
    }),
  );

  app.get(
    '/api/controls',
    wrap(async (_req, res) => {
      const states = await statesFor(
        [d.scenes, d.lights, d.fans, d.media_players, d.climate, d.covers, d.locks, d.obstruction_sensors]
          .flat()
          .map((e) => e.entity_id),
      );
      res.json({ demo, ...formatControls(d, states) });
    }),
  );

  /* -------------------------- allowlisted service proxy -------------------------- */

  app.post(
    '/api/ha/service',
    wrap(async (req, res) => {
      const body = (req.body ?? {}) as {
        domain?: unknown;
        service?: unknown;
        entityId?: unknown;
        data?: unknown;
      };
      const domain = typeof body.domain === 'string' ? body.domain : '';
      const service = typeof body.service === 'string' ? body.service : '';
      if (!/^[a-z_]+$/.test(domain) || !/^[a-z_]+$/.test(service)) {
        return res.status(400).json({ error: 'domain and service are required' });
      }
      const services = Object.prototype.hasOwnProperty.call(SERVICE_ALLOWLIST, domain)
        ? SERVICE_ALLOWLIST[domain]!
        : null;
      if (!services) {
        return res.status(403).json({ error: `domain "${domain}" is not allowed` });
      }
      const allowedKeys = Object.prototype.hasOwnProperty.call(services, service) ? services[service]! : null;
      if (!allowedKeys) {
        return res.status(403).json({ error: `service "${domain}.${service}" is not allowed` });
      }
      const rawData =
        body.data && typeof body.data === 'object' && !Array.isArray(body.data)
          ? (body.data as Record<string, unknown>)
          : {};
      const rawIds = body.entityId ?? rawData.entity_id;
      const ids = ([] as unknown[]).concat(rawIds ?? []);
      if (ids.length === 0 || !ids.every((x): x is string => typeof x === 'string')) {
        return res.status(400).json({ error: 'entityId is required' });
      }
      for (const id of ids) {
        if (!allowed.has(id)) return res.status(403).json({ error: `entity "${id}" is not configured` });
        if (id.split('.')[0] !== domain) {
          return res.status(403).json({ error: `entity "${id}" does not belong to domain "${domain}"` });
        }
      }
      // Only pass through the data keys this service needs. This also keeps
      // callers from targeting areas/devices/labels through the payload.
      const data: Record<string, unknown> = {};
      for (const k of allowedKeys) if (rawData[k] !== undefined) data[k] = rawData[k];
      const extra = extraServiceChecks(d, domain, ids, data);
      if (!extra.ok) return res.status(403).json({ error: extra.error });
      data.entity_id = ids.length === 1 ? ids[0] : ids;
      await ha.callService(domain, service, data);
      res.json({ ok: true, demo });
    }),
  );

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'not found' });
  });

  /* ------------------------------ static web app ------------------------------ */

  const webDist = config.webDist;
  if (webDist && fs.existsSync(path.join(webDist, 'index.html'))) {
    app.use(express.static(webDist, { index: false, maxAge: '1h' }));
    app.get('*', (req, res, next) => {
      if (req.path === '/ws') return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(webDist, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res
        .type('text/plain')
        .send('Skylight Dashboard BFF is running. Web UI not built (run `npm run build` or use the Vite dev server).');
    });
  }

  /* --------------------------------- errors --------------------------------- */

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HaError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err && typeof err === 'object' && (err as { type?: string }).type === 'entity.parse.failed') {
      res.status(400).json({ error: 'invalid JSON body' });
      return;
    }
    console.error('[server] unhandled error', err);
    res.status(500).json({ error: 'internal error' });
  });

  return app;
}
