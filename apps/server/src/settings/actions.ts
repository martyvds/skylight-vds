import type { ScreenConfig } from '../config.js';
import type { HaClient } from '../ha/types.js';
import { brightnessCall, triggerCall, type ServiceCall } from './services.js';

export const SCREEN_CYCLE_OFF_MS = 10_000;

export interface ScreenActionsOptions {
  ha: Pick<HaClient, 'callService'>;
  /** Demo mode: log simulated actions, never call HA. */
  demo: boolean;
  log?: (msg: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Hardware actions for one screen. Only the services configured for that
 * screen are ever called; logs carry the screen id and action, never the
 * service data.
 */
export class ScreenActions {
  private readonly ha: Pick<HaClient, 'callService'>;
  private readonly demo: boolean;
  private readonly log: (msg: string) => void;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(opts: ScreenActionsOptions) {
    this.ha = opts.ha;
    this.demo = opts.demo;
    this.log = opts.log ?? ((m) => console.log(m));
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private async call(screen: ScreenConfig, action: string, c: ServiceCall): Promise<void> {
    if (this.demo) {
      this.log(`[screens] (demo) ${screen.id}: ${action} (simulated, HA not called)`);
      return;
    }
    this.log(`[screens] ${screen.id}: ${action}`);
    await this.ha.callService(c.domain, c.service, c.data);
  }

  /** Set the brightness (0-100). Disables the device's auto-brightness; that is expected. */
  async setBrightness(screen: ScreenConfig, pct: number): Promise<boolean> {
    if (!screen.brightness) return false;
    const c = brightnessCall(screen.brightness, pct, screen.brightnessKey, screen.brightnessMax);
    await this.call(screen, `brightness ${Math.round(pct)}%`, c);
    return true;
  }

  async screenOff(screen: ScreenConfig): Promise<boolean> {
    if (!screen.screenOff) return false;
    await this.call(screen, 'screen off', triggerCall(screen.screenOff));
    return true;
  }

  /**
   * Screen-on: screen_on_service, then the brightness when one is given (a
   * saved brightness or the dim level). `null` leaves the brightness to the
   * device (its own / auto brightness), so a screen-on never forces 100%.
   */
  async screenOn(screen: ScreenConfig, brightness: number | null): Promise<boolean> {
    if (!screen.screenOn) return false;
    await this.call(screen, 'screen on', triggerCall(screen.screenOn));
    if (screen.brightness && brightness !== null) await this.setBrightness(screen, brightness);
    return true;
  }

  /** Test: off, wait 10 s, then the screen-on sequence (brightness null = leave it). */
  async screenCycle(screen: ScreenConfig, brightness: number | null, offMs = SCREEN_CYCLE_OFF_MS): Promise<void> {
    await this.screenOff(screen);
    await this.sleep(offMs);
    await this.screenOn(screen, brightness);
  }
}
