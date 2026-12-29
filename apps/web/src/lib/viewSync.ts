import type { ViewId } from './types';
import { optionForView, viewForOption } from '../views/registry';

/**
 * Two-way sync between the shown tab and the HA `active_view` input_select.
 * Pure (no React, no timers) so the rules can be unit-tested; `App.tsx`
 * feeds it helper values and tab taps and applies what it returns.
 *
 * Helper values are `null` when the helper is unknown / unavailable (e.g.
 * while HA starts) or has an unknown option; `null` never switches the view.
 *
 * Rules:
 * - Before the helper has been fetched live at least once, its value (null,
 *   or a stale one from the localStorage cache) is ignored.
 * - The first live **non-null** value is only a **baseline**: it never
 *   switches the view. The locally chosen view (?view= > remembered >
 *   defaultView, see `initialView` in App.tsx, or a tab tapped meanwhile)
 *   wins and is written to the helper when it maps to an option and
 *   differs, so HA mirrors what the screen shows. No writes happen before
 *   the baseline, so optimistic values or rollbacks can't fake one.
 * - After that, only a **change** of the helper value switches the view.
 * - Our own writes are tracked for `echoWindowMs` after the latest one:
 *   values equal to an option we wrote, or to the helper value from before
 *   that burst of writes (a stale poll / event racing the write), are echoes
 *   and don't switch. Any other value is an external change and switches.
 * - If the helper becomes unavailable later, taps are kept locally (no
 *   writes). When it returns with its previous value (or an echo of our
 *   writes) that is not a change: the local view is kept and written if it
 *   differs. A different value is an external change and switches.
 */
export interface ViewSyncOptions {
  /** False when no active_view helper is configured: never writes or switches. */
  enabled: boolean;
  initialView: ViewId;
  now?: () => number;
  echoWindowMs?: number;
}

export interface ObserveResult {
  /** View to switch to (an external helper change), or null. */
  switchTo: ViewId | null;
  /** Option to write with input_select.select_option, or null. */
  write: string | null;
}

export const ECHO_WINDOW_MS = 5_000;

const NONE: ObserveResult = { switchTo: null, write: null };

export class ViewSync {
  private readonly enabled: boolean;
  private readonly now: () => number;
  private readonly windowMs: number;
  private view: ViewId;
  /** Seen a real (non-null) live helper value since the last null. */
  private available = false;
  private baselined = false;
  /** Values that are not a change when the helper returns from unavailable. */
  private resume: string[] = [];
  /** Last known non-null helper value (live, our write, or an ignored echo). */
  private last: string | null = null;
  /** Options written in the current burst of writes. */
  private written: string[] = [];
  /** Helper value from before the current burst of writes. */
  private beforeWrites: string | null = null;
  private latestWrite: string | null = null;
  private lastWriteAt = -Infinity;

  constructor(opts: ViewSyncOptions) {
    this.enabled = opts.enabled;
    this.view = opts.initialView;
    this.now = opts.now ?? (() => Date.now());
    this.windowMs = opts.echoWindowMs ?? ECHO_WINDOW_MS;
  }

  /** A helper value as the UI currently sees it; `live` = fetched fresh at least once. */
  observe(value: string | null, live: boolean): ObserveResult {
    if (!this.enabled || !live) return NONE;

    if (value === null) {
      // Unknown / unavailable: keep the view and remember what counts as
      // "unchanged" for when the helper comes back.
      if (this.available) {
        this.available = false;
        this.resume = this.last === null ? [] : [this.last];
        if (this.inEchoWindow()) {
          if (this.beforeWrites !== null) this.resume.push(this.beforeWrites);
          this.resume.push(...this.written);
        }
      }
      return NONE;
    }

    if (!this.available) {
      const known = !this.baselined || this.resume.includes(value);
      this.available = true;
      this.baselined = true;
      this.resume = [];
      this.written = [];
      this.last = value;
      if (known) return this.reconcile(value);
      return this.switchFor(value);
    }

    if (value === this.last) return NONE;

    if (this.inEchoWindow() && (value === this.beforeWrites || this.written.includes(value))) {
      this.last = value;
      return NONE;
    }

    this.last = value;
    this.written = [];
    return this.switchFor(value);
  }

  /** The user picked a tab. Returns the option to write, or null (local-only view / unchanged / no helper). */
  select(view: ViewId): string | null {
    this.view = view;
    if (!this.enabled) return null;
    const option = optionForView(view);
    // Before the baseline / while unavailable, observe() writes the current
    // view once the helper has a real value again.
    if (option === null || !this.available) return null;
    // While writes are in flight, `last` may be an ignored stale value, so
    // compare with what we last asked HA for instead.
    const target = this.inEchoWindow() ? this.latestWrite : this.last;
    if (option === target) return null;
    return this.recordWrite(option);
  }

  /** Keep the local view; write it when it maps to an option and differs. */
  private reconcile(value: string): ObserveResult {
    const option = optionForView(this.view);
    return option !== null && option !== value ? { switchTo: null, write: this.recordWrite(option) } : NONE;
  }

  private switchFor(value: string): ObserveResult {
    const v = viewForOption(value);
    if (!v || v === this.view) return NONE;
    this.view = v;
    return { switchTo: v, write: null };
  }

  private inEchoWindow(): boolean {
    return this.written.length > 0 && this.now() - this.lastWriteAt <= this.windowMs;
  }

  private recordWrite(option: string): string {
    if (!this.inEchoWindow()) {
      this.written = [];
      this.beforeWrites = this.last;
    }
    if (!this.written.includes(option)) this.written.push(option);
    this.latestWrite = option;
    this.lastWriteAt = this.now();
    this.last = option;
    return option;
  }
}
