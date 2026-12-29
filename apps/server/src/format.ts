import { ACTIVE_VIEW_OPTIONS, type DashboardConfig, type LabeledEntity } from './config.js';
import type { HaCalendarEvent, HaForecast, HaState, HaTodoItem } from './ha/types.js';

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

export function formatWeather(entity_id: string, state: HaState | null, forecast: HaForecast[]) {
  const a = state?.attributes ?? {};
  return {
    entity_id,
    available: state !== null && state.state !== 'unavailable',
    condition: state?.state ?? 'unknown',
    temperature: num(a.temperature),
    temperatureUnit: str(a.temperature_unit) ?? '°',
    humidity: num(a.humidity),
    windSpeed: num(a.wind_speed),
    windSpeedUnit: str(a.wind_speed_unit),
    forecast: forecast.slice(0, 7).map((f) => ({
      datetime: f.datetime,
      condition: f.condition ?? 'unknown',
      temperature: num(f.temperature),
      templow: num(f.templow),
      precipitationProbability: num(f.precipitation_probability),
    })),
  };
}

export interface CalendarEventOut {
  id: string;
  calendar: string;
  label: string;
  color: string;
  summary: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string | null;
  description: string | null;
}

export function formatCalendarEvent(
  cal: { entity_id: string; label: string; color: string },
  ev: HaCalendarEvent,
  index: number,
): CalendarEventOut {
  const allDay = !ev.start.dateTime;
  return {
    id: `${cal.entity_id}:${ev.uid ?? index}:${ev.recurrence_id ?? ''}:${ev.start.dateTime ?? ev.start.date ?? ''}`,
    calendar: cal.entity_id,
    label: cal.label,
    color: cal.color,
    summary: ev.summary || '(untitled)',
    start: ev.start.dateTime ?? ev.start.date ?? '',
    end: ev.end.dateTime ?? ev.end.date ?? '',
    allDay,
    location: nonBlank(ev.location),
    description: nonBlank(ev.description),
  };
}

/** Trimmed string, or null for missing / blank / non-string values. */
function nonBlank(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
}

export function sortEvents(events: CalendarEventOut[]): CalendarEventOut[] {
  // All-day dates ("YYYY-MM-DD") compare as local midnight.
  const key = (e: CalendarEventOut) =>
    e.allDay ? new Date(`${e.start}T00:00:00`).getTime() : new Date(e.start).getTime();
  return [...events].sort((a, b) => key(a) - key(b) || a.summary.localeCompare(b.summary));
}

export function formatTodoItem(i: HaTodoItem) {
  return {
    uid: i.uid,
    summary: i.summary,
    status: i.status === 'completed' ? 'completed' : 'needs_action',
    due: i.due ?? null,
  } as const;
}

const OPENING_CLASSES = new Set(['door', 'garage_door', 'window', 'opening', 'garage']);
const DEAD = new Set(['unavailable', 'unknown']);
const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1).replace(/_/g, ' ');

/** How a status tile should be phrased; defaults to inferring from the domain. */
export type StatusKind = 'auto' | 'obstruction' | 'safety';

export interface StatusItemOut {
  entity_id: string;
  label: string;
  domain: string;
  state: string;
  display: string;
  attention: boolean;
}

export function formatHomeInfoItem(cfg: LabeledEntity, s: HaState | null, kind: StatusKind = 'auto'): StatusItemOut {
  const domain = cfg.entity_id.split('.')[0]!;
  const base = { entity_id: cfg.entity_id, label: cfg.label, domain, state: s?.state ?? 'unavailable' };
  if (!s || DEAD.has(s.state)) {
    return { ...base, display: 'Unavailable', attention: true };
  }
  const st = s.state;
  const a = s.attributes;
  switch (domain) {
    case 'lock':
      return { ...base, display: cap(st), attention: st !== 'locked' };
    case 'binary_sensor': {
      if (kind === 'obstruction') return { ...base, display: st === 'on' ? 'Obstructed' : 'Clear', attention: st === 'on' };
      if (kind === 'safety') return { ...base, display: st === 'on' ? 'Alert' : 'OK', attention: st === 'on' };
      const dc = str(a.device_class) ?? '';
      const isOpening = OPENING_CLASSES.has(dc) || /door|window|garage/.test(cfg.entity_id);
      if (isOpening) return { ...base, display: st === 'on' ? 'Open' : 'Closed', attention: st === 'on' };
      return { ...base, display: st === 'on' ? 'Detected' : 'Clear', attention: st === 'on' };
    }
    case 'cover':
      return { ...base, display: cap(st), attention: st === 'open' || st === 'opening' };
    case 'person':
    case 'device_tracker':
      return { ...base, display: st === 'home' ? 'Home' : st === 'not_home' ? 'Away' : cap(st), attention: false };
    case 'sensor':
    case 'input_number': {
      const unit = str(a.unit_of_measurement) ?? '';
      const n = Number(st);
      const val = Number.isFinite(n) ? String(Math.round(n * 10) / 10) : st;
      const sep = unit && !unit.startsWith('°') && unit !== '%' ? ' ' : '';
      return { ...base, display: `${val}${sep}${unit}`, attention: false };
    }
    default:
      return { ...base, display: cap(st), attention: false };
  }
}

export interface PersonOut {
  entity_id: string;
  label: string;
  state: string;
  home: boolean;
  display: string;
}

export function formatPerson(cfg: LabeledEntity, s: HaState | null): PersonOut {
  const it = formatHomeInfoItem(cfg, s);
  return { entity_id: cfg.entity_id, label: cfg.label, state: it.state, home: it.state === 'home', display: it.display };
}

/* ------------------------------- helpers ------------------------------- */

export interface HelpersOut {
  dinner_tonight: string | null;
  family_note: string | null;
  night_dim: boolean | null;
  kiosk_screensaver: boolean | null;
  active_view: string | null;
}

function textValue(s: HaState | null | undefined): string | null {
  if (!s || DEAD.has(s.state)) return null;
  const v = s.state.trim();
  return v === '' ? null : v;
}

function boolValue(s: HaState | null | undefined): boolean | null {
  if (!s || DEAD.has(s.state)) return null;
  return s.state === 'on';
}

/**
 * Helper values for the UI. `null` means "not configured, unset, empty,
 * unknown or unavailable" so the UI can simply hide it.
 */
export function formatHelpers(d: DashboardConfig, states: Map<string, HaState>): HelpersOut {
  const get = (id: string | null) => (id ? states.get(id) : undefined);
  const view = textValue(get(d.helpers.active_view));
  return {
    dinner_tonight: textValue(get(d.helpers.dinner_tonight)),
    family_note: textValue(get(d.helpers.family_note)),
    night_dim: boolValue(get(d.helpers.night_dim)),
    kiosk_screensaver: boolValue(get(d.helpers.kiosk_screensaver)),
    active_view: view !== null && (ACTIVE_VIEW_OPTIONS as readonly string[]).includes(view) ? view : null,
  };
}

/* ------------------------------- controls ------------------------------- */

const alive = (s: HaState | undefined) => s !== undefined && s.state !== 'unavailable';

export function formatControls(d: DashboardConfig, states: Map<string, HaState>) {
  return {
    scenes: d.scenes.map((s) => ({
      entity_id: s.entity_id,
      label: s.label,
      available: alive(states.get(s.entity_id)),
    })),
    lights: d.lights.map((l) => {
      const s = states.get(l.entity_id);
      const b = num(s?.attributes.brightness);
      return {
        entity_id: l.entity_id,
        label: l.label,
        state: s?.state ?? 'unavailable',
        on: s?.state === 'on',
        brightnessPct: b === null ? null : Math.round((b / 255) * 100),
      };
    }),
    fans: d.fans.map((f) => {
      const s = states.get(f.entity_id);
      return {
        entity_id: f.entity_id,
        label: f.label,
        state: s?.state ?? 'unavailable',
        on: s?.state === 'on',
        percentage: num(s?.attributes.percentage),
      };
    }),
    media_players: d.media_players.map((m) => {
      const s = states.get(m.entity_id);
      const a = s?.attributes ?? {};
      return {
        entity_id: m.entity_id,
        label: m.label,
        state: s?.state ?? 'unavailable',
        playing: s?.state === 'playing',
        title: str(a.media_title),
        artist: str(a.media_artist),
        volume: num(a.volume_level),
        muted: a.is_volume_muted === true,
      };
    }),
    climate: d.climate.map((c) => {
      const s = states.get(c.entity_id);
      const a = s?.attributes ?? {};
      return {
        entity_id: c.entity_id,
        label: c.label,
        mode: s?.state ?? 'unavailable',
        modes: Array.isArray(a.hvac_modes) ? a.hvac_modes.filter((x): x is string => typeof x === 'string') : [],
        action: str(a.hvac_action),
        current: num(a.current_temperature),
        target: num(a.temperature),
        targetLow: num(a.target_temp_low),
        targetHigh: num(a.target_temp_high),
        step: num(a.target_temp_step) ?? 1,
        unit: str(a.temperature_unit) ?? '°',
      };
    }),
    covers: d.covers.map((c) => formatHomeInfoItem(c, states.get(c.entity_id) ?? null)),
    locks: d.locks.map((l) => formatHomeInfoItem(l, states.get(l.entity_id) ?? null)),
    obstruction_sensors: d.obstruction_sensors.map((o) =>
      formatHomeInfoItem(o, states.get(o.entity_id) ?? null, 'obstruction'),
    ),
  };
}
