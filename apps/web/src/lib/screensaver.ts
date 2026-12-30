/**
 * Screensaver logic without React or the DOM, so it can be unit-tested.
 * Components: components/Screensaver.tsx (overlay + provider) and
 * views/PhotosView.tsx (Photos tab).
 */
import { localDayKey } from './format';
import type { QuietMode, ScreensaverSettings, WeatherData } from './types';
import { apiUrl } from './url';

export const DEFAULT_SCREENSAVER: ScreensaverSettings = {
  enabled: false,
  idleMinutes: 5,
  intervalSeconds: 15,
  quiet: { start: '22:00', end: '06:00', mode: 'clock' },
};

export type PhotoSize = 'full' | 'thumb' | 'blur';

/** Relative URL of a proxied photo (works under the HA ingress prefix). */
export function photoUrl(id: string, size: PhotoSize = 'full'): string {
  const path = `api/screensaver/photo/${encodeURIComponent(id)}${size === 'full' ? '' : `?size=${size}`}`;
  return apiUrl(path);
}

/* ------------------------------ quiet hours ------------------------------ */

/** "HH:MM" → minutes after midnight, or null. */
export function parseHm(v: string | null | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((v ?? '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h <= 23 && min <= 59 ? h * 60 + min : null;
}

/**
 * Is `now` (local time) inside [start, end)? Windows that wrap midnight
 * (22:00–06:00) work; start === end or an invalid time means "never".
 */
export function isQuietTime(now: Date, start: string, end: string): boolean {
  const s = parseHm(start);
  const e = parseHm(end);
  if (s === null || e === null || s === e) return false;
  const t = now.getHours() * 60 + now.getMinutes();
  return s < e ? t >= s && t < e : t >= s || t < e;
}

/** What the overlay shows. */
export type ScreensaverLook = 'photos' | 'dim-photos' | 'clock' | 'dim-clock';

/**
 * - quiet + mode clock → dimmed clock only (no photos)
 * - quiet + mode dim   → dimmed photos with the clock (clock if there are no photos)
 * - mode off / not quiet → photos, or the clock when there are none
 */
export function screensaverLook(opts: { quiet: boolean; mode: QuietMode; photoCount: number }): ScreensaverLook {
  const quiet = opts.quiet && opts.mode !== 'off';
  if (quiet && opts.mode === 'clock') return 'dim-clock';
  if (opts.photoCount === 0) return quiet ? 'dim-clock' : 'clock';
  return quiet ? 'dim-photos' : 'photos';
}

/* ------------------------------ slideshow order ------------------------------ */

/** Fisher–Yates on a copy. */
export function shuffle<T>(items: readonly T[], rand: () => number = Math.random): T[] {
  const a = items.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = a[i]!;
    a[i] = a[j]!;
    a[j] = t;
  }
  return a;
}

/**
 * Endless shuffled order: every photo once per round, reshuffled each
 * round, never the same photo twice in a row across rounds.
 */
export class ShuffleOrder {
  private queue: string[] = [];
  private last: string | null = null;
  private ids: string[];

  constructor(
    ids: readonly string[],
    private readonly rand: () => number = Math.random,
  ) {
    this.ids = ids.slice();
  }

  /** Replace the photo set (album refresh). Removed ids are dropped from the queue. */
  setIds(ids: readonly string[]): void {
    const keep = new Set(ids);
    this.ids = ids.slice();
    this.queue = this.queue.filter((id) => keep.has(id));
  }

  /** Drop one photo (it failed to load) from the set and the queue. */
  remove(id: string): void {
    this.ids = this.ids.filter((x) => x !== id);
    this.queue = this.queue.filter((x) => x !== id);
  }

  next(): string | null {
    if (this.ids.length === 0) return null;
    if (this.queue.length === 0) {
      this.queue = shuffle(this.ids, this.rand);
      if (this.queue.length > 1 && this.queue[0] === this.last) {
        const t = this.queue[0]!;
        this.queue[0] = this.queue[1]!;
        this.queue[1] = t;
      }
    }
    this.last = this.queue.shift()!;
    return this.last;
  }
}

/* ------------------------------ failed photos ------------------------------ */

/** How long a failed photo stays skipped. The kiosk page runs for days, so a brief outage must not hide photos forever. */
export const BAD_PHOTO_TTL_MS = 30 * 60_000;

/**
 * Photos that failed to load in the slideshow or viewer this session: they
 * are skipped instead of showing a broken image. Marks expire after
 * BAD_PHOTO_TTL_MS (or on reload).
 */
export class BadPhotos {
  private readonly marks = new Map<string, number>();

  constructor(
    private readonly ttlMs = BAD_PHOTO_TTL_MS,
    private readonly now: () => number = () => Date.now(),
  ) {}

  mark(id: string): void {
    this.marks.set(id, this.now() + this.ttlMs);
  }

  has(id: string): boolean {
    const until = this.marks.get(id);
    if (until === undefined) return false;
    if (until > this.now()) return true;
    this.marks.delete(id);
    return false;
  }

  filter(ids: readonly string[]): string[] {
    return ids.filter((id) => !this.has(id));
  }
}

/** Shared by the slideshow and the Photos viewer. */
export const badPhotos = new BadPhotos();

/* ------------------------------ show / hide state ------------------------------ */

export type ShowReason = 'idle' | 'helper' | 'manual';

/**
 * When the screensaver is up.
 *
 * - The kiosk_screensaver helper turning on shows it (also when it is
 *   already on at page load). A tap hides it locally; it comes back the
 *   next time the helper turns on (same as the old clock screensaver).
 * - The helper turning off hides it, whatever started it, and asks the
 *   caller to restart the idle countdown (`rearmIdle`), so an untouched
 *   kiosk drifts back into the screensaver N minutes later instead of
 *   instantly.
 * - Idle (N minutes without input) shows it when idle start is allowed.
 * - "Play slideshow" shows it right away.
 */
export class ScreensaverController {
  private reason: ShowReason | null = null;
  private helperOn = false;

  get visible(): boolean {
    return this.reason !== null;
  }
  get showReason(): ShowReason | null {
    return this.reason;
  }

  /** Feed the helper value; returns `rearmIdle` when the idle countdown should restart. */
  helper(value: boolean | null | undefined): { changed: boolean; rearmIdle: boolean } {
    const on = value === true;
    if (on === this.helperOn) return { changed: false, rearmIdle: false };
    this.helperOn = on;
    if (on) {
      this.reason = 'helper';
      return { changed: true, rearmIdle: false };
    }
    const was = this.reason !== null;
    this.reason = null;
    return { changed: was, rearmIdle: true };
  }

  idle(allowed: boolean): boolean {
    if (!allowed || this.reason !== null) return false;
    this.reason = 'idle';
    return true;
  }

  play(): boolean {
    const changed = this.reason !== 'manual';
    this.reason = 'manual';
    return changed;
  }

  dismiss(): boolean {
    if (this.reason === null) return false;
    this.reason = null;
    return true;
  }
}

/** Idle start needs a minutes value > 0 and a photo source (album or demo). */
export function idleStartMs(s: ScreensaverSettings | undefined): number {
  if (!s || !s.enabled) return 0;
  const m = s.idleMinutes;
  return typeof m === 'number' && Number.isFinite(m) && m > 0 ? Math.round(m * 60_000) : 0;
}

/* ------------------------------ tap swallowing ------------------------------ */

type Listenable = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;

const DOWN_EVENTS = ['pointerdown', 'touchstart', 'mousedown', 'keydown'] as const;
const FOLLOW_EVENTS = ['pointerup', 'touchend', 'mouseup', 'click', 'contextmenu', 'keyup'] as const;

/** Longest press we still treat as the dismissing gesture. */
export const SWALLOW_GESTURE_MS = 2_500;
/** After the finger lifts, the browser's click can trail by a few hundred ms. */
export const SWALLOW_TAIL_MS = 450;

/**
 * Dismiss the screensaver on the first press and make sure that press (and
 * the click, touchend, mouseup… it produces) never reaches the dashboard
 * underneath: listeners run on `win` in the capture phase, before React and
 * before the popover helpers in dismiss.ts (which listen on `document`), and
 * call preventDefault + stopPropagation. The overlay unmounts right away, so
 * the trailing click would otherwise land on whatever control is below.
 *
 * Other capture listeners on `win` itself (the idle timers) still see the
 * press, so it counts as activity. Returns a dispose function.
 */
export function attachTapSwallow({
  win = window,
  isActive,
  onDismiss,
  now = () => Date.now(),
}: {
  win?: Listenable;
  /** True while the screensaver is showing. */
  isActive: () => boolean;
  onDismiss: () => void;
  now?: () => number;
}): () => void {
  let until = 0;
  const swallow = (e: Event) => {
    if (e.cancelable) e.preventDefault();
    e.stopPropagation();
  };
  const onDown = (e: Event) => {
    if (isActive()) {
      swallow(e);
      until = now() + SWALLOW_GESTURE_MS;
      onDismiss();
      return;
    }
    // A second finger / the compat mousedown of the same gesture.
    if (now() < until) swallow(e);
  };
  const onFollow = (e: Event) => {
    if (now() >= until) return;
    swallow(e);
    if (e.type === 'click') until = 0;
    else if (e.type !== 'keyup') until = Math.min(until, now() + SWALLOW_TAIL_MS);
  };
  // passive: false, or Chrome ignores preventDefault on window touch listeners.
  const opts: AddEventListenerOptions = { capture: true, passive: false };
  for (const t of DOWN_EVENTS) win.addEventListener(t, onDown, opts);
  for (const t of FOLLOW_EVENTS) win.addEventListener(t, onFollow, opts);
  return () => {
    for (const t of DOWN_EVENTS) win.removeEventListener(t, onDown, opts);
    for (const t of FOLLOW_EVENTS) win.removeEventListener(t, onFollow, opts);
  };
}

/** Clock drift against burn-in: a different offset every minute, within ±range. */
export function driftOffset(minute: number, range = 40): { x: number; y: number } {
  const span = range * 2 + 1;
  return { x: ((minute * 37) % span) - range, y: ((minute * 23) % span) - range };
}

/* ------------------------------ overlay helpers ------------------------------ */

/** "2:43 PM": 12-hour clock with AM/PM, whatever the device locale prefers. */
export function formatClock12(d: Date): string {
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
}

/** "Tuesday, December 29". */
export function formatFullDate(d: Date): string {
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
}

/**
 * Today's high/low for the overlay: the `daily` entry for today's local date,
 * else a daily-style `forecast` entry dated today. Nulls when unknown.
 */
export function todayHighLow(
  w: Pick<WeatherData, 'daily' | 'forecast' | 'forecastType'>,
  now: Date,
): { high: number | null; low: number | null } {
  const today = localDayKey(now);
  const d = w.daily?.find((x) => x.date === today);
  if (d) return { high: d.high, low: d.low };
  if (w.forecastType !== 'hourly') {
    const f = w.forecast.find((x) => {
      const t = new Date(x.datetime);
      return !Number.isNaN(t.getTime()) && localDayKey(t) === today;
    });
    if (f) return { high: f.temperature, low: f.templow };
  }
  return { high: null, low: null };
}

/**
 * How a slideshow photo fills the 16:9 screen. Landscape photos close to the
 * screen shape are cropped to cover it edge to edge; portrait or odd-ratio
 * photos are shown whole over the blurred fill (which covers the rest).
 */
export function photoFit(
  photo: { w: number; h: number },
  screen: { w: number; h: number } = { w: 1280, h: 720 },
): 'cover' | 'contain' {
  if (!(photo.w > 0 && photo.h > 0 && screen.w > 0 && screen.h > 0)) return 'contain';
  const rel = photo.w / photo.h / (screen.w / screen.h);
  return rel >= 0.72 && rel <= 1.4 ? 'cover' : 'contain';
}
