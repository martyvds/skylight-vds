import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { startIdleTimer, type IdleTimerHandle } from '../lib/calendarPrefs';
import { demoScreensaver } from '../lib/demo';
import { conditionLabel, round } from '../lib/format';
import { useHelpers } from '../lib/helpers';
import {
  attachTapSwallow,
  badPhotos,
  DEFAULT_SCREENSAVER,
  driftOffset,
  formatClock12,
  formatFullDate,
  idleStartMs,
  isQuietTime,
  photoFit,
  photoUrl,
  ScreensaverController,
  screensaverLook,
  ShuffleOrder,
  todayHighLow,
} from '../lib/screensaver';
import type { ScreensaverData, ScreensaverPhoto, ScreensaverSettings, UiConfig, WeatherData } from '../lib/types';
import { usePackage } from '../lib/package';
import { useScreenSettings } from '../lib/screenSettings';
import { useResource } from '../lib/useResource';
import { useNow } from './Header';
import { PackageIcon, WeatherIcon } from './Icons';

interface ScreensaverContextValue {
  /** GET /api/screensaver (null while loading). Shared with the Photos tab. */
  data: ScreensaverData | null;
  settings: ScreensaverSettings;
  visible: boolean;
  /** Same as `visible` (the overlay is showing). */
  active: boolean;
  /** Start the screensaver now ("Play slideshow"). */
  play: () => void;
  /**
   * Count as user input: restarts the idle countdown. For input the window
   * listeners can't see (the 3D tab's iframe forwards it via postMessage).
   */
  noteActivity: () => void;
}

const Ctx = createContext<ScreensaverContextValue>({
  data: null,
  settings: DEFAULT_SCREENSAVER,
  visible: false,
  active: false,
  play: () => undefined,
  noteActivity: () => undefined,
});

export function useScreensaver(): ScreensaverContextValue {
  return useContext(Ctx);
}

/**
 * Owns the screensaver: shows it after `screensaver_idle_minutes` without
 * input (when a photo source exists), when the kiosk_screensaver helper
 * turns on, or on "Play slideshow". Rules in lib/screensaver.ts
 * (ScreensaverController). Replaces the old helper-only clock overlay.
 */
export function ScreensaverProvider({ config, children }: { config: UiConfig; children: ReactNode }) {
  const r = useResource<ScreensaverData>('api/screensaver', { intervalMs: 10 * 60_000, fallback: demoScreensaver });
  const data = r.data;
  const base: ScreensaverSettings = data ?? config.screensaver ?? DEFAULT_SCREENSAVER;
  // This screen's Settings-tab overrides (live over /ws) win over the add-on options.
  const { timing } = useScreenSettings();
  const settings = useMemo<ScreensaverSettings>(
    () =>
      timing
        ? {
            enabled: base.enabled,
            quiet: base.quiet,
            idleMinutes: timing.idleMinutes,
            intervalSeconds: timing.intervalSeconds,
          }
        : base,
    [base, timing],
  );
  const { values } = useHelpers();

  const ctrl = useRef<ScreensaverController | null>(null);
  if (ctrl.current === null) ctrl.current = new ScreensaverController();
  const c = ctrl.current;
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const visibleRef = useRef(false);
  visibleRef.current = c.visible;
  const [idleEpoch, setIdleEpoch] = useState(0);

  // HA helper: on → show; off → hide and restart the idle countdown.
  const helperValue = values.kiosk_screensaver;
  useEffect(() => {
    const res = c.helper(helperValue);
    if (res.changed) {
      visibleRef.current = c.visible;
      bump();
    }
    if (res.rearmIdle) setIdleEpoch((e) => e + 1);
  }, [helperValue, c]);

  // Idle start. Any touch/pointer/key input (anywhere, incl. the Photos tab
  // and its viewer) restarts the countdown; see startIdleTimer.
  const idleMs = idleStartMs(settings);
  const idleTimer = useRef<IdleTimerHandle | null>(null);
  useEffect(() => {
    const t = startIdleTimer({
      timeoutMs: idleMs,
      onIdle: () => {
        if (c.idle(true)) {
          visibleRef.current = true;
          bump();
        }
      },
    });
    idleTimer.current = t;
    return () => {
      if (idleTimer.current === t) idleTimer.current = null;
      t();
    };
  }, [idleMs, idleEpoch, c]);
  const noteActivity = useCallback(() => idleTimer.current?.poke(), []);

  // The dismissing tap must not reach the control underneath.
  useEffect(
    () =>
      attachTapSwallow({
        isActive: () => visibleRef.current,
        onDismiss: () => {
          if (c.dismiss()) {
            visibleRef.current = false;
            bump();
          }
        },
      }),
    [c],
  );

  const play = useCallback(() => {
    if (c.play()) {
      visibleRef.current = true;
      bump();
    }
  }, [c]);

  const visible = c.visible;
  const value = useMemo(
    () => ({ data, settings, visible, active: visible, play, noteActivity }),
    [data, settings, visible, play, noteActivity],
  );
  return (
    <Ctx.Provider value={value}>
      {children}
      {visible && <ScreensaverOverlay config={config} settings={settings} photos={data?.photos ?? []} />}
    </Ctx.Provider>
  );
}

function ScreensaverOverlay({
  config,
  settings,
  photos,
}: {
  config: UiConfig;
  settings: ScreensaverSettings;
  photos: ScreensaverPhoto[];
}) {
  const now = useNow(15_000);
  const quiet = isQuietTime(now, settings.quiet.start, settings.quiet.end);
  const look = screensaverLook({ quiet, mode: settings.quiet.mode, photoCount: photos.length });
  return (
    <div
      className="fixed inset-0 z-50 cursor-default overflow-hidden bg-black"
      role="dialog"
      aria-label="Screensaver. Tap anywhere to dismiss."
    >
      {look === 'photos' || look === 'dim-photos' ? (
        <>
          <Slideshow photos={photos} intervalMs={Math.max(5, settings.intervalSeconds) * 1000} />
          {look === 'dim-photos' && <div className="pointer-events-none absolute inset-0 bg-black/60" />}
          <ClockOverlay config={config} now={now} opacity={look === 'dim-photos' ? 0.6 : 1} />
        </>
      ) : (
        <ClockOverlay config={config} now={now} opacity={look === 'dim-clock' ? 0.4 : 0.7} />
      )}
      <ScreensaverPackageBadge />
    </div>
  );
}

/** Not interactive (taps dismiss the screensaver); dismiss from the header pill. */
function ScreensaverPackageBadge() {
  const { active } = usePackage();
  if (!active) return null;
  return (
    <div className="pkg-pill pointer-events-none absolute right-8 top-8 flex h-[44px] items-center gap-2 rounded-full px-4 text-[16px] font-semibold text-white">
      <PackageIcon size={20} />
      Package detected
    </div>
  );
}

/* ------------------------------ slideshow ------------------------------ */

interface SlideState {
  /** Up to two slides: the outgoing one (fading out) and the current one. */
  slides: Array<{ id: string; key: number; shown: boolean }>;
}

/**
 * Shuffled crossfade. Only the upcoming photo is preloaded (one Image
 * object); the outgoing slide unmounts once its fade ends, which drops its
 * <img> elements so WebView 95 can release the decoded bitmaps. A photo
 * that fails to preload or display is marked bad (lib/screensaver.ts
 * BadPhotos) and skipped; a broken image is never left on screen.
 */
function Slideshow({ photos, intervalMs }: { photos: ScreensaverPhoto[]; intervalMs: number }) {
  const [badEpoch, setBadEpoch] = useState(0);
  // badEpoch: re-filter after a failure.
  const ids = useMemo(() => badPhotos.filter(photos.map((p) => p.id)), [photos, badEpoch]);
  const byId = useMemo(() => new Map(photos.map((p) => [p.id, p])), [photos]);
  const order = useRef<ShuffleOrder | null>(null);
  if (order.current === null) order.current = new ShuffleOrder(ids);
  const [state, setState] = useState<SlideState>(() => {
    const first = order.current!.next();
    return { slides: first ? [{ id: first, key: 0, shown: true }] : [] };
  });
  const stateRef = useRef(state);
  stateRef.current = state;
  const seq = useRef(1);

  useEffect(() => {
    order.current!.setIds(ids);
  }, [ids]);

  const markBad = useCallback((id: string) => {
    badPhotos.mark(id);
    order.current!.remove(id);
    setBadEpoch((e) => e + 1);
  }, []);

  // The shown photo failed: replace it right away (no fade) with the next good one.
  const onSlideError = useCallback(
    (id: string) => {
      markBad(id);
      const slides = stateRef.current.slides;
      const current = slides.length ? slides[slides.length - 1]! : null;
      if (!current || current.id !== id) {
        setState((s) => ({ slides: s.slides.filter((x) => x.id !== id) }));
        return;
      }
      const next = order.current!.next();
      const key = seq.current++;
      setState({ slides: next ? [{ id: next, key, shown: true }] : [] });
    },
    [markBad],
  );

  const currentId = state.slides.length ? state.slides[state.slides.length - 1]!.id : null;

  // Slideshow emptied by failures but photos became available again (album refresh).
  useEffect(() => {
    if (currentId || ids.length === 0) return;
    const next = order.current!.next();
    if (next) setState({ slides: [{ id: next, key: seq.current++, shown: true }] });
  }, [currentId, ids]);

  useEffect(() => {
    if (!currentId || ids.length < 2) return;
    let cancelled = false;
    let loaded = false;
    let due = false;
    let nextId: string | null = null;
    const pre = new Image();
    const advance = () => {
      if (cancelled || !nextId) return;
      const key = seq.current++;
      const id = nextId;
      setState((s) => ({
        slides: [...s.slides.slice(-1), { id, key, shown: false }],
      }));
    };
    // Bounded: each failure removes a photo from the order.
    let tries = ids.length;
    const preload = () => {
      nextId = order.current!.next();
      if (!nextId || nextId === currentId || tries-- <= 0) {
        nextId = null;
        return;
      }
      pre.onload = () => {
        loaded = true;
        if (due) advance();
      };
      pre.onerror = () => {
        if (cancelled || !nextId) return;
        badPhotos.mark(nextId);
        order.current!.remove(nextId);
        preload();
      };
      pre.decoding = 'async';
      pre.src = photoUrl(nextId);
    };
    preload();
    const t = window.setTimeout(() => {
      due = true;
      if (loaded) advance();
    }, intervalMs);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
      pre.onload = pre.onerror = null;
    };
  }, [currentId, ids, intervalMs]);

  // Fade the new slide in (next frame), then drop the old one.
  const newest = state.slides.length ? state.slides[state.slides.length - 1]! : null;
  const newestKey = newest ? newest.key : null;
  useEffect(() => {
    if (newestKey === null) return;
    const raf = window.requestAnimationFrame(() =>
      window.requestAnimationFrame(() =>
        setState((s) => ({ slides: s.slides.map((x) => ({ ...x, shown: x.key === newestKey })) })),
      ),
    );
    const t = window.setTimeout(() => setState((s) => ({ slides: s.slides.filter((x) => x.key === newestKey) })), 1600);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(t);
    };
  }, [newestKey]);

  return (
    <>
      {state.slides.map((s) => {
        const p = byId.get(s.id);
        return (
          <div key={s.key} className="ss-fade absolute inset-0" style={{ opacity: s.shown ? 1 : 0 }}>
            <LetterboxedPhoto
              id={s.id}
              fit={p ? photoFit(p, screenSize()) : 'contain'}
              onError={() => onSlideError(s.id)}
            />
          </div>
        );
      })}
    </>
  );
}

function screenSize(): { w: number; h: number } {
  return { w: window.innerWidth || 1280, h: window.innerHeight || 720 };
}

/**
 * The photo over a blurred, scaled copy of itself. `contain` shows it whole
 * (portrait / odd ratios; the blur covers the rest of the screen); `cover`
 * fills edge to edge (screensaver, near-16:9 landscape photos).
 */
export function LetterboxedPhoto({
  id,
  label,
  fit = 'contain',
  onError,
}: {
  id: string;
  label?: string;
  fit?: 'cover' | 'contain';
  /** The main image failed (the caller moves on); the blur fill just hides itself. */
  onError?: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const [blurFailed, setBlurFailed] = useState(false);
  return (
    <div className="absolute inset-0 overflow-hidden bg-black">
      {!blurFailed && (
        <img
          src={photoUrl(id, 'blur')}
          alt=""
          aria-hidden="true"
          className="ss-fill"
          draggable={false}
          onError={() => setBlurFailed(true)}
        />
      )}
      <div className="absolute inset-0 bg-black/35" />
      {!failed && (
        <img
          src={photoUrl(id)}
          alt={label ?? ''}
          className={`absolute inset-0 h-full w-full ${fit === 'cover' ? 'object-cover' : 'object-contain'}`}
          decoding="async"
          draggable={false}
          onError={() => {
            setFailed(true);
            onError?.();
          }}
        />
      )}
    </div>
  );
}

/* ------------------------------ clock overlay ------------------------------ */

function useScreensaverWeather(config: UiConfig): WeatherData | null {
  const entity = config.weather?.entity_id;
  const r = useResource<WeatherData>('api/weather', {
    intervalMs: 15 * 60_000,
    entities: entity ? [entity] : [],
    enabled: !!config.weather,
  });
  return config.weather && r.data?.available ? r.data : null;
}

const deg = (n: number | null) => (n === null ? '–' : `${round(n)}°`);

/**
 * Bottom-left three-line overlay (weather · time · date) in the rounded
 * serif, white with a soft shadow and no panel. Used over the photos and for
 * the clock-only screensaver (dimmed). Drifts a few px each minute against
 * burn-in.
 */
function ClockOverlay({ config, now, opacity }: { config: UiConfig; now: Date; opacity: number }) {
  const w = useScreensaverWeather(config);
  const d = driftOffset(now.getMinutes(), 6);
  const hl = w ? todayHighLow(w, now) : null;
  return (
    <div
      className="ss-type pointer-events-none absolute bottom-11 left-11"
      style={{ transform: `translate(${d.x}px, ${d.y}px)`, opacity }}
    >
      {w && (
        <div
          className="flex items-center gap-2 text-[20px] leading-none"
          aria-label={`${conditionLabel(w.condition)}, ${deg(w.temperature)}${
            hl && (hl.high !== null || hl.low !== null) ? `, high ${deg(hl.high)}, low ${deg(hl.low)}` : ''
          }`}
        >
          <WeatherIcon condition={w.condition} size={26} />
          <span className="font-medium tabular-nums">{deg(w.temperature)}</span>
          {hl && (hl.high !== null || hl.low !== null) && (
            <span className="ml-1 text-[16px] tabular-nums text-white/90">
              H: {deg(hl.high)}&nbsp;&nbsp;L: {deg(hl.low)}
            </span>
          )}
        </div>
      )}
      <div className="mt-2 text-[68px] font-normal leading-[1.05] tracking-tight tabular-nums">
        {formatClock12(now)}
      </div>
      <div className="mt-1 text-[28px] leading-tight">{formatFullDate(now)}</div>
    </div>
  );
}
