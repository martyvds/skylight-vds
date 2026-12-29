/**
 * Lock tiles: what a tile shows and what a tap does, plus a small
 * framework-agnostic controller for the tap → (confirm) → pending → done
 * flow. React glue lives in widgets/locks.tsx; this file has no React so the
 * rules are unit-testable.
 *
 * Rules:
 * - Locking is a single tap (lock.lock).
 * - Unlocking opens a confirmation ("Unlock Front Door?") that auto-cancels
 *   after CONFIRM_TIMEOUT_MS; only "Unlock" there calls lock.unlock, with
 *   `confirm: true` (the BFF rejects unlock without it).
 * - Unavailable, unknown, jammed and transitional (locking/unlocking) locks
 *   can't be tapped.
 * - After a call the tile shows "Locking…"/"Unlocking…" until HA reports the
 *   target state, or PENDING_TIMEOUT_MS passes (error), or the call fails.
 */

export const CONFIRM_TIMEOUT_MS = 10_000;
export const PENDING_TIMEOUT_MS = 30_000;
export const ERROR_SHOW_MS = 6_000;

export type LockService = 'lock' | 'unlock';
export type LockTone = 'locked' | 'unlocked' | 'jammed' | 'unavailable' | 'pending';

export interface LockItemLike {
  entity_id: string;
  label: string;
  state: string;
}

export interface LockPending {
  service: LockService;
  since: number;
}

export interface LockView {
  tone: LockTone;
  /** Status text, e.g. "Locked", "Unlocked", "Jammed", "Unavailable", "Locking…". */
  status: string;
  /** Show the open shackle. */
  open: boolean;
  /** What a tap does; null = not tappable. */
  action: LockService | null;
  /** Hint under the status for tappable tiles, e.g. "Tap to lock". */
  hint: string | null;
  disabled: boolean;
}

const DEAD = new Set(['unavailable', 'unknown', '']);

/** Pure: how a lock tile looks and behaves. */
export function lockView(item: LockItemLike, controls: boolean, pending: LockPending | null = null): LockView {
  const st = item.state;
  if (pending) {
    return {
      tone: 'pending',
      status: pending.service === 'lock' ? 'Locking…' : 'Unlocking…',
      open: pending.service === 'unlock',
      action: null,
      hint: null,
      disabled: true,
    };
  }
  if (DEAD.has(st)) {
    return { tone: 'unavailable', status: 'Unavailable', open: false, action: null, hint: null, disabled: true };
  }
  if (st === 'jammed') {
    return { tone: 'jammed', status: 'Jammed', open: true, action: null, hint: controls ? 'Check the lock' : null, disabled: true };
  }
  if (st === 'locking' || st === 'unlocking') {
    return {
      tone: 'pending',
      status: st === 'locking' ? 'Locking…' : 'Unlocking…',
      open: st === 'unlocking',
      action: null,
      hint: null,
      disabled: true,
    };
  }
  if (st === 'locked') {
    return {
      tone: 'locked',
      status: 'Locked',
      open: false,
      action: controls ? 'unlock' : null,
      hint: controls ? 'Tap to unlock' : null,
      disabled: !controls,
    };
  }
  // unlocked, open, opening, anything else that isn't locked
  const status = st === 'unlocked' ? 'Unlocked' : st.charAt(0).toUpperCase() + st.slice(1).replace(/_/g, ' ');
  return {
    tone: 'unlocked',
    status,
    open: true,
    action: controls ? 'lock' : null,
    hint: controls ? 'Tap to lock' : null,
    disabled: !controls,
  };
}

export interface LockControllerState {
  /** Unlock confirmation currently shown. */
  confirm: { entity_id: string; label: string } | null;
  pending: Record<string, LockPending>;
  error: string | null;
}

export type LockCall = (service: LockService, entityId: string, confirm: boolean) => Promise<unknown>;

export interface LockControllerDeps {
  call: LockCall;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

/**
 * Stateful flow for one set of lock tiles. Subscribe for changes, feed it
 * HA states with `observe`, and route taps through `tap`.
 */
export class LockController {
  private s: LockControllerState = { confirm: null, pending: {}, error: null };
  private listeners = new Set<(s: LockControllerState) => void>();
  private confirmTimer: unknown = null;
  private errorTimer: unknown = null;
  private pendingTimers = new Map<string, unknown>();
  private readonly call: LockCall;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;

  constructor(
    deps: LockControllerDeps,
    private controls: boolean,
  ) {
    this.call = deps.call;
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  }

  get state(): LockControllerState {
    return this.s;
  }

  subscribe(fn: (s: LockControllerState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  setControls(on: boolean): void {
    this.controls = on;
    if (!on && this.s.confirm) this.cancel();
  }

  view(item: LockItemLike): LockView {
    return lockView(item, this.controls, this.s.pending[item.entity_id] ?? null);
  }

  /** A tap on a tile: lock right away, or ask before unlocking. */
  tap(item: LockItemLike): void {
    const v = this.view(item);
    if (v.disabled || !v.action) return;
    if (v.action === 'lock') {
      void this.run('lock', item);
      return;
    }
    this.clearTimer(this.confirmTimer);
    this.confirmTimer = this.setTimer(() => this.cancel(), CONFIRM_TIMEOUT_MS);
    this.set({ confirm: { entity_id: item.entity_id, label: item.label } });
  }

  /** "Unlock" in the confirmation. */
  confirmUnlock(): void {
    const c = this.s.confirm;
    if (!c) return;
    this.clearTimer(this.confirmTimer);
    this.confirmTimer = null;
    this.set({ confirm: null });
    if (!this.controls) return;
    void this.run('unlock', c);
  }

  /** "Cancel", a tap outside, or the auto-cancel timer. */
  cancel(): void {
    this.clearTimer(this.confirmTimer);
    this.confirmTimer = null;
    if (this.s.confirm) this.set({ confirm: null });
  }

  /** Feed the latest HA state of a lock (clears pending on the target state). */
  observe(entityId: string, state: string, label = entityId): void {
    const p = this.s.pending[entityId];
    if (!p) return;
    const target = p.service === 'lock' ? 'locked' : 'unlocked';
    if (state === target) {
      this.clearPending(entityId);
    } else if (state === 'jammed') {
      this.clearPending(entityId);
      this.fail(`${label} is jammed`);
    } else if (DEAD.has(state)) {
      this.clearPending(entityId);
      this.fail(`${label} is unavailable`);
    }
  }

  dismissError(): void {
    this.clearTimer(this.errorTimer);
    if (this.s.error) this.set({ error: null });
  }

  dispose(): void {
    this.clearTimer(this.confirmTimer);
    this.clearTimer(this.errorTimer);
    for (const t of this.pendingTimers.values()) this.clearTimer(t);
    this.pendingTimers.clear();
    this.listeners.clear();
  }

  private async run(service: LockService, item: { entity_id: string; label: string }): Promise<void> {
    const id = item.entity_id;
    this.set({ pending: { ...this.s.pending, [id]: { service, since: this.now() } }, error: null });
    this.pendingTimers.set(
      id,
      this.setTimer(() => {
        if (!this.s.pending[id]) return;
        this.clearPending(id);
        this.fail(`${item.label} did not respond. Check the lock.`);
      }, PENDING_TIMEOUT_MS),
    );
    try {
      await this.call(service, id, service === 'unlock');
    } catch (err) {
      if (!this.s.pending[id]) return;
      this.clearPending(id);
      const msg = err instanceof Error && err.message ? `: ${err.message}` : '';
      this.fail(`Could not ${service} ${item.label}${msg}`);
    }
  }

  private clearPending(id: string): void {
    this.clearTimer(this.pendingTimers.get(id));
    this.pendingTimers.delete(id);
    if (!this.s.pending[id]) return;
    const next = { ...this.s.pending };
    delete next[id];
    this.set({ pending: next });
  }

  private fail(msg: string): void {
    this.clearTimer(this.errorTimer);
    this.errorTimer = this.setTimer(() => this.set({ error: null }), ERROR_SHOW_MS);
    this.set({ error: msg });
  }

  private set(patch: Partial<LockControllerState>): void {
    this.s = { ...this.s, ...patch };
    for (const l of this.listeners) l(this.s);
  }
}
