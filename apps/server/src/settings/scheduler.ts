import type { DashboardConfig, ScreenConfig } from '../config.js';
import type { HaClient, HaState } from '../ha/types.js';
import { statusBrightnessPct, statusFlag } from './deviceStatus.js';
import type { ScreenActions } from './actions.js';
import {
  capabilitiesOf,
  defaultsFor,
  effectiveSettings,
  eventsAt,
  localMinute,
  reconcileTarget,
  screenOnBrightness,
  type ScheduledAction,
} from './schedule.js';
import type { SettingsStore } from './store.js';

/** Ticks a few times a minute; last-fired markers make each minute fire once. */
export const TICK_MS = 20_000;
const TZ_TTL_MS = 60 * 60_000;

export interface SchedulerOptions {
  dashboard: Pick<DashboardConfig, 'screens' | 'screensaver'>;
  store: SettingsStore;
  actions: ScreenActions;
  ha: Pick<HaClient, 'getCoreConfig'> & Partial<Pick<HaClient, 'getState'>>;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  log?: (msg: string) => void;
}

/**
 * Server-side screen schedule: works with no browser open. Per screen, at
 * the local minute (HA time zone): night screen-off, morning screen-on,
 * dim start / end. Fired minutes are persisted, so a restart within the same
 * minute does not fire again.
 */
export class Scheduler {
  private readonly o: SchedulerOptions;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;
  private timer: NodeJS.Timeout | null = null;
  private tz: { value: string | undefined; at: number } | null = null;
  private running: Promise<void> = Promise.resolve();

  constructor(opts: SchedulerOptions) {
    this.o = opts;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((m) => console.log(m));
  }

  /** HA time_zone, else TZ, else the system zone. Cached for an hour. */
  async timeZone(): Promise<string | undefined> {
    if (this.tz && this.now() - this.tz.at < TZ_TTL_MS) return this.tz.value;
    let value: string | undefined;
    try {
      value = (await this.o.ha.getCoreConfig()).time_zone || undefined;
    } catch {
      value = this.tz?.value;
    }
    const env = this.o.env ?? process.env;
    if (!value && env.TZ) value = env.TZ;
    if (value && !validZone(value)) value = undefined;
    this.tz = { value, at: this.now() };
    return value;
  }

  start(): void {
    if (this.timer) return;
    this.running = this.timeZone()
      .then((tz) => this.log(`[scheduler] started (tz=${tz ?? 'system'}, screens=${this.screens().length})`))
      .then(() => this.reconcile())
      .catch((e) => this.log(`[scheduler] reconcile failed: ${(e as Error).message}`));
    this.timer = setInterval(() => {
      this.running = this.running.then(async () => void (await this.tick())).catch((e) => this.log(`[scheduler] tick failed: ${(e as Error).message}`));
    }, TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private screens(): ScreenConfig[] {
    return this.o.dashboard.screens.filter((s) => s.brightness || s.screenOn || s.screenOff);
  }

  private effective(screen: ScreenConfig) {
    const saved = this.o.store.get(screen.id);
    return { saved, eff: effectiveSettings(saved, defaultsFor(this.o.dashboard, screen)), caps: capabilitiesOf(screen) };
  }

  /** Run the actions due at the current minute (once per minute per screen and action). */
  async tick(): Promise<ScheduledAction[]> {
    const lm = localMinute(new Date(this.now()), await this.timeZone());
    const fired: ScheduledAction[] = [];
    for (const screen of this.screens()) {
      const { eff, caps } = this.effective(screen);
      for (const action of eventsAt(lm.minute, eff, caps)) {
        const key = `${screen.id}:${action}`;
        if (this.o.store.lastFiredFor(key) === lm.key) continue;
        this.o.store.markFired(key, lm.key);
        fired.push(action);
        try {
          await this.run(screen, action, lm.minute);
        } catch (err) {
          this.log(`[scheduler] ${screen.id}: ${action} failed: ${(err as Error).message}`);
        }
      }
    }
    return fired;
  }

  private async readStatus(screen: ScreenConfig): Promise<HaState | null> {
    if (!screen.statusEntity || !this.o.ha.getState) return null;
    try {
      return await this.o.ha.getState(screen.statusEntity);
    } catch {
      return null;
    }
  }

  private async run(screen: ScreenConfig, action: ScheduledAction, minute: number): Promise<void> {
    const { saved, eff, caps } = this.effective(screen);
    const a = this.o.actions;
    if (action === 'screen_off') await a.screenOff(screen);
    else if (action === 'screen_on') await a.screenOn(screen, screenOnBrightness(minute, saved, eff, caps));
    else if (action === 'dim') {
      if (eff.dimLevel !== null) await a.setBrightness(screen, eff.dimLevel);
    } else await a.setBrightness(screen, saved.brightness ?? eff.brightness);
  }

  /** Startup: bring each screen to the state the schedule implies right now. */
  async reconcile(): Promise<void> {
    const lm = localMinute(new Date(this.now()), await this.timeZone());
    for (const screen of this.screens()) {
      const { saved, eff, caps } = this.effective(screen);
      const st = await this.readStatus(screen);
      const on = statusFlag(st, 'screen_on');
      const reading = screen.statusEntity ? statusBrightnessPct(screen.statusEntity, st, screen.brightnessMax) : null;
      const t = reconcileTarget(lm.minute, saved, eff, caps, on, reading);
      // Reconciling covers this minute's events: don't fire them again on the first tick.
      for (const action of eventsAt(lm.minute, eff, caps)) this.o.store.markFired(screen.id + ':' + action, lm.key);
      const onBrightness = screenOnBrightness(lm.minute, saved, eff, caps);
      const device = on === null ? 'unknown' : on ? 'on' : 'off';
      const decision =
        t.power === 'off'
          ? 'screen off (inside the off window)'
          : t.power === 'on'
            ? 'screen on, brightness ' + onBrightness + '%'
            : t.brightness !== null
              ? 'power unchanged, brightness ' + t.brightness + '%'
              : 'no action';
      this.log('[scheduler] ' + screen.id + ': reconcile (screen_on=' + device + ', brightness=' + (reading ?? 'unknown') + '): ' + decision);
      try {
        if (t.power === 'off') await this.o.actions.screenOff(screen);
        else if (t.power === 'on') await this.o.actions.screenOn(screen, onBrightness);
        else if (t.brightness !== null) await this.o.actions.setBrightness(screen, t.brightness);
      } catch (err) {
        this.log('[scheduler] ' + screen.id + ': reconcile failed: ' + (err as Error).message);
      }
    }
  }
}

function validZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
