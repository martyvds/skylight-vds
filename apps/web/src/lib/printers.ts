/**
 * Print Farm helpers (pure). State names follow the ha-bambulab integration's
 * print status sensor: failed, finish, idle, init, offline, pause, prepare,
 * running, slicing (+ HA's unknown / unavailable).
 */
import { formatTime, localDayKey, weekdayShort } from './format';

export type PrinterStateKey = 'offline' | 'error' | 'preparing' | 'printing' | 'paused' | 'finished' | 'idle';
export type PrinterTone = 'muted' | 'rose' | 'sky' | 'accent' | 'amber' | 'emerald';

export interface PrinterState {
  key: PrinterStateKey;
  label: string;
  tone: PrinterTone;
}

const S = (key: PrinterStateKey, label: string, tone: PrinterTone): PrinterState => ({ key, label, tone });
const OFFLINE = S('offline', 'Offline', 'muted');
const ERROR = S('error', 'Error', 'rose');

const STATUS_MAP: Record<string, PrinterState> = {
  init: S('preparing', 'Preparing', 'sky'),
  prepare: S('preparing', 'Preparing', 'sky'),
  slicing: S('preparing', 'Preparing', 'sky'),
  running: S('printing', 'Printing', 'accent'),
  printing: S('printing', 'Printing', 'accent'),
  pause: S('paused', 'Paused', 'amber'),
  paused: S('paused', 'Paused', 'amber'),
  finish: S('finished', 'Finished', 'emerald'),
  finished: S('finished', 'Finished', 'emerald'),
  failed: ERROR,
  error: ERROR,
  idle: S('idle', 'Idle', 'muted'),
};

/**
 * Chip state of one printer. `online: 'off'` wins (Offline), then
 * `error: 'on'` (Error), then the status sensor; anything unknown or
 * missing counts as Offline.
 */
export function normalizePrinterState(input: {
  status?: string | null;
  online?: string | null;
  error?: string | null;
}): PrinterState {
  if (input.online === 'off') return { ...OFFLINE };
  if (input.error === 'on') return { ...ERROR };
  const key = (input.status ?? '').trim().toLowerCase();
  const hit = Object.prototype.hasOwnProperty.call(STATUS_MAP, key) ? STATUS_MAP[key]! : OFFLINE;
  return { ...hit };
}

/** A progress bar / time left only make sense while a job is on the printer. */
export function printerIsActive(key: PrinterStateKey): boolean {
  return key === 'printing' || key === 'preparing' || key === 'paused' || key === 'error';
}

/** Progress sensor → 0..100 (rounded), or null when missing / not a number. */
export function parseProgress(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const v = raw.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(v)) return null;
  return Math.max(0, Math.min(100, Math.round(Number(v))));
}

export interface RemainingTime {
  /** Whole minutes left (>= 1). */
  minutes: number;
  /** "42m left", "1h 23m left", "2h left". */
  left: string;
  /** Local finish time, e.g. "6:23 PM" (weekday prefixed when not today, e.g. "Tue 6:23 PM"). */
  eta: string;
}

const NUMERIC_RE = /^-?\d+(?:\.\d+)?$/;

/** "42m" / "1h 23m" / "2h". */
export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/**
 * Remaining-time sensor → "1h 23m left" + local ETA. Accepts minutes
 * ("83", ha-bambulab) or a parseable timestamp (end time). Returns null for
 * empty, unknown / unavailable, unparseable or <= 0 values (ha-bambulab
 * reports 0 while idle: never show "0m left").
 */
export function formatRemainingTime(raw: string | number | null | undefined, nowMs: number = Date.now()): RemainingTime | null {
  if (raw === null || raw === undefined) return null;
  const v = String(raw).trim();
  if (v === '' || v === 'unknown' || v === 'unavailable') return null;
  let minutes: number;
  if (NUMERIC_RE.test(v)) {
    minutes = Math.round(Number(v));
  } else {
    // Bare dates / words are not end times; require a date and a time.
    if (!/\d{4}-\d{2}-\d{2}[T ]\d{1,2}:\d{2}/.test(v)) return null;
    const end = Date.parse(v);
    if (!Number.isFinite(end)) return null;
    minutes = Math.round((end - nowMs) / 60_000);
  }
  if (!Number.isFinite(minutes) || minutes <= 0) return null;
  const etaDate = new Date(nowMs + minutes * 60_000);
  const sameDay = localDayKey(etaDate) === localDayKey(new Date(nowMs));
  const time = formatTime(etaDate);
  return {
    minutes,
    left: `${formatDuration(minutes)} left`,
    eta: sameDay ? time : `${weekdayShort(etaDate)} ${time}`,
  };
}

/** Job name for display: blank / unknown / unavailable → null. */
export function printerTask(raw: string | null | undefined): string | null {
  const v = (raw ?? '').trim();
  if (v === '' || v === 'unknown' || v === 'unavailable') return null;
  return v;
}
