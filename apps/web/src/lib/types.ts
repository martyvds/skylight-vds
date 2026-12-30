// Response shapes of the BFF (apps/server). Keep in sync with apps/server/src/app.ts.

export interface LabeledEntity {
  entity_id: string;
  label: string;
}

export type HelperKey = 'night_dim' | 'kiosk_screensaver' | 'dinner_tonight' | 'family_note' | 'active_view';

/** GET /api/config (publicConfig in apps/server/src/config.ts). */
export interface UiConfig {
  title: string;
  perfMode: boolean;
  defaultView: ViewId;
  demo: boolean;
  widgets: {
    weather: boolean;
    calendar: boolean;
    todos: boolean;
    controls: boolean;
    homeInfo: boolean;
    cameras: boolean;
  };
  weather: { entity_id: string; forecast: string } | null;
  /** Effective calendars (explicit + auto-discovered) at the time of the request. */
  calendars: CalendarInfo[];
  /** calendars_auto: the list may grow; prefer CalendarData.calendars when present. */
  calendarsAuto: boolean;
  calendarDays: number;
  /** Calendar view: minutes idle before the date resets to today (0 = off). Optional for older cached payloads. */
  calendarIdleResetMinutes?: number;
  todos: Array<LabeledEntity & { person: string | null }>;
  scenes: LabeledEntity[];
  /** Helper entity ids (null = not configured). */
  helpers: Record<HelperKey, string | null>;
  /** Options of the active_view input_select, e.g. Home, Calendar, ... */
  activeViewOptions: string[];
  covers: LabeledEntity[];
  locks: LabeledEntity[];
  /** Lock tiles are tappable (lock; unlock after confirmation). Optional for older cached payloads (= off). */
  locksControls?: boolean;
  obstruction_sensors: LabeledEntity[];
  cameras: Array<{ id: string; entity_id: string; label: string; refreshSeconds: number }>;
  lights: LabeledEntity[];
  fans: LabeledEntity[];
  media_players: LabeledEntity[];
  climate: LabeledEntity[];
  /** Home view Climate card (null = hidden). Optional for older cached payloads (= hidden). */
  climateCard?: ClimateCardConfig | null;
  /** Climate card shows setpoint / mode controls. Optional for older cached payloads (= off). */
  climateControls?: boolean;
  telemetry_sensors: LabeledEntity[];
  safety_sensors: LabeledEntity[];
  persons: LabeledEntity[];
  homeInfo: LabeledEntity[];
  /** Title of the Home view's status card ('Security' when blank). Optional for older cached payloads. */
  home_info_title?: string;
  /** Print Farm rows. Optional for older cached payloads (= none). */
  printers?: PrinterConfig[];
  /** Entity mirrored onto the 3D model's Lights toggle ('' = none). Optional for older cached payloads. */
  house3d_lights_entity?: string;
  /** Screensaver settings (publicScreensaver). Optional for older cached payloads. */
  screensaver?: ScreensaverSettings;
  /** 3D tab model status (publicHouse3d; no paths). Optional for older cached payloads. */
  house3d?: { configured: boolean; available: boolean; demo: boolean };
  /** Configured screens incl. the implicit "default" one (no service strings). Optional for older cached payloads. */
  screens?: ScreenInfo[];
  /** A package entity is configured (GET /api/package). Optional for older cached payloads. */
  packageConfigured?: boolean;
}

/* ------------------------------ climate card ------------------------------ */

/** publicConfig().climateCard (apps/server/src/config.ts ClimateCardConfig). */
export interface ClimateCardConfig {
  thermostat: LabeledEntity | null;
  sensors: Array<LabeledEntity & { humidity_entity: string | null }>;
}

/** 'missing' = not in HA (yet); 'unavailable' = in HA but offline. */
export type ClimateEntityStatus = 'ok' | 'missing' | 'unavailable';

/** apps/server/src/climate.ts ThermostatOut */
export interface ThermostatData {
  entity_id: string;
  label: string;
  status: ClimateEntityStatus;
  hvac_mode: string | null;
  hvac_modes: string[];
  hvac_action: string | null;
  current_temperature: number | null;
  current_humidity: number | null;
  temperature: number | null;
  target_temp_low: number | null;
  target_temp_high: number | null;
  min_temp: number;
  max_temp: number;
  step: number;
  dual: boolean;
  /** Setpoint the current mode uses: heat / cool 'single', heat_cool 'range', off 'none'. Optional for older cached payloads. */
  setpoint_kind?: 'single' | 'range' | 'none';
  /** Current preset (read-only), null when not reported. Optional for older cached payloads. */
  preset_mode?: string | null;
  preset_modes?: string[];
  supports_single: boolean;
  supports_range: boolean;
}

/** apps/server/src/climate.ts ClimateSensorOut */
export interface ClimateSensorData {
  entity_id: string;
  label: string;
  status: ClimateEntityStatus;
  temperature: number | null;
  unit: string | null;
  humidity: { entity_id: string; status: ClimateEntityStatus; value: number | null } | null;
}

/** GET /api/climate (apps/server/src/climate.ts ClimateOut). */
export interface ClimateData {
  demo: boolean;
  configured: boolean;
  controls: boolean;
  unit: string;
  thermostat: ThermostatData | null;
  sensors: ClimateSensorData[];
}

/** POST /api/climate body. */
export type ClimateCall =
  | { service: 'set_temperature'; temperature: number }
  | { service: 'set_temperature'; target_temp_low: number; target_temp_high: number }
  | { service: 'set_hvac_mode'; hvac_mode: string };

/* ------------------------------ per-screen settings ------------------------------ */

export interface ScreenInfo {
  id: string;
  label: string;
}

/** Saved per-screen settings (apps/server/src/settings/store.ts ScreenSettings); null = not overridden. */
export interface ScreenSettings {
  brightness: number | null;
  screensaverIntervalSeconds: number | null;
  screensaverIdleMinutes: number | null;
  dimLevel: number | null;
  dimStart: string | null;
  dimEnd: string | null;
  screenOffEnabled: boolean;
  screenOffTime: string;
  screenOnEnabled: boolean;
  screenOnTime: string;
}

/** Effective values (apps/server/src/settings/schedule.ts EffectiveSettings). */
export interface EffectiveScreenSettings {
  brightness: number;
  screensaverIntervalSeconds: number;
  screensaverIdleMinutes: number;
  /** null = no scheduled dimming. */
  dimLevel: number | null;
  dimStart: string;
  dimEnd: string;
  screenOffEnabled: boolean;
  screenOffTime: string;
  screenOnEnabled: boolean;
  screenOnTime: string;
}

export interface ScreenCapabilities {
  brightness: boolean;
  screenOn: boolean;
  screenOff: boolean;
  status: boolean;
}

/** GET / PUT /api/settings?screen=<id> (apps/server/src/settings/routes.ts SettingsResponse). */
export interface SettingsData {
  demo: boolean;
  screen: string;
  label: string;
  screens: ScreenInfo[];
  settings: ScreenSettings;
  defaults: EffectiveScreenSettings;
  effective: EffectiveScreenSettings;
  capabilities: ScreenCapabilities;
  /** Read-only status_entity state (present when configured). */
  status?: {
    entity_id: string;
    state: string | null;
    brightness: number | null;
    /** Tablet's actual brightness 0-100 (null = unknown). Optional for older servers. */
    brightnessPct?: number | null;
    screenOn?: boolean | null;
    screensaverActive?: boolean | null;
  } | null;
  updatedAt: string | null;
  applyError?: string;
}

export type SettingsPatch = Partial<ScreenSettings>;

/** GET /api/package and the /ws `package` message (apps/server/src/package.ts PackageStatus). */
export interface PackageStatus {
  configured: boolean;
  active: boolean;
  detectedAt: string | null;
  eventType: string | null;
}

/** One configured printer (PrinterEntity in apps/server/src/config.ts); null = not configured. */
export interface PrinterConfig {
  label: string;
  status_entity: string | null;
  progress_entity: string | null;
  remaining_entity: string | null;
  task_entity: string | null;
  online_entity: string | null;
  error_entity: string | null;
  image_entity: string | null;
}

/** Raw HA states of one printer (GET /api/printers); null = not configured / missing. */
export interface PrinterStatus {
  /** Position in config.printers (GET api/printers/:index/image). */
  index: number;
  label: string;
  status: string | null;
  progress: string | null;
  remaining: string | null;
  task: string | null;
  online: string | null;
  error: string | null;
  /** Cache-busting token for api/printers/:index/image; null = no thumbnail. */
  image: string | null;
}

export interface PrintersData {
  demo: boolean;
  printers: PrinterStatus[];
}

/** Why the 3D model is unavailable (apps/server/src/house3d/path.ts House3dReason). */
export type House3dReason = 'not-configured' | 'invalid-path' | 'outside-allowed-roots' | 'not-found' | 'not-a-file';

/** GET /api/house3d/status (apps/server/src/house3d/source.ts). */
export interface House3dStatus {
  configured: boolean;
  available: boolean;
  /** The bundled generic stand-in model (demo mode). */
  demo: boolean;
  reason?: House3dReason;
}


export type QuietMode = 'clock' | 'dim' | 'off';

/** publicScreensaver in apps/server/src/config.ts. Never contains the album URL. */
export interface ScreensaverSettings {
  /** A photo source exists (album configured, or demo photos). */
  enabled: boolean;
  /** Minutes without input before the screensaver starts (0 = not on idle). */
  idleMinutes: number;
  intervalSeconds: number;
  quiet: { start: string; end: string; mode: QuietMode };
}

export interface ScreensaverPhoto {
  /** Opaque id for api/screensaver/photo/:id. */
  id: string;
  /** Full image size as served (long edge <= 1280). */
  w: number;
  h: number;
}

/** GET /api/screensaver. */
export interface ScreensaverData extends ScreensaverSettings {
  demo: boolean;
  source: 'album' | 'demo' | 'none';
  /** Seconds per photo (same as intervalSeconds). */
  interval: number;
  photos: ScreensaverPhoto[];
  updatedAt: string | null;
  /** 'unreachable' / 'not_found' when the album couldn't be read (the last good list is kept). */
  error: string | null;
}

export type CalendarInfo = LabeledEntity & { color: string };

export type ForecastType = 'daily' | 'hourly' | 'twice_daily';

/** One merged forecast entry per local date (mergeForecastDaily in apps/server/src/weather.ts). */
export interface DailyWeather {
  /** YYYY-MM-DD in the HA time zone. */
  date: string;
  condition: string | null;
  high: number | null;
  low: number | null;
  precipitation_probability: number | null;
  source: ForecastType;
}

export type ViewId = 'home' | 'calendar' | 'chores' | 'cameras' | 'photos' | 'controls' | 'floorplan' | 'settings';

export interface WeatherData {
  demo: boolean;
  entity_id: string;
  available: boolean;
  condition: string;
  temperature: number | null;
  temperatureUnit: string;
  humidity: number | null;
  windSpeed: number | null;
  windSpeedUnit: string | null;
  forecast: Array<{
    datetime: string;
    condition: string;
    temperature: number | null;
    templow: number | null;
    precipitationProbability: number | null;
  }>;
  /** Forecast type actually used after fallback (null = no forecast). Optional for older cached payloads. */
  forecastType?: ForecastType | null;
  /** HA time zone used for `daily` dates (null = server local time). */
  timeZone?: string | null;
  /** Per-date forecast. Optional for older cached payloads. */
  daily?: DailyWeather[];
  updatedAt: string;
}

export interface CalendarEvent {
  id: string;
  calendar: string;
  label: string;
  color: string;
  summary: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string | null;
  /** Optional for older cached payloads. */
  description?: string | null;
}

/** GET /api/calendar, optionally ?start=&end= (ISO, at most 42 days). */
export interface CalendarData {
  demo: boolean;
  /** Range actually fetched (ISO). */
  start: string;
  end: string;
  events: CalendarEvent[];
  errors: string[];
  /** Calendars used for this response (legend). Optional for older cached payloads. */
  calendars?: CalendarInfo[];
}

export type TodoStatus = 'needs_action' | 'completed';

export interface TodoItem {
  uid: string;
  summary: string;
  status: TodoStatus;
  due: string | null;
}

export interface TodoList {
  entity_id: string;
  label: string;
  person: string | null;
  items: TodoItem[];
  error: string | null;
}

export interface TodosData {
  demo: boolean;
  lists: TodoList[];
}

/** Formatted status tile (locks, covers, sensors, homeInfo). */
export interface HomeInfoItem {
  entity_id: string;
  label: string;
  domain: string;
  state: string;
  display: string;
  attention: boolean;
}

/** formatPerson in apps/server/src/format.ts. */
export interface PersonInfo {
  entity_id: string;
  /** Short name: configured label, else the first word of friendly_name. */
  label: string;
  /** Full name for tooltips. Optional for older cached payloads. */
  name?: string;
  /** HA state: home, not_home, a zone name, unknown, unavailable. */
  state: string;
  home: boolean;
  /** false = unknown / unavailable. Optional for older cached payloads. */
  available?: boolean;
  /** "Home", "Away", a zone name like "Work", or "Unknown". */
  display: string;
  /** Version token for GET api/persons/:entityId/picture; null = no picture (initials). */
  picture?: string | null;
}

/** GET /api/persons (header presence). */
export interface PersonsData {
  demo: boolean;
  persons: PersonInfo[];
}

/** Helper values; null = unset / empty / unknown / not configured. */
export interface HelperValues {
  dinner_tonight: string | null;
  family_note: string | null;
  night_dim: boolean | null;
  kiosk_screensaver: boolean | null;
  active_view: string | null;
}

export interface HelpersData {
  demo: boolean;
  entities: Record<HelperKey, string | null>;
  helpers: HelperValues;
}

export interface HomeInfoData {
  demo: boolean;
  items: HomeInfoItem[];
  garage: { covers: HomeInfoItem[]; obstruction_sensors: HomeInfoItem[] };
  locks: HomeInfoItem[];
  telemetry_sensors: HomeInfoItem[];
  safety_sensors: HomeInfoItem[];
  persons: PersonInfo[];
  helpers: HelperValues;
  cameras: Array<{ id: string; label: string; refreshSeconds: number }>;
}

export interface ClimateInfo {
  entity_id: string;
  label: string;
  mode: string;
  modes: string[];
  action: string | null;
  current: number | null;
  target: number | null;
  targetLow: number | null;
  targetHigh: number | null;
  step: number;
  unit: string;
}

export interface ControlsData {
  demo: boolean;
  scenes: Array<{ entity_id: string; label: string; available: boolean }>;
  lights: Array<{ entity_id: string; label: string; state: string; on: boolean; brightnessPct: number | null }>;
  fans: Array<{ entity_id: string; label: string; state: string; on: boolean; percentage: number | null }>;
  media_players: Array<{
    entity_id: string;
    label: string;
    state: string;
    playing: boolean;
    title: string | null;
    artist: string | null;
    volume: number | null;
    muted: boolean;
  }>;
  climate: ClimateInfo[];
  covers: HomeInfoItem[];
  locks: HomeInfoItem[];
  obstruction_sensors: HomeInfoItem[];
}

export interface HaState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
}

export type LiveMessage =
  | { type: 'snapshot'; demo: boolean; haConnected: boolean; states: Record<string, HaState> }
  | { type: 'state'; entityId: string; state: HaState | null }
  | { type: 'pong' }
  /** Screensaver timing of one screen changed (apps/server/src/broadcast.ts). */
  | {
      type: 'settings';
      screen: string;
      effective: { screensaverIntervalSeconds: number; screensaverIdleMinutes: number };
      updatedAt: string | null;
    }
  | ({ type: 'package' } & PackageStatus);

export type SettingsMessage = Extract<LiveMessage, { type: 'settings' }>;
