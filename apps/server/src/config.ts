import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { validateAlbumUrl, type AlbumRef } from './screensaver/album.js';
import { parseAllowedRoots } from './house3d/path.js';
import { publicHouse3dStatus, resolveHouse3dSource, type House3dSettings } from './house3d/source.js';
import { parseServiceString, type ServiceTarget } from './settings/services.js';

/* ------------------------------------------------------------------ */
/* Schema (the "HA entity contract", see docs/architecture.md)          */
/* ------------------------------------------------------------------ */

/** Dashboard views (tabs). `photos` and `floorplan` are local-only (no active_view option). */
export const VIEW_IDS = ['home', 'calendar', 'chores', 'cameras', 'photos', 'controls', 'floorplan'] as const;
export type ViewId = (typeof VIEW_IDS)[number];

/** Options of the `active_view` input_select helper, in order. */
export const ACTIVE_VIEW_OPTIONS = ['Home', 'Calendar', 'Chores', 'Cameras', 'Controls'] as const;

/** Default for `calendar_idle_reset_minutes`. */
export const DEFAULT_CALENDAR_IDLE_RESET_MINUTES = 5;

/** Screensaver defaults (add-on options screensaver_*). */
export const SCREENSAVER_DEFAULTS = {
  idleMinutes: 5,
  intervalSeconds: 15,
  quietStart: '22:00',
  quietEnd: '06:00',
  quietMode: 'clock',
} as const;
export const QUIET_MODES = ['clock', 'dim', 'off'] as const;
export type QuietMode = (typeof QUIET_MODES)[number];

/** "7:05" / "07:05" → "07:05"; null when not a valid 24 h time. */
export function normalizeHm(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${m[2]}`;
}

const ENTITY_RE = /^[a-z_]+\.[a-z0-9_]+$/;

/** "" / null → undefined, trims strings. Add-on options send blanks for cleared fields. */
function blank(v: unknown): unknown {
  if (v === null) return undefined;
  if (typeof v === 'string') return v.trim() === '' ? undefined : v.trim();
  return v;
}

function entityIdOf(domains: readonly string[] | null) {
  return z
    .string()
    .regex(ENTITY_RE, 'must be a Home Assistant entity id like "light.living_room"')
    .refine((id) => domains === null || domains.includes(id.split('.')[0]!), {
      message: `must be a ${(domains ?? []).map((d) => `${d}.*`).join(' or ')} entity`,
    });
}

/**
 * Accept `entity_id` (canonical), `entity` (legacy alias) or a bare entity-id
 * string for list items.
 */
function aliasEntity(v: unknown): unknown {
  if (typeof v === 'string') return { entity_id: v.trim() };
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = { ...(v as Record<string, unknown>) };
    if (blank(o.entity_id) === undefined && blank(o.entity) !== undefined) o.entity_id = o.entity;
    delete o.entity;
    return o;
  }
  return v;
}

const optText = z.preprocess(blank, z.string().min(1).optional());

function item<T extends z.ZodRawShape>(domains: readonly string[] | null, extra: T) {
  return z.preprocess(aliasEntity, z.object({ entity_id: entityIdOf(domains), label: optText, ...extra }));
}
const plainItem = (domains: readonly string[] | null) => item(domains, {});
const list = <S extends z.ZodTypeAny>(s: S) => z.array(s).nullish();

/** Optional single helper entity id: string, `{ entity_id }`, or blank. */
function helperEntity(domain: string) {
  return z.preprocess((v) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = aliasEntity(v) as Record<string, unknown>;
      return blank(o.entity_id);
    }
    return blank(v);
  }, entityIdOf([domain]).optional());
}

const calendarItem = item(['calendar'], {
  color: z.preprocess(
    blank,
    z
      .string()
      .regex(/^#[0-9a-fA-F]{3,8}$/)
      .optional(),
  ),
});

const todoItem = item(['todo'], { person: optText });

const slug = z.preprocess(
  blank,
  z
    .string()
    .regex(/^[a-z0-9_-]+$/, 'must be lowercase letters, digits, "_" or "-"')
    .optional(),
);

const cameraItem = item(['camera'], {
  /** Short id used in /api/cameras/:id URLs. Defaults to the entity object id. */
  id: slug,
  /** Legacy alias of `id`. */
  key: slug,
  refreshSeconds: z.preprocess(blank, z.number().int().min(5).max(3600).optional()),
});

const climateItem = plainItem(['climate']);
/** Climate may be a single entity (string or object) or a list. */
const climateSchema = z.union([z.array(climateItem), climateItem]).nullish();

const calendarsSchema = z.union([
  z.array(calendarItem),
  z.object({
    days: z.number().int().min(1).max(31).optional(),
    items: z.array(calendarItem).default([]),
  }),
]);

const weatherSchema = z.preprocess(
  (v) => {
    if (v === null || v === undefined) return null;
    const o = aliasEntity(v);
    if (o && typeof o === 'object' && blank((o as Record<string, unknown>).entity_id) === undefined) return null;
    return o;
  },
  z
    .object({
      entity_id: entityIdOf(['weather']),
      forecast: z.preprocess(blank, z.enum(['daily', 'hourly', 'twice_daily']).default('twice_daily')),
    })
    .nullable(),
);

const helpersSchema = z
  .object({
    night_dim: helperEntity('input_boolean'),
    kiosk_screensaver: helperEntity('input_boolean'),
    dinner_tonight: helperEntity('input_text'),
    family_note: helperEntity('input_text'),
    active_view: helperEntity('input_select'),
  })
  .nullish();

/** Optional entity id of a given set of domains (null = any domain); blank = unset. */
function optEntity(domains: readonly string[] | null) {
  return z.preprocess(blank, entityIdOf(domains).optional());
}

/**
 * Print Farm card: one status-only row per printer. Every entity is
 * optional and read-only (streamed over /ws, never callable).
 */
const printerItem = z.object({
  label: z.preprocess(blank, z.string().min(1, 'is required')),
  status_entity: optEntity(['sensor']),
  progress_entity: optEntity(['sensor']),
  remaining_entity: optEntity(['sensor']),
  task_entity: optEntity(['sensor']),
  online_entity: optEntity(['binary_sensor']),
  error_entity: optEntity(['binary_sensor']),
  image_entity: optEntity(['image', 'camera']),
});

export const DEFAULT_HOME_INFO_TITLE = 'Security';

/** Home view Climate card: at most this many room sensors. */
export const MAX_CLIMATE_SENSORS = 6;
export const DEFAULT_THERMOSTAT_LABEL = 'Thermostat';

/** One room sensor row of the Climate card (read-only). */
const climateSensorItem = z.preprocess(
  aliasEntity,
  z.object({
    entity_id: entityIdOf(['sensor']),
    label: optText,
    humidity_entity: optEntity(['sensor']),
  }),
);

/**
 * Home view Climate card (new in 0.1.11). Separate from the `climate` list
 * (Controls tab), whose shape is unchanged. Blank / empty = no card.
 */
const climateCardSchema = z.preprocess(
  (v) => (v === null || v === '' ? undefined : v),
  z
    .object({
      thermostat_entity: optEntity(['climate']),
      thermostat_label: optText,
      sensors: z.preprocess(
        (v) => (v === null || v === undefined || v === '' ? [] : v),
        z.array(climateSensorItem).max(MAX_CLIMATE_SENSORS, `at most ${MAX_CLIMATE_SENSORS} sensors`),
      ),
    })
    .optional(),
);

/** Id of the implicit screen every browser falls back to. */
export const DEFAULT_SCREEN_ID = 'default';
export const SCREEN_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
export const DEFAULT_PACKAGE_ALERT_HOURS = 0;

const intOpt = (v: unknown) => (v === null || v === '' ? undefined : v);

/**
 * One wall screen (add-on option `screens`). The *_service strings are
 * validated in normalizeConfig (an invalid one only warns and is treated as
 * unconfigured) and never reach the browser.
 */
const screenItem = z.object({
  id: z.preprocess(blank, z.string().regex(SCREEN_ID_RE, 'must be 1-40 letters, digits, "_" or "-"')),
  label: z.preprocess(blank, z.string().min(1, 'is required')),
  brightness_service: z.preprocess(blank, z.string().optional()),
  /** Data key the scaled brightness is sent under (FreeKiosk rest_commands use "value"). */
  brightness_key: z.preprocess(
    blank,
    z
      .string()
      .regex(/^[A-Za-z0-9_]{1,40}$/, 'must be letters, digits or "_"')
      .default('value'),
  ),
  brightness_max: z.preprocess(intOpt, z.number().int().min(1).max(255).default(100)),
  /** Overrides the global default_brightness for this screen (saved settings still win). */
  default_brightness: z.preprocess(intOpt, z.number().int().min(0).max(100).optional()),
  screen_on_service: z.preprocess(blank, z.string().optional()),
  screen_off_service: z.preprocess(blank, z.string().optional()),
  /** Read-only state shown in Settings (never controllable). */
  status_entity: z.preprocess(blank, entityIdOf(null).optional()),
});

const rawSchema = z.object({
  title: z.preprocess(blank, z.string().default('Family Dashboard')),
  perfMode: z.boolean().default(false),
  /** Brightness used by scheduled screen-on and undim when the screen has no saved brightness. */
  default_brightness: z.preprocess(intOpt, z.number().int().min(0).max(100).default(100)),
  defaultView: z.preprocess(
    (v) => (v === 'dashboard' ? 'home' : blank(v)),
    z.enum(VIEW_IDS).default('home'),
  ),
  weather: weatherSchema.optional(),
  calendars: calendarsSchema.nullish(),
  /** Include every calendar.* entity from HA (minus calendars_exclude). */
  calendars_auto: z.preprocess((v) => (v === null || v === undefined || v === '' ? undefined : v), z.boolean().default(false)),
  /** calendar.* ids to hide in auto mode. Bare ids or `{ entity_id }`; blanks are ignored. */
  calendars_exclude: z.preprocess(
    (v) => {
      if (v === null || v === undefined) return [];
      const arr = Array.isArray(v) ? v : [v];
      return arr
        .map((x) => {
          const o = aliasEntity(x);
          return o && typeof o === 'object' ? blank((o as Record<string, unknown>).entity_id) : blank(o);
        })
        .filter((x) => x !== undefined);
    },
    z.array(entityIdOf(['calendar'])),
  ),
  /** Flat look-ahead window (the add-on options form). */
  calendarDays: z.number().int().min(1).max(31).optional(),
  /**
   * Calendar view: minutes without touch/pointer/key input before the shown
   * date jumps back to today (the chosen Day/Week/Month view is kept). 0 = never.
   */
  calendar_idle_reset_minutes: z.preprocess(
    (v) => (v === null || v === '' ? undefined : v),
    z.number().int().min(0).max(1440).default(DEFAULT_CALENDAR_IDLE_RESET_MINUTES),
  ),
  todos: list(todoItem),
  scenes: list(plainItem(['scene'])),
  helpers: helpersSchema,
  /**
   * Photo screensaver. The album URL is validated in normalizeConfig (an
   * invalid one only warns and disables photos); it never reaches the browser.
   */
  screensaver_album_url: z.preprocess(blank, z.string().optional()),
  /** Minutes without input before the screensaver starts (0 = never on idle). */
  screensaver_idle_minutes: z.preprocess(
    (v) => (v === null || v === '' ? undefined : v),
    z.number().int().min(0).max(1440).default(SCREENSAVER_DEFAULTS.idleMinutes),
  ),
  screensaver_interval_seconds: z.preprocess(
    (v) => (v === null || v === '' ? undefined : v),
    z.number().int().min(5).max(3600).default(SCREENSAVER_DEFAULTS.intervalSeconds),
  ),
  /** "HH:MM"; invalid values fall back to the default with a warning. */
  screensaver_quiet_start: z.preprocess(blank, z.unknown().optional()),
  screensaver_quiet_end: z.preprocess(blank, z.unknown().optional()),
  screensaver_quiet_mode: z.preprocess(blank, z.enum(QUIET_MODES).default(SCREENSAVER_DEFAULTS.quietMode)),
  /**
   * 3D tab: absolute path of a self-contained HTML house model inside /share
   * or the HA config folder (/homeassistant, /config). '' = not configured.
   * Validated by house3d/path.ts; never sent to the browser.
   */
  house3d_path: z.preprocess((v) => (v === null || v === undefined ? undefined : typeof v === 'string' ? v.trim() : v), z.string().default('')),
  /**
   * 3D tab: entity whose on/off state drives the model's Lights toggle
   * (any domain, e.g. light.* / switch.* / input_boolean.*). Read-only.
   */
  house3d_lights_entity: optEntity(null),
  /** Title of the Home view's status card (garage, locks, safety). */
  home_info_title: z.preprocess(blank, z.string().default(DEFAULT_HOME_INFO_TITLE)),
  printers: list(printerItem),
  /** Wall screens with optional hardware services (Settings tab + scheduler). */
  screens: list(screenItem),
  /** Package detection: input_boolean.* / switch.* (HA owns the state), binary_sensor.*, or event.*. */
  package_entity: optEntity(['input_boolean', 'binary_sensor', 'switch', 'event']),
  package_alert_hours: z.preprocess(intOpt, z.number().int().min(0).max(168).default(DEFAULT_PACKAGE_ALERT_HOURS)),
  /** event.* only: event_type values that count (empty = any). */
  package_event_types: z.preprocess(
    (v) => {
      if (v === null || v === undefined || v === '') return [];
      const arr = Array.isArray(v) ? v : [v];
      return arr.map((x) => (typeof x === 'string' ? x.trim() : x)).filter((x) => x !== '');
    },
    z.array(z.string().max(100)),
  ),
  // garage & locks
  covers: list(plainItem(['cover'])),
  locks: list(plainItem(['lock'])),
  /**
   * Allow lock.lock / lock.unlock from the tablet (unlock needs an on-screen
   * confirmation and `confirm: true`). false = locks are display-only.
   */
  locks_controls: z.preprocess((v) => (v === null || v === undefined || v === '' ? undefined : v), z.boolean().default(true)),
  obstruction_sensors: list(plainItem(['binary_sensor'])),
  cameras: list(cameraItem),
  // controls / telemetry
  lights: list(plainItem(['light'])),
  fans: list(plainItem(['fan'])),
  media_players: list(plainItem(['media_player'])),
  climate: climateSchema,
  /** Home view Climate card (thermostat + room sensors); unset = no card. */
  climate_card: climateCardSchema,
  /** Climate card setpoint / mode controls. false = status only. */
  climate_controls: z.preprocess((v) => (v === null || v === undefined || v === '' ? undefined : v), z.boolean().default(true)),
  telemetry_sensors: list(plainItem(['sensor'])),
  safety_sensors: list(plainItem(['binary_sensor'])),
  persons: list(plainItem(['person'])),
  /** Extra free-form status tiles (any domain). */
  homeInfo: list(plainItem(null)),
  /** Legacy nested grouping (still accepted, merged into the flat lists). */
  controls: z
    .object({
      scenes: list(plainItem(['scene'])),
      lights: list(plainItem(['light'])),
      fans: list(plainItem(['fan'])),
      media_players: list(plainItem(['media_player'])),
      climate: climateSchema,
    })
    .nullish(),
});

/* ------------------------------------------------------------------ */
/* Normalized types                                                    */
/* ------------------------------------------------------------------ */

export interface LabeledEntity {
  entity_id: string;
  label: string;
}
export interface CalendarEntity extends LabeledEntity {
  color: string;
}
export interface TodoEntity extends LabeledEntity {
  person: string | null;
}
export interface PersonEntity extends LabeledEntity {
  /** The label from the config, or null when unset (the UI then uses the friendly_name). */
  configuredLabel: string | null;
}
export interface CameraEntity extends LabeledEntity {
  id: string;
  refreshSeconds: number;
}

export const PRINTER_ENTITY_KEYS = [
  'status_entity',
  'progress_entity',
  'remaining_entity',
  'task_entity',
  'online_entity',
  'error_entity',
  'image_entity',
] as const;
export type PrinterEntityKey = (typeof PRINTER_ENTITY_KEYS)[number];
export type PrinterEntity = { label: string } & Record<PrinterEntityKey, string | null>;

export interface ScreensaverConfig {
  /** Parsed album link (server-only: holds the share token). null = no photos from iCloud. */
  album: AlbumRef | null;
  idleMinutes: number;
  intervalSeconds: number;
  quietStart: string;
  quietEnd: string;
  quietMode: QuietMode;
  /** Config problems to log at boot (never contain the URL). */
  warnings: string[];
}

/** A wall screen. Service targets are server-only. */
export interface ScreenConfig {
  id: string;
  label: string;
  brightness: ServiceTarget | null;
  brightnessKey: string;
  brightnessMax: number;
  /** Resolved default: per-screen override, else global default_brightness. */
  defaultBrightness?: number;
  screenOn: ServiceTarget | null;
  screenOff: ServiceTarget | null;
  statusEntity: string | null;
}

export interface ClimateSensorEntity extends LabeledEntity {
  humidity_entity: string | null;
}

/** Home view Climate card (null = not configured, no card). */
export interface ClimateCardConfig {
  thermostat: LabeledEntity | null;
  sensors: ClimateSensorEntity[];
}

export interface PackageConfig {
  /** input_boolean.*, binary_sensor.*, switch.* or event.* (null = no package pill). */
  entity: string | null;
  alertHours: number;
  eventTypes: string[];
}

export type HelperKey = 'night_dim' | 'kiosk_screensaver' | 'dinner_tonight' | 'family_note' | 'active_view';
export type HelpersConfig = Record<HelperKey, string | null>;
export const HELPER_KEYS: readonly HelperKey[] = [
  'night_dim',
  'kiosk_screensaver',
  'dinner_tonight',
  'family_note',
  'active_view',
];

export interface DashboardConfig {
  title: string;
  defaultBrightness?: number;
  perfMode: boolean;
  defaultView: ViewId;
  weather: { entity_id: string; forecast: 'daily' | 'hourly' | 'twice_daily' } | null;
  /** Explicitly configured calendars (see `resolveCalendars` for the effective list). */
  calendars: CalendarEntity[];
  calendars_auto: boolean;
  calendars_exclude: string[];
  calendarDays: number;
  /** Calendar view idle reset in minutes (0 = disabled). */
  calendarIdleResetMinutes: number;
  todos: TodoEntity[];
  scenes: LabeledEntity[];
  helpers: HelpersConfig;
  covers: LabeledEntity[];
  locks: LabeledEntity[];
  /** lock.lock / lock.unlock allowed from the dashboard. */
  locks_controls: boolean;
  obstruction_sensors: LabeledEntity[];
  cameras: CameraEntity[];
  lights: LabeledEntity[];
  fans: LabeledEntity[];
  media_players: LabeledEntity[];
  climate: LabeledEntity[];
  /** Home view Climate card (null = hidden). */
  climateCard: ClimateCardConfig | null;
  /** Climate card controls allowed (POST /api/climate). */
  climateControls: boolean;
  telemetry_sensors: LabeledEntity[];
  safety_sensors: LabeledEntity[];
  persons: PersonEntity[];
  homeInfo: LabeledEntity[];
  screensaver: ScreensaverConfig;
  /** Configured 3D model path ('' = not configured). Server-only. */
  house3dPath: string;
  /** Entity mirrored onto the 3D model's Lights toggle (null = none). */
  house3dLightsEntity: string | null;
  /** Home view status card title. */
  homeInfoTitle: string;
  printers: PrinterEntity[];
  /** Configured screens plus the implicit "default" one (always present). */
  screens: ScreenConfig[];
  package: PackageConfig;
  /** Non-fatal config problems to log at boot (never contain secrets). */
  warnings: string[];
}

export type HaMode = 'supervisor' | 'standalone' | 'demo';

export interface HaConnection {
  mode: HaMode;
  /** REST base, e.g. http://homeassistant.local:8123/api (no trailing slash). */
  restBase: string;
  /** WebSocket URL, e.g. ws://homeassistant.local:8123/api/websocket */
  wsUrl: string;
  token: string;
}

export interface RuntimeConfig {
  dashboard: DashboardConfig;
  ha: HaConnection;
  demo: boolean;
  port: number;
  host: string;
  webDist: string | null;
  /** Where the dashboard config was loaded from (for logs). */
  source: string;
  /** 3D house model (server-only: holds the file path). */
  house3d: House3dSettings;
}

const DEFAULT_COLORS = ['#7c9cff', '#ff9f7c', '#7cffb2', '#f7d774', '#d69cff', '#7ce8ff'];

export function objectId(entityId: string): string {
  return entityId.split('.')[1] ?? entityId;
}

export function objectIdLabel(entityId: string): string {
  return objectId(entityId)
    .split('_')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function withLabel(e: { entity_id: string; label?: string }): LabeledEntity {
  return { entity_id: e.entity_id, label: e.label ?? objectIdLabel(e.entity_id) };
}

/** Concatenate lists, normalize labels, drop duplicate entity ids (first wins). */
function merge(...lists: Array<ReadonlyArray<{ entity_id: string; label?: string }> | null | undefined>): LabeledEntity[] {
  const seen = new Set<string>();
  const out: LabeledEntity[] = [];
  for (const l of lists) {
    for (const e of l ?? []) {
      if (seen.has(e.entity_id)) continue;
      seen.add(e.entity_id);
      out.push(withLabel(e));
    }
  }
  return out;
}

/** Persons keep track of whether the label was configured (production configs often omit it). */
function persons(l: ReadonlyArray<{ entity_id: string; label?: string }> | null | undefined): PersonEntity[] {
  const configured = new Map<string, string | null>();
  for (const p of l ?? []) if (!configured.has(p.entity_id)) configured.set(p.entity_id, p.label ?? null);
  return merge(l).map((p) => ({ ...p, configuredLabel: configured.get(p.entity_id) ?? null }));
}

function asList<T>(v: T | T[] | null | undefined): T[] {
  if (v === null || v === undefined) return [];
  return Array.isArray(v) ? v : [v];
}

/** Palette for auto-discovered calendars (picked by a hash of the entity id). */
export const AUTO_CALENDAR_COLORS = [
  '#7c9cff',
  '#ff9f7c',
  '#7cffb2',
  '#f7d774',
  '#d69cff',
  '#7ce8ff',
  '#ff7cae',
  '#b8e986',
  '#ffb86b',
  '#9ea7ff',
];

/** Deterministic palette color for an entity id (FNV-1a hash). */
export function calendarColor(entityId: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < entityId.length; i++) {
    h ^= entityId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return AUTO_CALENDAR_COLORS[h % AUTO_CALENDAR_COLORS.length]!;
}

/**
 * Effective calendar list. Explicit `calendars` always come first, in config
 * order, and win over `calendars_exclude` (an explicit entry is an explicit
 * include). With `calendars_auto`, every other `calendar.*` entity in
 * `states` is appended unless excluded, labeled by `friendly_name` and
 * colored by `calendarColor`, sorted by label. With no states (HA
 * unreachable) only the explicit list is returned.
 */
export function resolveCalendars(
  d: Pick<DashboardConfig, 'calendars' | 'calendars_auto' | 'calendars_exclude'>,
  states: ReadonlyArray<{ entity_id: string; attributes?: Record<string, unknown> }> | null | undefined,
): CalendarEntity[] {
  const out: CalendarEntity[] = d.calendars.map((c) => ({ ...c }));
  if (!d.calendars_auto || !states) return out;
  const seen = new Set(out.map((c) => c.entity_id));
  const excluded = new Set(d.calendars_exclude);
  const auto: CalendarEntity[] = [];
  for (const s of states) {
    const id = s.entity_id;
    if (!id.startsWith('calendar.') || !ENTITY_RE.test(id) || seen.has(id) || excluded.has(id)) continue;
    seen.add(id);
    const name = s.attributes?.friendly_name;
    const label = typeof name === 'string' && name.trim() !== '' ? name.trim() : objectIdLabel(id);
    auto.push({ entity_id: id, label, color: calendarColor(id) });
  }
  auto.sort((a, b) => a.label.localeCompare(b.label) || (a.entity_id < b.entity_id ? -1 : 1));
  return [...out, ...auto];
}

/**
 * Should `entityId` be streamed over /ws? Configured entities, plus (in
 * calendars_auto mode) any non-excluded calendar.* entity so the calendar
 * views refetch when one changes. Calendars are read-only: the service
 * allowlist has no calendar domain.
 */
export function liveEntityFilter(d: DashboardConfig): (entityId: string) => boolean {
  const allowed = configuredEntities(d);
  const readOnly = readOnlyEntities(d);
  const excluded = new Set(d.calendars_exclude);
  return (id) =>
    allowed.has(id) ||
    readOnly.has(id) || (d.calendars_auto && id.startsWith('calendar.') && !excluded.has(id));
}

export class ConfigError extends Error {}

/** Validate + normalize a raw config object (from YAML or options.json). */
export function normalizeConfig(raw: unknown): DashboardConfig {
  const result = rawSchema.safeParse(raw ?? {});
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    throw new ConfigError(`Invalid dashboard config: ${issues}`);
  }
  const c = result.data;

  let calendarItems: z.infer<typeof calendarItem>[] = [];
  let days = c.calendarDays ?? 7;
  if (Array.isArray(c.calendars)) {
    calendarItems = c.calendars;
  } else if (c.calendars) {
    calendarItems = c.calendars.items;
    if (c.calendars.days) days = c.calendars.days;
  }

  const cameraIds = new Set<string>();
  const cameras: CameraEntity[] = (c.cameras ?? []).map((cam) => {
    const id = cam.id ?? cam.key ?? objectId(cam.entity_id);
    if (cameraIds.has(id)) throw new ConfigError(`Invalid dashboard config: cameras: duplicate id "${id}"`);
    cameraIds.add(id);
    return { ...withLabel(cam), id, refreshSeconds: cam.refreshSeconds ?? 10 };
  });

  const h = c.helpers ?? {};
  const helpers: HelpersConfig = {
    night_dim: h.night_dim ?? null,
    kiosk_screensaver: h.kiosk_screensaver ?? null,
    dinner_tonight: h.dinner_tonight ?? null,
    family_note: h.family_note ?? null,
    active_view: h.active_view ?? null,
  };

  const warnings: string[] = [];
  const album = validateAlbumUrl(c.screensaver_album_url);
  if (album.warning) warnings.push(album.warning);
  const hm = (v: unknown, key: string, def: string) => {
    if (v === undefined) return def;
    const t = normalizeHm(v);
    if (t === null) warnings.push(`${key} must be HH:MM (24 h); using ${def}`);
    return t ?? def;
  };
  const screensaver: ScreensaverConfig = {
    album: album.ref,
    idleMinutes: c.screensaver_idle_minutes,
    intervalSeconds: c.screensaver_interval_seconds,
    quietStart: hm(c.screensaver_quiet_start, 'screensaver_quiet_start', SCREENSAVER_DEFAULTS.quietStart),
    quietEnd: hm(c.screensaver_quiet_end, 'screensaver_quiet_end', SCREENSAVER_DEFAULTS.quietEnd),
    quietMode: c.screensaver_quiet_mode,
    warnings,
  };

  const configWarnings: string[] = [];
  const screens: ScreenConfig[] = [];
  for (const [i, sc] of (c.screens ?? []).entries()) {
    if (screens.some((x) => x.id === sc.id)) {
      throw new ConfigError(`Invalid dashboard config: screens: duplicate id "${sc.id}"`);
    }
    const svc = (v: string | undefined, key: string) => {
      if (v === undefined) return null;
      const t = parseServiceString(v);
      if (!t) configWarnings.push(`screens[${i}] (${sc.id}).${key} is not a valid "domain.service" string; ignoring it`);
      return t;
    };
    screens.push({
      id: sc.id,
      label: sc.label,
      brightness: svc(sc.brightness_service, 'brightness_service'),
      brightnessKey: sc.brightness_key,
      brightnessMax: sc.brightness_max,
      defaultBrightness: sc.default_brightness ?? c.default_brightness,
      screenOn: svc(sc.screen_on_service, 'screen_on_service'),
      screenOff: svc(sc.screen_off_service, 'screen_off_service'),
      statusEntity: sc.status_entity ?? null,
    });
  }
  if (!screens.some((x) => x.id === DEFAULT_SCREEN_ID)) {
    screens.push({
      id: DEFAULT_SCREEN_ID,
      label: 'Default',
      brightness: null,
      brightnessKey: 'value',
      brightnessMax: 100,
      defaultBrightness: c.default_brightness,
      screenOn: null,
      screenOff: null,
      statusEntity: null,
    });
  }

  return {
    defaultBrightness: c.default_brightness,
    title: c.title,
    perfMode: c.perfMode,
    defaultView: c.defaultView,
    weather: c.weather ? { entity_id: c.weather.entity_id, forecast: c.weather.forecast } : null,
    calendars: calendarItems.map((cal, i) => ({
      ...withLabel(cal),
      color: cal.color ?? DEFAULT_COLORS[i % DEFAULT_COLORS.length]!,
    })),
    calendars_auto: c.calendars_auto,
    calendars_exclude: [...new Set(c.calendars_exclude)],
    calendarDays: days,
    calendarIdleResetMinutes: c.calendar_idle_reset_minutes,
    todos: (c.todos ?? []).map((t) => ({ ...withLabel(t), person: t.person ?? null })),
    scenes: merge(c.scenes, c.controls?.scenes),
    helpers,
    covers: merge(c.covers),
    locks: merge(c.locks),
    locks_controls: c.locks_controls,
    obstruction_sensors: merge(c.obstruction_sensors),
    cameras,
    lights: merge(c.lights, c.controls?.lights),
    fans: merge(c.fans, c.controls?.fans),
    media_players: merge(c.media_players, c.controls?.media_players),
    climate: merge(asList(c.climate), asList(c.controls?.climate)),
    climateCard: climateCardOf(c.climate_card),
    climateControls: c.climate_controls,
    telemetry_sensors: merge(c.telemetry_sensors),
    safety_sensors: merge(c.safety_sensors),
    persons: persons(c.persons),
    homeInfo: merge(c.homeInfo),
    screensaver,
    house3dPath: c.house3d_path,
    house3dLightsEntity: c.house3d_lights_entity ?? null,
    homeInfoTitle: c.home_info_title,
    printers: (c.printers ?? []).map((p) => {
      const out = { label: p.label } as PrinterEntity;
      for (const k of PRINTER_ENTITY_KEYS) out[k] = p[k] ?? null;
      return out;
    }),
    screens,
    package: {
      entity: c.package_entity ?? null,
      alertHours: c.package_alert_hours,
      eventTypes: [...new Set(c.package_event_types)],
    },
    warnings: configWarnings,
  };
}

function climateCardOf(raw: z.infer<typeof climateCardSchema>): ClimateCardConfig | null {
  if (!raw) return null;
  const seen = new Set<string>();
  const sensors: ClimateSensorEntity[] = [];
  for (const s of raw.sensors) {
    if (seen.has(s.entity_id)) continue;
    seen.add(s.entity_id);
    sensors.push({ ...withLabel(s), humidity_entity: s.humidity_entity ?? null });
  }
  const thermostat = raw.thermostat_entity
    ? { entity_id: raw.thermostat_entity, label: raw.thermostat_label ?? DEFAULT_THERMOSTAT_LABEL }
    : null;
  if (!thermostat && sensors.length === 0) return null;
  return { thermostat, sensors };
}

/** Entity ids of the Climate card (thermostat, temperature and humidity sensors). */
export function climateCardEntities(d: Pick<DashboardConfig, 'climateCard'>): string[] {
  const c = d.climateCard;
  if (!c) return [];
  const ids: string[] = [];
  if (c.thermostat) ids.push(c.thermostat.entity_id);
  for (const s of c.sensors) {
    ids.push(s.entity_id);
    if (s.humidity_entity) ids.push(s.humidity_entity);
  }
  return ids;
}

/** The built-in generic config used when no config file exists (demo out of the box). */
export const DEMO_DASHBOARD_RAW = {
  title: 'Family Dashboard',
  perfMode: false,
  defaultView: 'home',
  weather: { entity_id: 'weather.home_nws', forecast: 'twice_daily' },
  calendarDays: 7,
  calendar_idle_reset_minutes: 5,
  // The demo "HA" also has calendar.school (auto-discovered) and
  // calendar.holidays (excluded below).
  calendars_auto: true,
  calendars_exclude: ['calendar.holidays'],
  calendars: [
    { entity_id: 'calendar.family', label: 'Family', color: '#7c9cff' },
    { entity_id: 'calendar.parent_1', label: 'Parent 1', color: '#ff9f7c' },
    { entity_id: 'calendar.kid_1', label: 'Kid 1', color: '#7cffb2' },
    { entity_id: 'calendar.kid_2', label: 'Kid 2', color: '#f7d774' },
  ],
  todos: [
    { entity_id: 'todo.kid_1_daily', label: 'Kid 1', person: 'Kid 1' },
    { entity_id: 'todo.kid_2_daily', label: 'Kid 2', person: 'Kid 2' },
    { entity_id: 'todo.family_chores', label: 'Family chores' },
    { entity_id: 'todo.groceries', label: 'Groceries' },
  ],
  scenes: [
    { entity_id: 'scene.good_morning', label: 'Good Morning' },
    { entity_id: 'scene.dinner_time', label: 'Dinner Time' },
    { entity_id: 'scene.movie_night', label: 'Movie Night' },
    { entity_id: 'scene.goodnight', label: 'Goodnight' },
    { entity_id: 'scene.away', label: 'Away' },
  ],
  helpers: {
    night_dim: 'input_boolean.skylight_night_dim',
    kiosk_screensaver: 'input_boolean.skylight_kiosk_screensaver',
    dinner_tonight: 'input_text.skylight_dinner_tonight',
    family_note: 'input_text.skylight_family_note',
    active_view: 'input_select.skylight_active_view',
  },
  covers: [
    { entity_id: 'cover.main_garage', label: 'Main Garage' },
    { entity_id: 'cover.small_garage', label: 'Small Garage' },
  ],
  locks: [
    { entity_id: 'lock.front_door', label: 'Front Door' },
    { entity_id: 'lock.back_door', label: 'Back Door' },
    { entity_id: 'lock.garage_door', label: 'Garage Door' },
  ],
  // Status-only in demo mode (the Security card shows 6 tiles, no buttons).
  locks_controls: false,
  obstruction_sensors: [{ entity_id: 'binary_sensor.garage_door_obstruction', label: 'Garage Obstruction' }],
  cameras: [
    { id: 'front_door', entity_id: 'camera.front_door', label: 'Front Door' },
    { id: 'driveway', entity_id: 'camera.driveway', label: 'Driveway' },
    { id: 'backyard', entity_id: 'camera.backyard', label: 'Backyard' },
    { id: 'garage', entity_id: 'camera.garage', label: 'Garage' },
  ],
  lights: [
    { entity_id: 'light.living_room', label: 'Living Room' },
    { entity_id: 'light.kitchen', label: 'Kitchen' },
    { entity_id: 'light.dining_room', label: 'Dining Room' },
    { entity_id: 'light.porch', label: 'Porch' },
  ],
  fans: [{ entity_id: 'fan.bedroom', label: 'Bedroom Fan' }],
  media_players: [{ entity_id: 'media_player.living_room', label: 'Living Room Speaker' }],
  climate: [{ entity_id: 'climate.main_floor', label: 'Main Floor' }],
  // Home view Climate card (DEMO_CLIMATE=none|sensors|missing|offline varies it).
  climate_card: {
    thermostat_entity: 'climate.home',
    thermostat_label: 'Thermostat',
    sensors: [
      { entity_id: 'sensor.bedroom_1_temperature', label: 'Bedroom 1', humidity_entity: 'sensor.bedroom_1_humidity' },
      { entity_id: 'sensor.bedroom_2_temperature', label: 'Bedroom 2', humidity_entity: 'sensor.bedroom_2_humidity' },
      { entity_id: 'sensor.bedroom_3_temperature', label: 'Bedroom 3', humidity_entity: 'sensor.bedroom_3_humidity' },
      { entity_id: 'sensor.bedroom_4_temperature', label: 'Bedroom 4' },
    ],
  },
  climate_controls: true,
  telemetry_sensors: [],
  safety_sensors: [
    { entity_id: 'binary_sensor.smoke_detector', label: 'Smoke' },
    { entity_id: 'binary_sensor.co_detector', label: 'CO' },
    { entity_id: 'binary_sensor.water_leak', label: 'Water Leak' },
  ],
  persons: [
    { entity_id: 'person.parent_1', label: 'Parent 1' },
    { entity_id: 'person.parent_2', label: 'Parent 2' },
    { entity_id: 'person.kid_1', label: 'Kid 1' },
    { entity_id: 'person.kid_2', label: 'Kid 2' },
  ],
  homeInfo: [],
  // Demo mode serves generated placeholder photos when no album is set.
  screensaver_album_url: '',
  screensaver_idle_minutes: 5,
  screensaver_interval_seconds: 15,
  screensaver_quiet_start: '22:00',
  screensaver_quiet_end: '06:00',
  screensaver_quiet_mode: 'clock',
  // Demo mode serves the bundled generic stand-in model when this is empty.
  house3d_path: '',
  house3d_lights_entity: 'light.living_room',
  home_info_title: 'Security',
  // Demo: one screen with placeholder rest_commands (actions are only logged).
  screens: [
    {
      id: 'kitchen',
      label: 'Kitchen',
      brightness_service: 'rest_command.kitchen_brightness',
      brightness_key: 'value',
      screen_on_service: 'rest_command.kitchen_screen_on',
      screen_off_service: 'rest_command.kitchen_screen_off',
      status_entity: 'sensor.kitchen_tablet_brightness',
    },
    { id: 'hallway', label: 'Hallway' },
  ],
  package_entity: 'input_boolean.package_waiting',
  package_alert_hours: 0,
  package_event_types: [],
  printers: [
    {
      label: 'Printer 1',
      status_entity: 'sensor.printer_1_print_status',
      progress_entity: 'sensor.printer_1_print_progress',
      remaining_entity: 'sensor.printer_1_remaining_time',
      task_entity: 'sensor.printer_1_task_name',
      online_entity: 'binary_sensor.printer_1_online',
      error_entity: 'binary_sensor.printer_1_print_error',
    },
    {
      label: 'Printer 2',
      status_entity: 'sensor.printer_2_print_status',
      progress_entity: 'sensor.printer_2_print_progress',
      remaining_entity: 'sensor.printer_2_remaining_time',
      task_entity: 'sensor.printer_2_task_name',
      online_entity: 'binary_sensor.printer_2_online',
      error_entity: 'binary_sensor.printer_2_print_error',
    },
  ],
};

/* ------------------------------------------------------------------ */
/* Loading                                                              */
/* ------------------------------------------------------------------ */

export interface LoadOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  /** Injected for tests. */
  fileExists?: (p: string) => boolean;
  readFile?: (p: string) => string;
}

function truthy(v: string | undefined): boolean | undefined {
  if (v === undefined || v === '') return undefined;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

export function resolveHaConnection(env: NodeJS.ProcessEnv): HaConnection {
  if (truthy(env.DEMO) === true) {
    return { mode: 'demo', restBase: '', wsUrl: '', token: '' };
  }
  if (env.SUPERVISOR_TOKEN) {
    return {
      mode: 'supervisor',
      restBase: 'http://supervisor/core/api',
      wsUrl: 'ws://supervisor/core/websocket',
      token: env.SUPERVISOR_TOKEN,
    };
  }
  if (env.HA_URL && env.HA_TOKEN) {
    const base = env.HA_URL.replace(/\/+$/, '');
    let wsBase: string;
    if (base.startsWith('https://')) wsBase = 'wss://' + base.slice('https://'.length);
    else if (base.startsWith('http://')) wsBase = 'ws://' + base.slice('http://'.length);
    else throw new ConfigError('HA_URL must start with http:// or https://');
    return {
      mode: 'standalone',
      restBase: `${base}/api`,
      wsUrl: `${wsBase}/api/websocket`,
      token: env.HA_TOKEN,
    };
  }
  return { mode: 'demo', restBase: '', wsUrl: '', token: '' };
}

export function loadConfig(opts: LoadOptions = {}): RuntimeConfig {
  const env = opts.env ?? process.env;
  const cwd = opts.cwd ?? process.cwd();
  const exists = opts.fileExists ?? ((p: string) => fs.existsSync(p));
  const read = opts.readFile ?? ((p: string) => fs.readFileSync(p, 'utf8'));

  let raw: unknown = undefined;
  let source = 'built-in demo config';

  const optionsPath = env.OPTIONS_PATH ?? '/data/options.json';
  const useOptions = Boolean(env.OPTIONS_PATH) || Boolean(env.SUPERVISOR_TOKEN);

  if (useOptions && exists(optionsPath)) {
    try {
      raw = JSON.parse(read(optionsPath));
    } catch (err) {
      throw new ConfigError(`Failed to parse ${optionsPath}: ${(err as Error).message}`);
    }
    source = optionsPath;
  } else {
    const candidates = env.CONFIG_PATH
      ? [path.resolve(cwd, env.CONFIG_PATH)]
      : [path.resolve(cwd, 'config.local.yaml'), path.resolve(cwd, '../../config.local.yaml')];
    const found = candidates.find((p) => exists(p));
    if (env.CONFIG_PATH && !found) {
      throw new ConfigError(`CONFIG_PATH points to a missing file: ${env.CONFIG_PATH}`);
    }
    if (found) {
      try {
        raw = parseYaml(read(found)) ?? {};
      } catch (err) {
        throw new ConfigError(`Failed to parse ${found}: ${(err as Error).message}`);
      }
      source = found;
    }
  }

  const ha = resolveHaConnection(env);
  const demo = ha.mode === 'demo';

  // With no config file at all, use the generic demo layout so the UI renders.
  const dashboard = normalizeConfig(raw === undefined ? DEMO_DASHBOARD_RAW : raw);

  const perfOverride = truthy(env.PERF_MODE);
  if (perfOverride !== undefined) dashboard.perfMode = perfOverride;
  if (env.DASHBOARD_TITLE) dashboard.title = env.DASHBOARD_TITLE;
  // Demo only: DEMO_CLIMATE=none previews the Home view without a Climate card.
  if (demo && env.DEMO_CLIMATE === 'none') dashboard.climateCard = null;
  const climateOverride = truthy(env.CLIMATE_CONTROLS);
  if (climateOverride !== undefined) dashboard.climateControls = climateOverride;
  const locksOverride = truthy(env.LOCKS_CONTROLS);
  if (locksOverride !== undefined) dashboard.locks_controls = locksOverride;
  // Local testing without putting a private album link in a config file.
  if (env.SCREENSAVER_ALBUM_URL !== undefined && env.SCREENSAVER_ALBUM_URL.trim() !== '') {
    const album = validateAlbumUrl(env.SCREENSAVER_ALBUM_URL);
    dashboard.screensaver.album = album.ref;
    if (album.warning) dashboard.screensaver.warnings.push(album.warning.replace('screensaver_album_url', 'SCREENSAVER_ALBUM_URL'));
  }

  // HOUSE3D_PATH overrides house3d_path (standalone/testing); "" clears it.
  const house3dPath = env.HOUSE3D_PATH !== undefined ? env.HOUSE3D_PATH.trim() : dashboard.house3dPath;
  dashboard.house3dPath = house3dPath;
  const house3d: House3dSettings = {
    path: house3dPath,
    allowedRoots: parseAllowedRoots(env.HOUSE3D_ALLOWED_ROOTS),
    demoModel: demo && env.HOUSE3D_DISABLE_DEMO !== '1',
  };

  const port = Number(env.PORT ?? 8099);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new ConfigError(`Invalid PORT: ${env.PORT}`);
  }

  return {
    dashboard,
    ha,
    demo,
    port,
    host: env.HOST ?? '0.0.0.0',
    webDist: env.WEB_DIST ?? null,
    source,
    house3d,
  };
}

/** Every list-valued category of the config, in display order. */
export function entityLists(d: DashboardConfig): LabeledEntity[][] {
  return [
    d.calendars,
    d.todos,
    d.scenes,
    d.covers,
    d.locks,
    d.obstruction_sensors,
    d.cameras,
    d.lights,
    d.fans,
    d.media_players,
    d.climate,
    d.telemetry_sensors,
    d.safety_sensors,
    d.persons,
    d.homeInfo,
  ];
}

/** Entity ids of the printers (non-null), in config order. */
export function printerEntities(d: DashboardConfig): string[] {
  const ids: string[] = [];
  for (const p of d.printers) for (const k of PRINTER_ENTITY_KEYS) if (p[k]) ids.push(p[k]!);
  return ids;
}

/**
 * Entities the dashboard only displays: streamed over /ws, but never part
 * of the service allowlist (configuredEntities).
 */
export function readOnlyEntities(d: DashboardConfig): Set<string> {
  const ids = new Set(printerEntities(d));
  if (d.house3dLightsEntity) ids.add(d.house3dLightsEntity);
  for (const s of d.screens) if (s.statusEntity) ids.add(s.statusEntity);
  if (d.package.entity) ids.add(d.package.entity);
  // Climate card: streamed only; its service calls go through POST /api/climate.
  for (const id of climateCardEntities(d)) ids.add(id);
  return ids;
}

/** Configured helper entity ids (non-null). */
export function helperEntities(d: DashboardConfig): string[] {
  return HELPER_KEYS.map((k) => d.helpers[k]).filter((x): x is string => x !== null);
}

/** Every entity id referenced by the config (used for WS filtering + service allowlist). */
export function configuredEntities(d: DashboardConfig): Set<string> {
  const ids = new Set<string>();
  if (d.weather) ids.add(d.weather.entity_id);
  for (const l of entityLists(d)) for (const e of l) ids.add(e.entity_id);
  for (const id of helperEntities(d)) ids.add(id);
  return ids;
}

/** UI-safe projection of the config. Never includes HA URL or tokens. */
export function publicConfig(rc: RuntimeConfig, calendars: CalendarEntity[] = rc.dashboard.calendars) {
  const d = rc.dashboard;
  const n = (...ls: unknown[][]) => ls.reduce((a, l) => a + l.length, 0);
  return {
    title: d.title,
    perfMode: d.perfMode,
    defaultView: d.defaultView,
    demo: rc.demo,
    widgets: {
      weather: d.weather !== null,
      calendar: calendars.length > 0 || d.calendars_auto,
      todos: d.todos.length > 0,
      controls: n(d.scenes, d.lights, d.fans, d.media_players, d.climate, d.covers, d.locks) > 0,
      homeInfo:
        n(d.homeInfo, d.covers, d.locks, d.obstruction_sensors, d.telemetry_sensors, d.safety_sensors, d.persons) > 0 ||
        d.helpers.dinner_tonight !== null ||
        d.helpers.family_note !== null,
      cameras: d.cameras.length > 0,
    },
    weather: d.weather,
    /** Effective list (explicit + auto-discovered) for the legend. */
    calendars,
    calendarsAuto: d.calendars_auto,
    calendarDays: d.calendarDays,
    calendarIdleResetMinutes: d.calendarIdleResetMinutes,
    todos: d.todos,
    scenes: d.scenes,
    helpers: d.helpers,
    activeViewOptions: [...ACTIVE_VIEW_OPTIONS],
    covers: d.covers,
    locks: d.locks,
    /** Lock tiles are tappable (lock, confirmed unlock). */
    locksControls: d.locks_controls && d.locks.length > 0,
    obstruction_sensors: d.obstruction_sensors,
    cameras: d.cameras.map((c) => ({ id: c.id, entity_id: c.entity_id, label: c.label, refreshSeconds: c.refreshSeconds })),
    lights: d.lights,
    fans: d.fans,
    media_players: d.media_players,
    climate: d.climate,
    /** Home view Climate card (null = hidden); state via GET /api/climate. */
    climateCard: d.climateCard,
    /** Climate card shows setpoint / mode controls. */
    climateControls: d.climateControls && d.climateCard?.thermostat != null,
    telemetry_sensors: d.telemetry_sensors,
    safety_sensors: d.safety_sensors,
    persons: d.persons.map((p) => ({ entity_id: p.entity_id, label: p.label })),
    homeInfo: d.homeInfo,
    home_info_title: d.homeInfoTitle,
    /** Print Farm rows (entity ids only; image_entity is served by /api/printers/:index/image). */
    printers: d.printers,
    /** Entity mirrored onto the 3D model's Lights toggle ('' = none). */
    house3d_lights_entity: d.house3dLightsEntity ?? '',
    screensaver: publicScreensaver(rc),
    /** Screens for ?screen=<id> (no service strings). */
    screens: d.screens.map((s) => ({ id: s.id, label: s.label })),
    /** Package detected pill is configured (state via GET /api/package and /ws). */
    packageConfigured: d.package.entity !== null,
    /** 3D tab model status (no file paths). */
    house3d: publicHouse3d(rc),
  };
}

/** UI-safe 3D model status for /api/config (checks the disk; no paths). */
export function publicHouse3d(rc: RuntimeConfig): { configured: boolean; available: boolean; demo: boolean } {
  if (!rc.house3d) return { configured: false, available: false, demo: false };
  const { configured, available, demo } = publicHouse3dStatus(resolveHouse3dSource(rc.house3d));
  return { configured, available, demo };
}

/**
 * UI-safe screensaver settings (no album URL or token). `enabled` = a photo
 * source exists (an album, or generated demo photos in demo mode).
 */
export function publicScreensaver(rc: RuntimeConfig) {
  const s = rc.dashboard.screensaver;
  return {
    enabled: s.album !== null || rc.demo,
    idleMinutes: s.idleMinutes,
    intervalSeconds: s.intervalSeconds,
    quiet: { start: s.quietStart, end: s.quietEnd, mode: s.quietMode },
  };
}

export type PublicConfig = ReturnType<typeof publicConfig>;
