import type { House3dReason, House3dStatus } from './types';

/**
 * Parent side of the 3D tab's iframe bridge. The BFF injects the iframe side
 * (apps/server/src/house3d/rewrite.ts, HOUSE3D_BRIDGE_SCRIPT):
 *
 *   parent → iframe: house3d:pause | house3d:resume | lights { on }
 *   iframe → parent: house3d:ready | house3d:activity | house3d:error | house3d:state
 */

/** Relative (HA ingress): resolves to <base>/api/house3d/model. */
export const HOUSE3D_MODEL_URL = 'api/house3d/model';
export const HOUSE3D_STATUS_URL = 'api/house3d/status';

export type House3dInbound =
  | { type: 'house3d:ready' }
  | { type: 'house3d:activity' }
  | { type: 'house3d:error'; reason: string }
  | { type: 'house3d:state'; paused: boolean };

export function parseHouse3dMessage(data: unknown): House3dInbound | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as { type?: unknown; reason?: unknown; paused?: unknown };
  switch (d.type) {
    case 'house3d:ready':
    case 'house3d:activity':
      return { type: d.type };
    case 'house3d:error':
      return { type: 'house3d:error', reason: typeof d.reason === 'string' ? d.reason : 'unknown' };
    case 'house3d:state':
      return { type: 'house3d:state', paused: d.paused === true };
    default:
      return null;
  }
}

/**
 * house3d_lights_entity state → the model's Lights toggle: 'on' / 'off',
 * anything else (unknown, unavailable, not configured) = leave it alone.
 */
export function house3dLightsFromState(state: string | null | undefined): boolean | null {
  if (state === 'on') return true;
  if (state === 'off') return false;
  return null;
}

/** Pause rendering while the screensaver covers the screen or the page is hidden. */
export function house3dShouldPause(screensaverActive: boolean, pageHidden: boolean): boolean {
  return screensaverActive || pageHidden;
}

export interface FrameWindowLike {
  postMessage(message: unknown, targetOrigin: string): void;
}

export interface House3dBridgeOptions {
  /** The iframe's contentWindow (null before mount / after unmount). */
  getFrame: () => FrameWindowLike | null;
  onActivity: () => void;
  onError: (reason: string) => void;
  /** postMessage target origin (same-origin iframe: window.location.origin). */
  targetOrigin?: string;
}

/**
 * Sends pause/resume when the desired state changes, re-sends it whenever the
 * model reports ready (it may have (re)loaded after the last message), and
 * routes the model's messages. Messages from any other window are ignored.
 */
export class House3dBridge {
  private paused = false;
  private sent: boolean | null = null;
  private lights: boolean | null = null;
  private sentLights: boolean | null = null;

  constructor(private readonly opts: House3dBridgeOptions) {}

  get isPaused(): boolean {
    return this.paused;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.sync(false);
  }

  /**
   * Mirror an HA entity onto the model's Lights toggle. null = no known
   * state (nothing is sent). Re-sent after every house3d:ready.
   */
  setLights(on: boolean | null): void {
    this.lights = on;
    this.syncLights(false);
  }

  /** Returns true when the message came from the iframe and was handled. */
  handleMessage(ev: { source: unknown; data: unknown }): boolean {
    const frame = this.opts.getFrame();
    if (!frame || ev.source !== frame) return false;
    const msg = parseHouse3dMessage(ev.data);
    if (!msg) return false;
    if (msg.type === 'house3d:activity') this.opts.onActivity();
    else if (msg.type === 'house3d:error') this.opts.onError(msg.reason);
    else if (msg.type === 'house3d:ready') {
      this.sync(true);
      this.syncLights(true);
    }
    return true;
  }

  private syncLights(force: boolean): void {
    const on = this.lights;
    if (on === null || (!force && this.sentLights === on)) return;
    const frame = this.opts.getFrame();
    if (!frame) return;
    try {
      frame.postMessage({ type: 'lights', on }, this.opts.targetOrigin ?? '*');
      this.sentLights = on;
    } catch {
      /* frame navigating away: the next ready re-syncs */
    }
  }

  private sync(force: boolean): void {
    if (!force && this.sent === this.paused) return;
    const frame = this.opts.getFrame();
    if (!frame) return;
    try {
      frame.postMessage({ type: this.paused ? 'house3d:pause' : 'house3d:resume' }, this.opts.targetOrigin ?? '*');
      this.sent = this.paused;
    } catch {
      /* frame navigating away: the next ready re-syncs */
    }
  }
}

type VisibilityDoc = Pick<Document, 'addEventListener' | 'removeEventListener'> & { hidden: boolean };

/** Calls `cb(hidden)` on visibilitychange. Returns a dispose function. */
export function watchVisibility(doc: VisibilityDoc, cb: (hidden: boolean) => void): () => void {
  const on = () => cb(doc.hidden);
  doc.addEventListener('visibilitychange', on);
  return () => doc.removeEventListener('visibilitychange', on);
}

export interface House3dPlaceholderText {
  title: string;
  detail: string;
}

const REASON_DETAIL: Partial<Record<House3dReason, string>> = {
  'not-found': 'The configured house3d_path does not exist (or is not readable by the add-on).',
  'not-a-file': 'The configured house3d_path is not a regular file.',
  'invalid-path': 'house3d_path must be an absolute path to a .html or .htm file, without "..".',
  'outside-allowed-roots': 'house3d_path must be inside /share or the Home Assistant config folder.',
};

/** Title + detail line for the "no model" card. */
export function house3dPlaceholderText(status: Pick<House3dStatus, 'configured' | 'reason'>): House3dPlaceholderText {
  if (!status.configured) {
    return { title: 'No house model configured', detail: 'Add a self-contained 3D house HTML file to show it here.' };
  }
  return {
    title: 'House model file not found',
    detail: (status.reason && REASON_DETAIL[status.reason]) ?? 'The configured house model could not be loaded.',
  };
}
