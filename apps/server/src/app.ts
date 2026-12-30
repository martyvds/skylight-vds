import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  ACTIVE_VIEW_OPTIONS,
  climateCardEntities,
  configuredEntities,
  helperEntities,
  objectId,
  printerEntities,
  publicConfig,
  publicScreensaver,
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
import { HaError, type HaClient, type HaCoreConfig, type HaState, type TodoStatus } from './ha/types.js';
import { resolveCalendarRange } from './calendarRange.js';
import { formatClimate, resolveTemperatureUnit, validateClimateCall } from './climate.js';
import { fetchForecastWithFallback, mergeForecastDaily, type ForecastTypeCache } from './weather.js';
import { isAllowedPictureType, MAX_PICTURE_BYTES, pictureVersion } from './picture.js';
import type { PhotoSize } from './screensaver/image.js';
import { PHOTO_ID_RE, PhotoUnavailableError, ScreensaverService } from './screensaver/service.js';
import { mountHouse3dRoutes } from './house3d/routes.js';
import { Broadcaster } from './broadcast.js';
import { PackageMonitor } from './package.js';
import { ScreenActions } from './settings/actions.js';
import { mountSettingsRoutes } from './settings/routes.js';
import { SettingsStore } from './settings/store.js';

/**
 * Server version from apps/server/package.json (`../package.json` from both
 * src/ and dist/; the Docker image ships it next to dist/). Falls back to the
 * BUILD_VERSION env var, so the health endpoint can't drift from the release.
 */
export function readVersion(env: NodeJS.ProcessEnv = process.env): string {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const pkg = JSON.parse(fs.readFileSync(path.resolve(here, '../package.json'), 'utf8')) as { version?: unknown };
    if (typeof pkg.version === 'string' && pkg.version) return pkg.version;
  } catch {
    /* fall through */
  }
  const b = env.BUILD_VERSION;
  return b && /^\d+\.\d+\.\d+/.test(b) ? b : '0.0.0-dev';
}

export const VERSION = readVersion();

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
  // Only for the configured `locks` list, only with locks_controls, and
  // unlock needs `confirm: true` in the request body (see extraServiceChecks).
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
  service: string,
  ids: string[],
  data: Record<string, unknown>,
  confirmed: boolean,
): Check {
  if (domain === 'lock') {
    if (!d.locks_controls) return { ok: false, error: 'lock controls are disabled (locks_controls: false)' };
    if (ids.some((id) => !d.locks.some((l) => l.entity_id === id))) {
      return { ok: false, error: 'lock services are only allowed for configured locks' };
    }
    if (service === 'unlock' && !confirmed) {
      return { ok: false, error: 'lock.unlock requires confirm: true' };
    }
  }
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
  /** Security log (rejected service calls, refused pictures). Defaults to console.warn. */
  log?: (msg: string) => void;
  /** Photo screensaver source. Defaults to one built from the config (not started). */
  screensaver?: ScreensaverService;
  /** 3D tab: root of the vendored `three` package and the stand-in model (tests). */
  threeRoot?: string | null;
  house3dDemoFile?: string;
  /** Per-screen settings + scheduler/package markers. Defaults to an in-memory store. */
  settingsStore?: SettingsStore;
  /** Screen hardware actions. Defaults to one over `ha` (demo mode only logs). */
  screenActions?: ScreenActions;
  /** Package pill state. Defaults to one over `ha` and the store (not started). */
  packages?: PackageMonitor;
  /** Settings / package messages for /ws. */
  broadcaster?: Broadcaster;
}

type Handler = (req: Request, res: Response) => Promise<unknown>;
const wrap =
  (fn: Handler) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };

export function createApp({
  config,
  ha,
  startedAt = Date.now(),
  now = Date.now,
  log = (m: string) => console.warn(m),
  screensaver = new ScreensaverService({ album: config.dashboard.screensaver.album, demo: config.demo, log }),
  threeRoot,
  house3dDemoFile,
  settingsStore = new SettingsStore({ path: null, log, now }),
  broadcaster = new Broadcaster(),
  screenActions = new ScreenActions({ ha, demo: config.demo, log }),
  packages = new PackageMonitor({
    config: config.dashboard.package,
    ha,
    store: settingsStore,
    now,
    log,
    onChange: (st) => broadcaster.publish({ type: 'package', ...st }),
  }),
}: AppDeps) {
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

  /** HA core config (GET /api/config: time zone, temperature unit), cached; {} = unknown. */
  let core: { value: HaCoreConfig; at: number } | null = null;
  async function haCore(): Promise<HaCoreConfig> {
    if (core && now() - core.at < TIME_ZONE_TTL_MS) return core.value;
    try {
      core = { value: await ha.getCoreConfig(), at: now() };
      return core.value;
    } catch {
      return core?.value ?? {}; // retry next request; keep any previous value
    }
  }
  /** HA time zone; undefined = server local time. */
  async function haTimeZone(): Promise<string | undefined> {
    return (await haCore()).time_zone || undefined;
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

  /* --------------------------------- persons --------------------------------- */

  /** Presence for the header (every view). */
  app.get(
    '/api/persons',
    wrap(async (_req, res) => {
      const states = await statesFor(d.persons.map((p) => p.entity_id));
      res.json({ demo, persons: d.persons.map((p) => formatPerson(p, states.get(p.entity_id) ?? null)) });
    }),
  );

  /** Short-lived cache so every tablet refresh doesn't refetch the avatars. */
  const PICTURE_TTL_MS = 10 * 60_000;
  const pictureCache = new Map<string, { picture: string; contentType: string; body: Buffer; at: number }>();

  /**
   * Avatar proxy. Only configured person.* entities, and only the image their
   * own `entity_picture` points to (resolved and fetched by the HA client,
   * see picture.ts: no redirects, raster types, size cap, no token off-HA).
   */
  app.get(
    '/api/persons/:id/picture',
    wrap(async (req, res) => {
      const id = req.params.id!;
      const person =
        d.persons.find((p) => p.entity_id === id) ?? d.persons.find((p) => objectId(p.entity_id) === id);
      if (!person) {
        log(`[security] picture refused: "${id.slice(0, 80).replace(/[^\x20-\x7e]/g, '?')}" is not a configured person`);
        return res.status(404).json({ error: 'person not configured' });
      }
      const state = await ha.getState(person.entity_id);
      const picture = state?.attributes.entity_picture;
      if (typeof picture !== 'string' || picture.trim() === '') {
        return res.status(404).json({ error: 'no picture' });
      }
      let hit = pictureCache.get(person.entity_id);
      if (!hit || hit.picture !== picture || now() - hit.at > PICTURE_TTL_MS) {
        let img;
        try {
          img = await ha.getEntityPicture(picture);
        } catch (err) {
          if (err instanceof HaError && (err.status === 403 || err.status === 415 || err.status === 413)) {
            log(`[security] picture refused for ${person.entity_id}: ${err.message}`);
          }
          throw err;
        }
        // Defense in depth: re-check what the client returned.
        if (!isAllowedPictureType(img.contentType) || img.body.length > MAX_PICTURE_BYTES) {
          log(`[security] picture refused for ${person.entity_id}: bad type or size`);
          return res.status(415).json({ error: 'picture type not allowed' });
        }
        hit = { picture, contentType: img.contentType.split(';')[0]!.trim().toLowerCase(), body: img.body, at: now() };
        pictureCache.set(person.entity_id, hit);
      }
      res.setHeader('Content-Type', hit.contentType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'");
      res.setHeader('Cache-Control', 'private, max-age=600');
      res.setHeader('ETag', `"${pictureVersion(picture)}"`);
      res.send(hit.body);
    }),
  );

  /* ------------------------------- screensaver ------------------------------- */

  /**
   * Screensaver settings + photo ids. Never contains Apple URLs, guids or
   * the album token: photos are addressed by opaque ids and proxied below.
   */
  app.get('/api/screensaver', (_req, res) => {
    const list = screensaver.list();
    res.json({
      demo,
      ...publicScreensaver(config),
      source: list.source,
      interval: d.screensaver.intervalSeconds,
      photos: list.photos,
      updatedAt: list.updatedAt ? new Date(list.updatedAt).toISOString() : null,
      error: list.error,
    });
  });

  app.get(
    '/api/screensaver/photo/:id',
    wrap(async (req, res) => {
      const id = String(req.params.id ?? '');
      const q = req.query.size;
      const size: PhotoSize = q === 'thumb' ? 'thumb' : q === 'blur' ? 'blur' : 'full';
      if (!PHOTO_ID_RE.test(id) || !screensaver.has(id)) return res.status(404).json({ error: 'photo not found' });
      let img;
      try {
        img = await screensaver.getPhoto(id, size);
      } catch (err) {
        // Failures are never cacheable: the next request tries the origin again.
        res.setHeader('Cache-Control', 'no-store');
        const kind = err instanceof PhotoUnavailableError ? err.kind : 'unavailable';
        if (kind === 'unsupported') return res.status(415).json({ error: 'unsupported image' });
        if (kind === 'gone') return res.status(404).json({ error: 'photo not found' });
        res.setHeader('Retry-After', '2');
        return res.status(503).json({ error: 'photo unavailable' });
      }
      if (!img) return res.status(404).json({ error: 'photo not found' });
      res.setHeader('Content-Type', img.contentType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'");
      // Ids are stable per photo, so the tablet may keep them a while.
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.send(img.body);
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

  /* -------------------------------- print farm -------------------------------- */

  /** Raw state of an optional printer entity (null = not configured / missing). */
  const rawState = (states: Map<string, HaState>, id: string | null) => (id ? (states.get(id)?.state ?? null) : null);

  /**
   * Print Farm rows: raw HA states per printer (status chip, progress, time
   * left and job name are derived in the browser, apps/web/src/lib/printers.ts).
   * `image` is a cache-busting token for /api/printers/:index/image, or null.
   */
  app.get(
    '/api/printers',
    wrap(async (_req, res) => {
      const states = await statesFor(printerEntities(d));
      res.json({
        demo,
        printers: d.printers.map((p, index) => {
          const img = p.image_entity ? states.get(p.image_entity) : undefined;
          // entity_picture carries a rotating access token, so its hash also
          // refreshes the thumbnail when the cover image changes.
          let image: string | null = null;
          if (img && img.state !== 'unavailable') {
            image =
              pictureVersion(img.attributes.entity_picture) ??
              (p.image_entity!.startsWith('camera.') ? pictureVersion(img.last_updated ?? 'camera') : null);
          }
          return {
            index,
            label: p.label,
            status: rawState(states, p.status_entity),
            progress: rawState(states, p.progress_entity),
            remaining: rawState(states, p.remaining_entity),
            task: rawState(states, p.task_entity),
            online: rawState(states, p.online_entity),
            error: rawState(states, p.error_entity),
            image,
          };
        }),
      });
    }),
  );

  /**
   * Printer thumbnail: a camera.* snapshot, or the entity_picture of an
   * image.* entity (fetched by the HA client with the same rules as person
   * avatars: no redirects, raster types only, size cap).
   */
  app.get(
    '/api/printers/:index/image',
    wrap(async (req, res) => {
      const index = Number(req.params.index);
      const printer = Number.isInteger(index) && index >= 0 ? d.printers[index] : undefined;
      const entity = printer?.image_entity;
      if (!entity) return res.status(404).json({ error: 'no printer image configured' });
      let img;
      if (entity.startsWith('camera.')) {
        img = await ha.getCameraSnapshot(entity);
      } else {
        const picture = (await ha.getState(entity))?.attributes.entity_picture;
        if (typeof picture !== 'string' || picture.trim() === '') return res.status(404).json({ error: 'no picture' });
        img = await ha.getEntityPicture(picture);
      }
      if (!isAllowedPictureType(img.contentType) || img.body.length > MAX_PICTURE_BYTES) {
        log(`[security] printer image refused for ${entity}: bad type or size`);
        return res.status(415).json({ error: 'picture type not allowed' });
      }
      res.setHeader('Content-Type', img.contentType.split(';')[0]!.trim().toLowerCase());
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'");
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.send(img.body);
    }),
  );

  /* ------------------------------ climate card ------------------------------ */

  const climateIds = climateCardEntities(d);

  /** Thermostat + room sensors for the Home view Climate card. */
  app.get(
    '/api/climate',
    wrap(async (_req, res) => {
      const [states, cfg] = await Promise.all([statesFor(climateIds), haCore()]);
      res.json({ demo, ...formatClimate(d.climateCard, d.climateControls, states, cfg.temperature_unit) });
    }),
  );

  /**
   * Climate card controls: only the configured climate_card thermostat, only
   * climate.set_temperature / climate.set_hvac_mode, strictly validated
   * against its current state (see climate.ts). Not part of /api/ha/service.
   */
  app.post(
    '/api/climate',
    wrap(async (req, res) => {
      const card = d.climateCard;
      const thermostat = card?.thermostat ?? null;
      let state: HaState | null = null;
      let unit = '°C';
      if (thermostat && d.climateControls) {
        const [states, cfg] = await Promise.all([statesFor(climateIds), haCore()]);
        state = states.get(thermostat.entity_id) ?? null;
        unit = resolveTemperatureUnit(cfg.temperature_unit, state, card!.sensors.map((s) => states.get(s.entity_id)));
      }
      const r = validateClimateCall(req.body, { card, controls: d.climateControls, state, unit });
      if (!r.ok) {
        log(`[security] climate call rejected (${r.status}): ${r.error}`.replace(/[^\x20-\x7e°]/g, '?').slice(0, 300));
        return res.status(r.status).json({ error: r.error });
      }
      await ha.callService('climate', r.service, r.data);
      res.json({ ok: true, demo, service: r.service, data: r.data });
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
        confirm?: unknown;
      };
      const deny = (status: number, error: string) => {
        const line = `[security] service call rejected (${status}): ${String(body.domain).slice(0, 40)}.${String(body.service).slice(0, 40)} - ${error}`;
        log(line.replace(/[^\x20-\x7e]/g, '?'));
        return res.status(status).json({ error });
      };
      const domain = typeof body.domain === 'string' ? body.domain : '';
      const service = typeof body.service === 'string' ? body.service : '';
      if (!/^[a-z_]+$/.test(domain) || !/^[a-z_]+$/.test(service)) {
        return deny(400, 'domain and service are required');
      }
      const services = Object.prototype.hasOwnProperty.call(SERVICE_ALLOWLIST, domain)
        ? SERVICE_ALLOWLIST[domain]!
        : null;
      if (!services) {
        return deny(403, `domain "${domain}" is not allowed`);
      }
      const allowedKeys = Object.prototype.hasOwnProperty.call(services, service) ? services[service]! : null;
      if (!allowedKeys) {
        return deny(403, `service "${domain}.${service}" is not allowed`);
      }
      const rawData =
        body.data && typeof body.data === 'object' && !Array.isArray(body.data)
          ? (body.data as Record<string, unknown>)
          : {};
      const rawIds = body.entityId ?? rawData.entity_id;
      const ids = ([] as unknown[]).concat(rawIds ?? []);
      if (ids.length === 0 || !ids.every((x): x is string => typeof x === 'string')) {
        return deny(400, 'entityId is required');
      }
      for (const id of ids) {
        if (!allowed.has(id)) return deny(403, `entity "${id}" is not configured`);
        if (id.split('.')[0] !== domain) {
          return deny(403, `entity "${id}" does not belong to domain "${domain}"`);
        }
      }
      // Only pass through the data keys this service needs. This also keeps
      // callers from targeting areas/devices/labels through the payload.
      const data: Record<string, unknown> = {};
      for (const k of allowedKeys) if (rawData[k] !== undefined) data[k] = rawData[k];
      const extra = extraServiceChecks(d, domain, service, ids, data, body.confirm === true);
      if (!extra.ok) return deny(403, extra.error);
      data.entity_id = ids.length === 1 ? ids[0] : ids;
      await ha.callService(domain, service, data);
      res.json({ ok: true, demo });
    }),
  );

  /* ---------------------- per-screen settings / package pill ---------------------- */

  mountSettingsRoutes(app, {
    dashboard: d,
    demo,
    ha,
    store: settingsStore,
    actions: screenActions,
    packages,
    broadcaster,
    now,
    log,
  });

  /* ------------------------------- 3D house tab ------------------------------- */

  mountHouse3dRoutes(app, { settings: config.house3d, threeRoot, demoFile: house3dDemoFile, log });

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
