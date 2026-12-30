/** Device state reported by a screen's read-only status_entity. */
export type StatusState = { state: string; attributes?: Record<string, unknown> } | null | undefined;

const clampPct = (v: number) => Math.max(0, Math.min(100, Math.round(v)));

export function statusAvailable(st: StatusState): boolean {
  return !!st && st.state !== 'unavailable' && st.state !== 'unknown';
}

/** A boolean attribute; anything else (including a missing value) is unknown. */
export function statusFlag(st: StatusState, name: 'screen_on' | 'screensaver_active'): boolean | null {
  if (!statusAvailable(st)) return null;
  const v = st!.attributes?.[name];
  return typeof v === 'boolean' ? v : null;
}

/**
 * The tablet's actual brightness (0-100) from its read-only status entity:
 * - FreeKiosk `screen_brightness` attribute: always 0-100;
 * - else a `brightness` attribute: light.* uses HA's 0-255 scale; other domains
 *   are scaled by the screen's brightness_max;
 * - else a numeric state of an entity that is clearly a brightness reading.
 * null when nothing usable is reported.
 */
export function statusBrightnessPct(entityId: string, st: StatusState, brightnessMax = 100): number | null {
  if (!st || !statusAvailable(st)) return null;
  const a = st.attributes ?? {};
  const sb = a.screen_brightness;
  if (typeof sb === 'number' && Number.isFinite(sb)) return clampPct(sb);
  const max = brightnessMax > 0 ? brightnessMax : 100;
  const attr = a.brightness;
  if (typeof attr === 'number' && Number.isFinite(attr)) {
    if (entityId.startsWith('light.')) return clampPct((attr / 255) * 100);
    return clampPct((attr / max) * 100);
  }
  if (entityId.startsWith('light.')) return st.state === 'off' ? 0 : null;
  const unit = typeof a.unit_of_measurement === 'string' ? a.unit_of_measurement.trim() : '';
  const name = typeof a.friendly_name === 'string' ? a.friendly_name : '';
  const looksLikeBrightness = unit === '%' || /brightness/i.test(entityId) || /brightness/i.test(name);
  if (!looksLikeBrightness || st.state.trim() === '') return null;
  const v = Number(st.state);
  if (!Number.isFinite(v)) return null;
  return clampPct(unit === '%' ? v : (v / max) * 100);
}
