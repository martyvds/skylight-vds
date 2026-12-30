import type { PackageConfig } from './config.js';
import type { HaClient, HaState } from './ha/types.js';
import type { PackageMarkers, SettingsStore } from './settings/store.js';

/**
 * "Package detected" pill.
 *
 * - input_boolean.* / switch.*: HA owns the state. Active while "on"; a tap
 *   calls <domain>.turn_off and the pill hides once the state is "off".
 * - binary_sensor.*: active while "on"; a tap dismisses locally until the
 *   state changes again.
 * - event.* (secondary mode): the state is the ISO timestamp of the last detection (it never
 *   clears by itself), attribute event_type. Active when the timestamp is
 *   valid, newer than the dismissed / expired markers, within
 *   package_alert_hours of now, and (when package_event_types is set) the
 *   event_type is listed.
 * - unknown / unavailable / invalid: inactive.
 */

export interface PackageStatus {
  configured: boolean;
  active: boolean;
  /** ISO time of the detection the pill is about (null when inactive). */
  detectedAt: string | null;
  eventType: string | null;
}

export interface PackageEval {
  active: boolean;
  /** Detection timestamp (ms) of the current state, or null. */
  detectedAt: number | null;
  /** A valid detection that is now older than the alert window (persist it as expired). */
  expired: boolean;
  eventType: string | null;
}

const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

export class PackageDismissError extends Error {
  constructor() {
    super('Could not clear the package alert in Home Assistant');
  }
}

/** Pure: evaluate a package entity state against the persisted markers. */
export function evaluatePackage(
  state: Pick<HaState, 'entity_id' | 'state' | 'attributes' | 'last_changed'> | null,
  cfg: Pick<PackageConfig, 'alertHours' | 'eventTypes'>,
  markers: Pick<PackageMarkers, 'dismissedAt' | 'expiredAt'>,
  now: number,
): PackageEval {
  const none: PackageEval = { active: false, detectedAt: null, expired: false, eventType: null };
  if (!state) return none;
  const domain = state.entity_id.split('.')[0];
  const value = String(state.state ?? '').trim();
  if (value === '' || value === 'unknown' || value === 'unavailable') return none;
  const dismissed = ms(markers.dismissedAt);

  if (domain === 'input_boolean' || domain === 'switch') {
    if (value !== 'on') return none;
    const since = ms(state.last_changed) ?? now;
    return { active: true, detectedAt: since, expired: false, eventType: null };
  }

  if (domain === 'binary_sensor') {
    if (value !== 'on') return none;
    const since = ms(state.last_changed) ?? now;
    if (dismissed !== null && dismissed >= since) return { ...none, detectedAt: since };
    return { active: true, detectedAt: since, expired: false, eventType: null };
  }

  if (domain !== 'event') return none;
  // Only full ISO timestamps (HA event states always are).
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value)) return none;
  const at = ms(value);
  if (at === null) return none;
  const type = typeof state.attributes?.event_type === 'string' ? (state.attributes.event_type as string) : null;
  if (cfg.eventTypes.length > 0 && (type === null || !cfg.eventTypes.includes(type))) {
    return { ...none, detectedAt: at, eventType: type };
  }
  const base = { detectedAt: at, eventType: type };
  const expiredMarker = ms(markers.expiredAt);
  if ((dismissed !== null && at <= dismissed) || (expiredMarker !== null && at <= expiredMarker)) {
    return { ...base, active: false, expired: false };
  }
  if (at > now + 5 * 60_000) return { ...base, active: false, expired: false }; // clock skew guard
  // 0 = until tapped: no automatic expiry.
  if (cfg.alertHours > 0 && now - at >= cfg.alertHours * 3_600_000) return { ...base, active: false, expired: true };
  return { ...base, active: true, expired: false };
}

export interface PackageMonitorOptions {
  config: PackageConfig;
  ha: Pick<HaClient, 'getState' | 'onStateChange'> & Partial<Pick<HaClient, 'callService'>>;
  store: SettingsStore;
  now?: () => number;
  log?: (msg: string) => void;
  /** Called whenever the public status changes. */
  onChange?: (status: PackageStatus) => void;
}

/** Keeps the package status current from live state changes and persists the markers. */
export class PackageMonitor {
  private readonly o: PackageMonitorOptions;
  private readonly now: () => number;
  private state: HaState | null = null;
  private last: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private unsubscribe: (() => void) | null = null;
  private pendingDismiss: Promise<PackageStatus> | null = null;
  private liveRevision = 0;

  constructor(opts: PackageMonitorOptions) {
    this.o = opts;
    this.now = opts.now ?? Date.now;
  }

  get configured(): boolean {
    return this.o.config.entity !== null;
  }

  async start(): Promise<void> {
    const id = this.o.config.entity;
    if (!id || this.unsubscribe) return;
    this.unsubscribe = this.o.ha.onStateChange((entityId, s) => {
      if (entityId !== id) return;
      this.liveRevision++;
      this.state = s;
      this.update();
    });
    // Expiry needs no state change: re-check every minute.
    this.timer = setInterval(() => this.update(), 60_000);
    this.timer.unref();
    await this.refresh();
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Re-read the entity from HA. */
  async refresh(): Promise<PackageStatus> {
    const id = this.o.config.entity;
    if (id) {
      try {
        const rev = this.liveRevision;
        const next = await this.o.ha.getState(id);
        // A live change that arrived while reading is newer than this read.
        if (rev === this.liveRevision) this.state = next;
      } catch {
        /* keep the last known state */
      }
    }
    return this.update();
  }

  /** Evaluate, persist lastSeen / expiry, and notify on change. */
  update(): PackageStatus {
    const st = this.status();
    const key = JSON.stringify(st);
    if (key !== this.last) {
      this.last = key;
      this.o.onChange?.(st);
    }
    return st;
  }

  status(): PackageStatus {
    if (!this.configured) return { configured: false, active: false, detectedAt: null, eventType: null };
    const markers = this.o.store.packageMarkers();
    const r = evaluatePackage(this.state, this.o.config, markers, this.now());
    const seen = r.detectedAt !== null ? new Date(r.detectedAt).toISOString() : null;
    if (seen && seen !== markers.lastSeen) this.o.store.updatePackage({ lastSeen: seen });
    if (r.expired && seen && seen !== markers.expiredAt) this.o.store.updatePackage({ expiredAt: seen });
    return {
      configured: true,
      active: r.active,
      detectedAt: r.active ? seen : null,
      eventType: r.active ? r.eventType : null,
    };
  }

  /** Tap on the pill: turn off an HA-owned flag, or dismiss locally. */
  requestDismiss(): Promise<PackageStatus> {
    const id = this.o.config.entity;
    const domain = id?.split('.')[0];
    if (!id || (domain !== 'input_boolean' && domain !== 'switch')) {
      return new Promise((resolve) => resolve(this.dismiss()));
    }
    if (!this.pendingDismiss) {
      const run = async (): Promise<PackageStatus> => {
        try {
          if (!this.o.ha.callService) throw new Error('service calls unavailable');
          await this.o.ha.callService(domain, 'turn_off', { entity_id: id });
        } catch {
          this.o.log?.('[package] could not turn off the package entity in Home Assistant');
          throw new PackageDismissError();
        }
        // Only the actual HA state decides visibility.
        return this.refresh();
      };
      this.pendingDismiss = run().finally(() => {
        this.pendingDismiss = null;
      });
    }
    return this.pendingDismiss;
  }

  /** Dismiss the current detection locally for every screen. */
  dismiss(): PackageStatus {
    this.o.store.updatePackage({ dismissedAt: new Date(this.now()).toISOString() });
    return this.update();
  }
}
