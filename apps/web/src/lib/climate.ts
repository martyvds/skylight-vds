/**
 * Climate card logic without React (unit-testable): setpoint stepping and
 * clamping, display helpers, and a small controller for the debounced,
 * optimistic setpoint / mode calls (rolled back on error). React glue lives
 * in widgets/climate.tsx; calls go to POST /api/climate.
 */
import type { ClimateCall, ThermostatData } from './types';

/** Repeated taps within this window are sent as one call. */
export const SETPOINT_DEBOUNCE_MS = 1000;
/** Optimistic values are dropped if HA hasn't confirmed them by then. */
export const CONFIRM_TIMEOUT_MS = 15_000;
export const ERROR_SHOW_MS = 6_000;

export type Setpoint = { kind: 'single'; temperature: number } | { kind: 'range'; low: number; high: number };
export type RangeEnd = 'low' | 'high';

type Limits = Pick<ThermostatData, 'min_temp' | 'max_temp' | 'step'>;

function decimals(step: number): number {
  const s = String(step);
  const i = s.indexOf('.');
  return i === -1 ? 0 : Math.min(3, s.length - i - 1);
}

/** Round to the thermostat's step grid and clamp to [min_temp, max_temp]. */
export function clampSetpoint(value: number, t: Limits): number {
  const step = t.step > 0 ? t.step : 1;
  const rounded = Number((Math.round(value / step) * step).toFixed(decimals(step)));
  return Math.min(t.max_temp, Math.max(t.min_temp, rounded));
}

/** One step up (+1) or down (-1), clamped. */
export function stepSetpoint(value: number, dir: 1 | -1, t: Limits): number {
  return clampSetpoint(value + dir * (t.step > 0 ? t.step : 1), t);
}

/** Minimum distance between the low and high setpoints in heat_cool: 2 °F or 1 °C. */
export function rangeGap(unit?: string): number {
  return unit && /c/i.test(unit) ? 1 : 2;
}

/** Step one end of a low / high pair, keeping low <= high - gap. */
export function stepRange(low: number, high: number, end: RangeEnd, dir: 1 | -1, t: Limits, unit = '°F'): { low: number; high: number } {
  const gap = rangeGap(unit);
  const v = stepSetpoint(end === 'low' ? low : high, dir, t);
  if (end === 'low') {
    if (dir < 0) return { low: v, high };
    // If HA already reports a narrower range, raising low must not widen the error.
    const next = Math.min(v, Number((high - gap).toFixed(3)));
    return { low: Math.max(low, next), high };
  }
  if (dir > 0) return { low, high: v };
  const next = Math.max(v, Number((low + gap).toFixed(3)));
  return { low, high: Math.min(high, next) };
}

/** Setpoint kind of the thermostat's current mode (the BFF decides; older payloads fall back to `dual`). */
export function setpointKind(t: ThermostatData): 'single' | 'range' | 'none' {
  if (t.hvac_mode === 'off') return 'none';
  if (t.setpoint_kind) return t.setpoint_kind;
  if (t.dual) return 'range';
  return t.temperature !== null ? 'single' : 'none';
}

/**
 * The thermostat's setpoint as HA reports it, for the kind the current mode
 * uses (heat / cool: temperature, heat_cool: low + high); null = none (off,
 * or the mode's values aren't reported).
 */
export function serverSetpoint(t: ThermostatData): Setpoint | null {
  const kind = setpointKind(t);
  if (kind === 'range' && t.target_temp_low !== null && t.target_temp_high !== null) {
    return { kind: 'range', low: t.target_temp_low, high: t.target_temp_high };
  }
  if (kind === 'single' && t.temperature !== null) return { kind: 'single', temperature: t.temperature };
  return null;
}

/** Preset label: "going_to_sleep" → "Going to sleep"; "none" / empty → null (hidden). */
export function presetLabel(preset: string | null | undefined): string | null {
  if (!preset || preset === 'none') return null;
  const words = preset.replace(/_/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : null;
}

export function sameSetpoint(a: Setpoint | null, b: Setpoint | null): boolean {
  if (!a || !b) return a === b;
  if (a.kind === 'single' && b.kind === 'single') return a.temperature === b.temperature;
  if (a.kind === 'range' && b.kind === 'range') return a.low === b.low && a.high === b.high;
  return false;
}

export function setpointCall(p: Setpoint): ClimateCall {
  return p.kind === 'single'
    ? { service: 'set_temperature', temperature: p.temperature }
    : { service: 'set_temperature', target_temp_low: p.low, target_temp_high: p.high };
}

const MODE_LABELS: Record<string, string> = {
  off: 'Off',
  heat: 'Heat',
  cool: 'Cool',
  heat_cool: 'Auto',
  auto: 'Auto',
  dry: 'Dry',
  fan_only: 'Fan',
};

/** Short chip label for an hvac mode ("heat_cool" → "Auto", like the Controls tab; "Heat/Cool" when HA's auto exists too). */
export function modeLabel(mode: string, modes: readonly string[] = []): string {
  if (mode === 'heat_cool' && modes.includes('auto')) return 'Heat/Cool';
  return MODE_LABELS[mode] ?? mode.charAt(0).toUpperCase() + mode.slice(1).replace(/_/g, ' ');
}

/** "heating" → "Heating"; null / "off" / "idle" stay subtle. */
export function actionLabel(action: string | null): string | null {
  if (!action) return null;
  return action.charAt(0).toUpperCase() + action.slice(1).replace(/_/g, ' ');
}

/** "70°" (unit symbol omitted, the card shows it once); "—" when unknown. */
export function formatTemp(v: number | null | undefined, digits?: number): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const d = digits ?? (Number.isInteger(v) ? 0 : 1);
  return `${v.toFixed(d)}°`;
}

/* ------------------------------ controller ------------------------------ */

export interface ClimateControllerState {
  /** Optimistic setpoint shown instead of HA's (null = show HA's). */
  setpoint: Setpoint | null;
  /** Optimistic hvac mode (null = show HA's). */
  mode: string | null;
  error: string | null;
}

export type ClimateSend = (call: ClimateCall) => Promise<unknown>;

export interface ClimateControllerDeps {
  send: ClimateSend;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  debounceMs?: number;
}

/**
 * Setpoint taps update the shown value at once and are sent as one
 * climate.set_temperature call SETPOINT_DEBOUNCE_MS after the last tap.
 * A failed call rolls back to HA's value and shows an error. The optimistic
 * value is kept until HA reports it (observe), so the display doesn't jump
 * back while the state change is in flight. Mode chips send right away.
 */
export class ClimateController {
  private s: ClimateControllerState = { setpoint: null, mode: null, error: null };
  private server: ThermostatData | null = null;
  private listeners = new Set<(s: ClimateControllerState) => void>();
  private debounce: unknown = null;
  private confirmTimer: unknown = null;
  private modeTimer: unknown = null;
  private errorTimer: unknown = null;
  /** Bumped on every new edit, so a stale failure can't roll back a newer one. */
  private gen = 0;
  /** HA's setpoint when the pending value was sent (undefined = nothing sent yet). */
  private sentFrom: Setpoint | null | undefined = undefined;
  private readonly send: ClimateSend;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;
  private readonly debounceMs: number;

  constructor(deps: ClimateControllerDeps) {
    this.send = deps.send;
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
    this.debounceMs = deps.debounceMs ?? SETPOINT_DEBOUNCE_MS;
  }

  get state(): ClimateControllerState {
    return this.s;
  }

  subscribe(fn: (s: ClimateControllerState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Setpoint to display: the optimistic one, else HA's. */
  private unit = '°F';
  setUnit(unit: string): void {
    this.unit = unit;
  }

  shown(t: ThermostatData): Setpoint | null {
    if (t.hvac_mode === 'off') return null;
    return this.s.setpoint ?? serverSetpoint(t);
  }

  shownMode(t: ThermostatData): string | null {
    return this.s.mode ?? t.hvac_mode;
  }

  /** Feed the latest thermostat state from HA. */
  observe(t: ThermostatData | null): void {
    this.server = t;
    const patch: Partial<ClimateControllerState> = {};
    if (this.s.setpoint && this.debounce === null && t && sameSetpoint(this.s.setpoint, serverSetpoint(t))) {
      this.clearTimer(this.confirmTimer);
      patch.setpoint = null;
    }
    // After a call went out, any new value from HA wins, even one that isn't
    // ours (e.g. the thermostat's own schedule stepped in): show what HA reports.
    if (
      this.s.setpoint &&
      this.debounce === null &&
      this.sentFrom !== undefined &&
      t &&
      !sameSetpoint(serverSetpoint(t), this.sentFrom)
    ) {
      this.clearTimer(this.confirmTimer);
      patch.setpoint = null;
    }
    // The mode changed to one with another setpoint kind: drop the optimistic
    // value (and any pending send) and show what HA reports.
    if (this.s.setpoint && t && setpointKind(t) !== this.s.setpoint.kind) {
      this.clearTimer(this.debounce);
      this.debounce = null;
      this.clearTimer(this.confirmTimer);
      patch.setpoint = null;
    }
    if (this.s.mode !== null && t && t.hvac_mode === this.s.mode) {
      this.clearTimer(this.modeTimer);
      patch.mode = null;
    }
    if (!t || t.status !== 'ok') {
      this.cancelAll();
      if (this.s.setpoint || this.s.mode) Object.assign(patch, { setpoint: null, mode: null });
    }
    if (Object.keys(patch).length > 0) this.set(patch);
  }

  /** Setpoint buttons work: a connected thermostat whose mode has that setpoint, no mode change in flight. */
  canStep(t: ThermostatData | null = this.server): boolean {
    return !!t && t.status === 'ok' && this.s.mode === null && setpointKind(t) !== 'none';
  }

  /** - / + on the single setpoint (heat / cool). */
  stepSingle(dir: 1 | -1): void {
    const t = this.server;
    if (!t || !this.canStep(t) || setpointKind(t) !== 'single') return;
    const cur = this.shown(t);
    const base = cur && cur.kind === 'single' ? cur.temperature : (t.current_temperature ?? t.min_temp);
    this.edit({ kind: 'single', temperature: stepSetpoint(base, dir, t) });
  }

  /** - / + on one end of the low / high pair. */
  stepRange(end: RangeEnd, dir: 1 | -1): void {
    const t = this.server;
    if (!t || !this.canStep(t) || setpointKind(t) !== 'range') return;
    const cur = this.shown(t);
    if (!cur || cur.kind !== 'range') return;
    const next = stepRange(cur.low, cur.high, end, dir, t, this.unit);
    this.edit({ kind: 'range', ...next });
  }

  /** A mode chip: optimistic, sent right away. */
  setMode(mode: string): void {
    const t = this.server;
    if (!t || !t.hvac_modes.includes(mode) || this.shownMode(t) === mode) return;
    this.flush();
    const gen = ++this.gen;
    this.clearTimer(this.modeTimer);
    this.modeTimer = this.setTimer(() => this.set({ mode: null }), CONFIRM_TIMEOUT_MS);
    this.set({ mode, error: null });
    this.send({ service: 'set_hvac_mode', hvac_mode: mode }).catch((err) => {
      if (gen !== this.gen && this.s.mode !== mode) return;
      this.clearTimer(this.modeTimer);
      this.set({ mode: null });
      this.fail(`Couldn't set mode${errText(err)}`);
    });
  }

  /** Send a pending setpoint now (e.g. on unmount). */
  flush(): void {
    if (this.debounce === null) return;
    this.clearTimer(this.debounce);
    this.debounce = null;
    this.commit();
  }

  dismissError(): void {
    this.clearTimer(this.errorTimer);
    if (this.s.error) this.set({ error: null });
  }

  dispose(): void {
    this.flush();
    this.cancelAll();
    this.clearTimer(this.errorTimer);
    this.listeners.clear();
  }

  private edit(p: Setpoint): void {
    this.gen++;
    this.sentFrom = undefined;
    this.clearTimer(this.debounce);
    this.clearTimer(this.confirmTimer);
    this.set({ setpoint: p, error: null });
    this.debounce = this.setTimer(() => {
      this.debounce = null;
      this.commit();
    }, this.debounceMs);
  }

  private commit(): void {
    const p = this.s.setpoint;
    if (!p) return;
    // Unchanged after all (e.g. + then -): nothing to send.
    if (this.server && sameSetpoint(p, serverSetpoint(this.server))) {
      this.set({ setpoint: null });
      return;
    }
    const gen = this.gen;
    this.sentFrom = this.server ? serverSetpoint(this.server) : null;
    this.confirmTimer = this.setTimer(() => {
      if (gen === this.gen) this.set({ setpoint: null });
    }, CONFIRM_TIMEOUT_MS);
    this.send(setpointCall(p)).then(
      () => {
        // HA may already have reported the new value before the call returned.
        if (gen === this.gen && this.server && sameSetpoint(p, serverSetpoint(this.server))) {
          this.clearTimer(this.confirmTimer);
          this.set({ setpoint: null });
        }
      },
      (err) => {
        if (gen !== this.gen) return; // a newer edit owns the display now
        this.clearTimer(this.confirmTimer);
        this.set({ setpoint: null });
        this.fail(`Couldn't set temperature${errText(err)}`);
      },
    );
  }

  private cancelAll(): void {
    this.clearTimer(this.debounce);
    this.debounce = null;
    this.clearTimer(this.confirmTimer);
    this.clearTimer(this.modeTimer);
  }

  private fail(msg: string): void {
    this.clearTimer(this.errorTimer);
    this.errorTimer = this.setTimer(() => this.set({ error: null }), ERROR_SHOW_MS);
    this.set({ error: msg });
  }

  private set(patch: Partial<ClimateControllerState>): void {
    this.s = { ...this.s, ...patch };
    for (const l of this.listeners) l(this.s);
  }
}

function errText(err: unknown): string {
  return err instanceof Error && err.message ? `: ${err.message}` : '';
}
