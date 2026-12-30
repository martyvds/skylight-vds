/**
 * Home view Climate card (0.1.11): pure formatting of the thermostat and
 * room sensors, and strict validation of the two climate service calls the
 * card may make (POST /api/climate). No I/O, so the rules are unit-testable.
 */
import { z } from 'zod';
import type { ClimateCardConfig, ClimateSensorEntity, LabeledEntity } from './config.js';
import type { HaState } from './ha/types.js';

/** 'missing' = not in HA (yet); 'unavailable' = in HA but offline / unknown. */
export type ClimateEntityStatus = 'ok' | 'missing' | 'unavailable';

export interface ThermostatOut {
  entity_id: string;
  label: string;
  status: ClimateEntityStatus;
  /** HA state = current hvac mode (heat, cool, heat_cool, off, ...). */
  hvac_mode: string | null;
  hvac_modes: string[];
  /** heating, cooling, idle, off, ... (null = not reported). */
  hvac_action: string | null;
  current_temperature: number | null;
  current_humidity: number | null;
  /** Single setpoint (null in range mode or when off). */
  temperature: number | null;
  target_temp_low: number | null;
  target_temp_high: number | null;
  min_temp: number;
  max_temp: number;
  step: number;
  /** Show two steppers (low / high) instead of one (= setpoint_kind 'range'). */
  dual: boolean;
  /**
   * Which setpoint the current mode uses (see setpointKindFor): heat / cool
   * → 'single', heat_cool → 'range', off → 'none'. Attributes of the other
   * kind (stale values some thermostats keep) are reported as null.
   */
  setpoint_kind: SetpointKind;
  /** Current preset (preset_mode), null when not reported. Read-only. */
  preset_mode: string | null;
  preset_modes: string[];
  /** What set_temperature accepts (from supported_features; true when not reported). */
  supports_single: boolean;
  supports_range: boolean;
}

export interface ClimateSensorOut {
  entity_id: string;
  label: string;
  status: ClimateEntityStatus;
  temperature: number | null;
  unit: string | null;
  /** null = no humidity_entity configured. */
  humidity: { entity_id: string; status: ClimateEntityStatus; value: number | null } | null;
}

/** GET /api/climate */
export interface ClimateOut {
  configured: boolean;
  /** Controls are shown (climate_controls and a connected thermostat). */
  controls: boolean;
  /** Temperature unit used for the thermostat, e.g. "°F". */
  unit: string;
  thermostat: ThermostatOut | null;
  sensors: ClimateSensorOut[];
}

export type SetpointKind = 'single' | 'range' | 'none';

/**
 * Setpoint kind for an hvac mode: heat and cool always use the single
 * `temperature`, heat_cool always uses `target_temp_low` / `target_temp_high`,
 * off has none. Other modes (auto, dry, fan_only, ...) use whatever the
 * entity reports: low/high when it has them and no single temperature, else
 * the single temperature, else none.
 */
export function setpointKindFor(
  mode: string | null,
  a: { temperature: number | null; low: number | null; high: number | null; supportsRange: boolean },
): SetpointKind {
  if (mode === 'heat' || mode === 'cool') return 'single';
  if (mode === 'heat_cool') return 'range';
  if (mode === 'off' || mode === null) return 'none';
  if (a.temperature !== null) return 'single';
  if (a.supportsRange && a.low !== null && a.high !== null) return 'range';
  return 'none';
}

/** HA climate entity feature bits. */
const FEATURE_TARGET_TEMPERATURE = 1;
const FEATURE_TARGET_TEMPERATURE_RANGE = 2;

const DEAD = new Set(['unavailable', 'unknown', '']);

/** HA's own defaults when a climate entity doesn't report min_temp / max_temp. */
export function defaultLimits(unit: string): { min: number; max: number } {
  return isFahrenheit(unit) ? { min: 45, max: 95 } : { min: 7, max: 35 };
}

function isFahrenheit(unit: string): boolean {
  return /f/i.test(unit);
}

export function num(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '' && !DEAD.has(v)) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function tempUnitOf(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (/^°?\s*F$/i.test(t)) return '°F';
  if (/^°?\s*C$/i.test(t)) return '°C';
  return null;
}

function statusOf(s: HaState | undefined | null): ClimateEntityStatus {
  if (!s) return 'missing';
  return DEAD.has(s.state) ? 'unavailable' : 'ok';
}

/**
 * Temperature unit, in order: HA core config (`unit_system.temperature`),
 * the thermostat's `temperature_unit` attribute, the first room sensor's
 * unit_of_measurement, a guess from the thermostat's temperatures (indoor
 * values above 45 can only be °F), else °C (HA's default unit system).
 */
export function resolveTemperatureUnit(
  coreUnit: string | null | undefined,
  thermostat: HaState | null | undefined,
  sensors: ReadonlyArray<HaState | null | undefined>,
): string {
  const core = tempUnitOf(coreUnit);
  if (core) return core;
  const attr = tempUnitOf(thermostat?.attributes.temperature_unit);
  if (attr) return attr;
  for (const s of sensors) {
    const u = tempUnitOf(s?.attributes.unit_of_measurement);
    if (u) return u;
  }
  if (thermostat) {
    const a = thermostat.attributes;
    const values = [a.current_temperature, a.temperature, a.max_temp].map(num).filter((x): x is number => x !== null);
    if (values.some((v) => v > 45)) return '°F';
  }
  return '°C';
}

export function formatThermostat(t: LabeledEntity, s: HaState | null | undefined, unit: string): ThermostatOut {
  const status = statusOf(s);
  const a = status === 'ok' ? s!.attributes : {};
  const limits = defaultLimits(unit);
  let min = num(a.min_temp) ?? limits.min;
  let max = num(a.max_temp) ?? limits.max;
  if (min > max) [min, max] = [max, min];
  const rawStep = num(a.target_temp_step);
  const step = rawStep !== null && rawStep > 0 ? rawStep : 1;
  const modes = Array.isArray(a.hvac_modes) ? a.hvac_modes.filter((m): m is string => typeof m === 'string' && m !== '') : [];
  const features = typeof a.supported_features === 'number' ? a.supported_features : null;
  const low = num(a.target_temp_low);
  const high = num(a.target_temp_high);
  const temperature = num(a.temperature);
  const mode = status === 'ok' ? s!.state : null;
  const supportsRange = features === null ? low !== null || high !== null : (features & FEATURE_TARGET_TEMPERATURE_RANGE) !== 0;
  const supportsSingle = features === null ? true : (features & FEATURE_TARGET_TEMPERATURE) !== 0;
  const kind = status === 'ok' ? setpointKindFor(mode, { temperature, low, high, supportsRange }) : 'none';
  const dual = kind === 'range';
  const presets = Array.isArray(a.preset_modes) ? a.preset_modes.filter((m): m is string => typeof m === 'string' && m !== '') : [];
  return {
    entity_id: t.entity_id,
    label: t.label,
    status,
    hvac_mode: mode,
    hvac_modes: modes,
    hvac_action: typeof a.hvac_action === 'string' && a.hvac_action !== '' ? a.hvac_action : null,
    current_temperature: num(a.current_temperature),
    current_humidity: num(a.current_humidity),
    temperature: kind === 'single' ? temperature : null,
    target_temp_low: kind === 'range' ? low : null,
    target_temp_high: kind === 'range' ? high : null,
    min_temp: min,
    max_temp: max,
    step,
    dual,
    setpoint_kind: kind,
    preset_mode: typeof a.preset_mode === 'string' && a.preset_mode !== '' ? a.preset_mode : null,
    preset_modes: presets,
    supports_single: supportsSingle,
    supports_range: supportsRange,
  };
}

export function formatClimateSensor(cfg: ClimateSensorEntity, states: Map<string, HaState>): ClimateSensorOut {
  const s = states.get(cfg.entity_id);
  const status = statusOf(s);
  let humidity: ClimateSensorOut['humidity'] = null;
  if (cfg.humidity_entity) {
    const h = states.get(cfg.humidity_entity);
    const hs = statusOf(h);
    humidity = { entity_id: cfg.humidity_entity, status: hs, value: hs === 'ok' ? num(h!.state) : null };
  }
  const unit = typeof s?.attributes.unit_of_measurement === 'string' ? s.attributes.unit_of_measurement : null;
  return {
    entity_id: cfg.entity_id,
    label: cfg.label,
    status,
    temperature: status === 'ok' ? num(s!.state) : null,
    unit: tempUnitOf(unit) ?? unit,
    humidity,
  };
}

export function formatClimate(
  card: ClimateCardConfig | null,
  controlsEnabled: boolean,
  states: Map<string, HaState>,
  coreUnit: string | null | undefined,
): ClimateOut {
  if (!card) return { configured: false, controls: false, unit: tempUnitOf(coreUnit) ?? '°C', thermostat: null, sensors: [] };
  const tState = card.thermostat ? states.get(card.thermostat.entity_id) : undefined;
  const unit = resolveTemperatureUnit(
    coreUnit,
    tState,
    card.sensors.map((s) => states.get(s.entity_id)),
  );
  const thermostat = card.thermostat ? formatThermostat(card.thermostat, tState, unit) : null;
  return {
    configured: true,
    controls: controlsEnabled && thermostat !== null && thermostat.status === 'ok',
    unit,
    thermostat,
    sensors: card.sensors.map((s) => formatClimateSensor(s, states)),
  };
}

/* ------------------------------ service calls ------------------------------ */

const finite = z.number().finite();

/** POST /api/climate body. Unknown keys are rejected. */
export const climateCallSchema = z
  .object({
    service: z.enum(['set_temperature', 'set_hvac_mode']),
    entity_id: z.string().optional(),
    temperature: finite.optional(),
    target_temp_low: finite.optional(),
    target_temp_high: finite.optional(),
    hvac_mode: z.string().min(1).max(40).optional(),
  })
  .strict();

export type ClimateCallBody = z.infer<typeof climateCallSchema>;

export type ClimateCallResult =
  | { ok: true; service: 'set_temperature' | 'set_hvac_mode'; data: Record<string, unknown> }
  | { ok: false; status: number; error: string };

const fail = (status: number, error: string): ClimateCallResult => ({ ok: false, status, error });

/**
 * Validate a Climate card service call against the config and the
 * thermostat's current HA state. Only the configured climate_card
 * thermostat, only climate.set_temperature (temperature, or
 * target_temp_low + target_temp_high together) and climate.set_hvac_mode
 * (a mode from hvac_modes).
 */
export function validateClimateCall(
  rawBody: unknown,
  opts: {
    card: ClimateCardConfig | null;
    controls: boolean;
    state: HaState | null | undefined;
    unit: string;
  },
): ClimateCallResult {
  const thermostat = opts.card?.thermostat ?? null;
  if (!thermostat) return fail(404, 'no climate_card thermostat configured');
  if (!opts.controls) return fail(403, 'climate controls are disabled (climate_controls: false)');
  const parsed = climateCallSchema.safeParse(rawBody ?? {});
  if (!parsed.success) {
    return fail(400, parsed.error.issues.map((i) => `${i.path.join('.') || '(body)'}: ${i.message}`).join('; '));
  }
  const b = parsed.data;
  if (b.entity_id !== undefined && b.entity_id !== thermostat.entity_id) {
    return fail(403, 'only the configured climate_card thermostat can be controlled');
  }
  const t = formatThermostat(thermostat, opts.state, opts.unit);
  if (t.status === 'missing') return fail(409, 'thermostat not connected');
  if (t.status === 'unavailable') return fail(409, 'thermostat offline');
  const entity_id = thermostat.entity_id;
  const inRange = (v: number) => v >= t.min_temp && v <= t.max_temp;

  if (b.service === 'set_hvac_mode') {
    if (b.temperature !== undefined || b.target_temp_low !== undefined || b.target_temp_high !== undefined) {
      return fail(400, 'set_hvac_mode only takes hvac_mode');
    }
    if (b.hvac_mode === undefined) return fail(400, 'hvac_mode is required');
    if (!t.hvac_modes.includes(b.hvac_mode)) return fail(400, `hvac_mode must be one of ${t.hvac_modes.join(', ') || '(none)'}`);
    return { ok: true, service: 'set_hvac_mode', data: { entity_id, hvac_mode: b.hvac_mode } };
  }

  if (b.hvac_mode !== undefined) return fail(400, 'set_temperature does not take hvac_mode here');
  const single = b.temperature !== undefined;
  const lo = b.target_temp_low;
  const hi = b.target_temp_high;
  const range = lo !== undefined || hi !== undefined;
  if (single === range) return fail(400, 'send either temperature, or target_temp_low and target_temp_high');
  // The setpoint type must match what the current mode uses.
  const mode = t.hvac_mode ?? '';
  if (t.setpoint_kind === 'none') return fail(400, `no setpoint in hvac mode "${mode}"`);
  if (single && t.setpoint_kind !== 'single') {
    return fail(400, `hvac mode "${mode}" uses target_temp_low and target_temp_high, not temperature`);
  }
  if (range && t.setpoint_kind !== 'range') return fail(400, `hvac mode "${mode}" uses temperature, not target_temp_low / high`);
  if (single) {
    if (!t.supports_single) return fail(400, 'this thermostat has no single setpoint');
    if (!inRange(b.temperature!)) return fail(400, `temperature must be between ${t.min_temp} and ${t.max_temp}`);
    return { ok: true, service: 'set_temperature', data: { entity_id, temperature: b.temperature } };
  }
  if (lo === undefined || hi === undefined) return fail(400, 'target_temp_low and target_temp_high must be sent together');
  if (!t.supports_range) return fail(400, 'this thermostat has no low / high setpoints');
  if (!inRange(lo) || !inRange(hi)) return fail(400, `setpoints must be between ${t.min_temp} and ${t.max_temp}`);
  const gap = /c/i.test(opts.unit) ? 1 : 2;
  if (Number((hi - lo).toFixed(3)) < gap) {
    return fail(400, `target_temp_high must be at least ${gap}${opts.unit} above target_temp_low`);
  }
  return { ok: true, service: 'set_temperature', data: { entity_id, target_temp_low: lo, target_temp_high: hi } };
}
