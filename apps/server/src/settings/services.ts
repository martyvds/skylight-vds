/**
 * Per-screen hardware service strings (add-on option `screens`).
 *
 * A service string is either an entity (`button.*`, `switch.*`, `number.*`)
 * or a plain `domain.service` (e.g. `rest_command.kitchen_brightness`).
 * They are called only by the server, through the HA API (ha.callService,
 * which is POST /core/api/services/<domain>/<service> under the Supervisor).
 * The browser never sees them: it only gets capability booleans.
 *
 * Kiosk API keys (e.g. FreeKiosk) live in the HA rest_command definitions,
 * never in the add-on options or the browser.
 */

export const SERVICE_STRING_RE = /^[a-z_]+\.[a-z0-9_]+$/;

export type ServiceTarget =
  /** An entity whose domain implies the service (button.press, switch.turn_on, number.set_value). */
  | { kind: 'entity'; domain: 'button' | 'switch' | 'number'; service: string; entityId: string }
  /** A plain `domain.service`, called with the data as service data. */
  | { kind: 'service'; domain: string; service: string };

const ENTITY_SERVICES = { button: 'press', switch: 'turn_on', number: 'set_value' } as const;

/** Parse a service string; null when blank or invalid. */
export function parseServiceString(v: unknown): ServiceTarget | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!SERVICE_STRING_RE.test(s)) return null;
  const dot = s.indexOf('.');
  const domain = s.slice(0, dot);
  const rest = s.slice(dot + 1);
  if (domain === 'button' || domain === 'switch' || domain === 'number') {
    return { kind: 'entity', domain, service: ENTITY_SERVICES[domain], entityId: s };
  }
  return { kind: 'service', domain, service: rest };
}

/** Supervisor REST path of the call (documentation, logs). */
export function supervisorPath(t: ServiceTarget): string {
  return `/core/api/services/${t.domain}/${t.service}`;
}

export interface ServiceCall {
  domain: string;
  service: string;
  data: Record<string, unknown>;
}

/** Call for a screen on / off trigger (no value). */
export function triggerCall(t: ServiceTarget): ServiceCall {
  if (t.kind === 'entity') {
    // number.* as an on/off trigger makes no sense without a value; send 1.
    const data: Record<string, unknown> = { entity_id: t.entityId };
    if (t.domain === 'number') data.value = 1;
    return { domain: t.domain, service: t.service, data };
  }
  return { domain: t.domain, service: t.service, data: {} };
}

/** 0-100 → 0..max, rounded, clamped. */
export function scaleBrightness(pct: number, max: number): number {
  const p = Math.min(100, Math.max(0, Number.isFinite(pct) ? pct : 0));
  const m = Math.max(1, Math.round(max));
  return Math.round((p / 100) * m);
}

/**
 * Call that sets the screen brightness. `pct` is 0-100, scaled by
 * `max` and sent under `key` (FreeKiosk rest_commands use "value").
 * number.* always gets `{ entity_id, value }`.
 */
export function brightnessCall(t: ServiceTarget, pct: number, key = 'value', max = 100): ServiceCall {
  const scaled = scaleBrightness(pct, max);
  if (t.kind === 'entity') {
    const data: Record<string, unknown> = { entity_id: t.entityId };
    if (t.domain === 'number') data.value = scaled;
    return { domain: t.domain, service: t.service, data };
  }
  return { domain: t.domain, service: t.service, data: { [key]: scaled } };
}
