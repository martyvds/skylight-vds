/**
 * Pure scheduling rules for the per-screen settings (no timers, no I/O, so
 * they can be unit-tested with any clock). The Scheduler (scheduler.ts)
 * feeds them the local minute of the HA time zone.
 */
import type { DashboardConfig, ScreenConfig } from '../config.js';
import type { ScreenSettings } from './store.js';

/** Default brightness when neither a per-screen nor a global default is configured. */
export const DEFAULT_BRIGHTNESS = 100;

export interface EffectiveSettings {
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

export interface Capabilities {
  brightness: boolean;
  screenOn: boolean;
  screenOff: boolean;
  status: boolean;
}

export function capabilitiesOf(s: ScreenConfig): Capabilities {
  return {
    brightness: s.brightness !== null,
    screenOn: s.screenOn !== null,
    screenOff: s.screenOff !== null,
    status: s.statusEntity !== null,
  };
}

/** What each setting falls back to when not overridden. */
/** Saved brightness wins (resolved in effectiveSettings); these are the saved-value fallbacks. */
export function defaultsFor(
  d: Pick<DashboardConfig, 'screensaver'> & Partial<Pick<DashboardConfig, 'defaultBrightness'>>,
  screen?: Pick<ScreenConfig, 'defaultBrightness'>,
): EffectiveSettings {
  return {
    brightness: screen?.defaultBrightness ?? d.defaultBrightness ?? DEFAULT_BRIGHTNESS,
    screensaverIntervalSeconds: d.screensaver.intervalSeconds,
    screensaverIdleMinutes: d.screensaver.idleMinutes,
    dimLevel: null,
    dimStart: d.screensaver.quietStart,
    dimEnd: d.screensaver.quietEnd,
    screenOffEnabled: false,
    screenOffTime: '23:00',
    screenOnEnabled: false,
    screenOnTime: '06:30',
  };
}

export function effectiveSettings(s: ScreenSettings, defaults: EffectiveSettings): EffectiveSettings {
  return {
    brightness: s.brightness ?? defaults.brightness,
    screensaverIntervalSeconds: s.screensaverIntervalSeconds ?? defaults.screensaverIntervalSeconds,
    screensaverIdleMinutes: s.screensaverIdleMinutes ?? defaults.screensaverIdleMinutes,
    dimLevel: s.dimLevel ?? defaults.dimLevel,
    dimStart: s.dimStart ?? defaults.dimStart,
    dimEnd: s.dimEnd ?? defaults.dimEnd,
    screenOffEnabled: s.screenOffEnabled,
    screenOffTime: s.screenOffTime,
    screenOnEnabled: s.screenOnEnabled,
    screenOnTime: s.screenOnTime,
  };
}

/* ------------------------------ time helpers ------------------------------ */

/** "HH:MM" → minutes after midnight (null when invalid). */
export function hmToMinutes(v: string | null | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((v ?? '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h <= 23 && min <= 59 ? h * 60 + min : null;
}

/**
 * Is `minute` (after local midnight) inside [start, end)? Windows that cross
 * midnight (22:00-06:00) work; start === end or an invalid time = never.
 */
export function inWindow(minute: number, start: string, end: string): boolean {
  const s = hmToMinutes(start);
  const e = hmToMinutes(end);
  if (s === null || e === null || s === e) return false;
  return s < e ? minute >= s && minute < e : minute >= s || minute < e;
}

export interface LocalMinute {
  /** "YYYY-MM-DD HH:MM" in the time zone: the dedupe key for last-fired markers. */
  key: string;
  /** Minutes after local midnight. */
  minute: number;
}

/** Local wall-clock minute of `date` in `timeZone` (undefined = system zone). */
export function localMinute(date: Date, timeZone?: string): LocalMinute {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
  } catch {
    // Unknown zone name: fall back to the system zone.
    return localMinute(date, undefined);
  }
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  // Some engines print midnight as "24" even with h23.
  const hour = Number(get('hour')) % 24;
  const min = Number(get('minute'));
  const hh = String(hour).padStart(2, '0');
  const mm = String(min).padStart(2, '0');
  return { key: `${get('year')}-${get('month')}-${get('day')} ${hh}:${mm}`, minute: hour * 60 + min };
}

/* ------------------------------ rules ------------------------------ */

export type ScheduledAction = 'screen_off' | 'screen_on' | 'dim' | 'undim';

/**
 * The night-off window [screenOffTime, screenOnTime). The on time closes the
 * window even when the morning screen-on is disabled, so a restart at noon
 * never turns the screen off.
 */
export function inOffWindow(minute: number, eff: EffectiveSettings, caps: Capabilities): boolean {
  return eff.screenOffEnabled && caps.screenOff && inWindow(minute, eff.screenOffTime, eff.screenOnTime);
}

export function inDimWindow(minute: number, eff: EffectiveSettings, caps: Capabilities): boolean {
  return eff.dimLevel !== null && caps.brightness && inWindow(minute, eff.dimStart, eff.dimEnd);
}

/** Brightness for this time: the dim level inside an active dim window, else the effective brightness. */
export function screenOnBrightness(
  minute: number,
  saved: Pick<ScreenSettings, 'brightness'>,
  eff: EffectiveSettings,
  caps: Capabilities,
): number | null {
  if (inDimWindow(minute, eff, caps)) return eff.dimLevel!;
  return saved.brightness ?? eff.brightness;
}

/**
 * Actions due at exactly `minute`.
 *
 * - screen_off at screenOffTime, screen_on at screenOnTime (when enabled and
 *   the service exists). Equal off/on times form no window: neither fires.
 * - dim at dimStart, undim at dimEnd (when a dim level is set and brightness
 *   is configured).
 * - Off wins: while the screen is (or is turning) off, no brightness change
 *   is sent, because setting a brightness can light the screen again. A
 *   screen_on in the same minute as a dim edge already sets the right level
 *   (screenOnBrightness), so the dim edge is dropped too.
 */
export function eventsAt(minute: number, eff: EffectiveSettings, caps: Capabilities): ScheduledAction[] {
  const out: ScheduledAction[] = [];
  const off = hmToMinutes(eff.screenOffTime);
  const on = hmToMinutes(eff.screenOnTime);
  const window = off !== on;
  const offNow = window && eff.screenOffEnabled && caps.screenOff && off === minute;
  const onNow = window && eff.screenOnEnabled && caps.screenOn && on === minute;
  if (offNow) return ['screen_off'];
  if (onNow) out.push('screen_on');
  if (!onNow && eff.dimLevel !== null && caps.brightness && !inOffWindow(minute, eff, caps)) {
    const ds = hmToMinutes(eff.dimStart);
    const de = hmToMinutes(eff.dimEnd);
    if (ds !== de) {
      if (ds === minute) out.push('dim');
      else if (de === minute) out.push('undim');
    }
  }
  return out;
}

export interface ReconcileTarget {
  /** 'off' = ensure off; 'on' = turn the screen on; null = leave the power alone. */
  power: 'off' | 'on' | null;
  /** Brightness to set (null = leave it). Not set when power is 'on' (the sequence sets it). */
  brightness: number | null;
}

/**
 * Startup reconciliation: inside the off window ensure off. Outside it, turn
 * the screen on only when the status entity explicitly reports screen_on
 * false and morning screen-on is enabled. Otherwise leave power alone and
 * set brightness only when the device reading differs from the desired one.
 */
export function reconcileTarget(
  minute: number,
  saved: ScreenSettings,
  eff: EffectiveSettings,
  caps: Capabilities,
  screenOn: boolean | null = null,
  deviceBrightness: number | null = null,
): ReconcileTarget {
  if (inOffWindow(minute, eff, caps)) return { power: 'off', brightness: null };
  if (screenOn === false && eff.screenOnEnabled && caps.screenOn) return { power: 'on', brightness: null };
  // Setting brightness may light a screen that is off.
  if (screenOn === false) return { power: null, brightness: null };
  if (!caps.brightness || deviceBrightness === null) return { power: null, brightness: null };
  const want = screenOnBrightness(minute, saved, eff, caps);
  return { power: null, brightness: want !== null && want !== deviceBrightness ? want : null };
}
