import { wsUrl } from './url';
import type { HaState, LiveMessage, PackageStatus, SettingsMessage } from './types';

export type LiveStatus = 'connecting' | 'open' | 'closed';

type StatusListener = (s: LiveStatus) => void;
type StateListener = (entityId: string, state: HaState | null) => void;
/** `seq` is 1 for the first snapshot of this page load, 2+ after reconnects. */
type SnapshotListener = (states: Record<string, HaState>, seq: number) => void;
type SettingsListener = (msg: SettingsMessage) => void;
type PackageListener = (status: PackageStatus) => void;

/**
 * Browser WebSocket client for the BFF /ws endpoint with exponential
 * backoff reconnect and an app-level keepalive ping.
 */
export class LiveClient {
  private ws: WebSocket | null = null;
  private status: LiveStatus = 'closed';
  private backoff = 1000;
  private reconnectTimer: number | undefined;
  private pingTimer: number | undefined;
  private stopped = false;
  private snapshots = 0;
  private statusListeners = new Set<StatusListener>();
  private stateListeners = new Set<StateListener>();
  private snapshotListeners = new Set<SnapshotListener>();
  private settingsListeners = new Set<SettingsListener>();
  private packageListeners = new Set<PackageListener>();
  /** Last settings message per screen and the last package status (for late subscribers). */
  private settings = new Map<string, SettingsMessage>();
  private pkg: PackageStatus | null = null;
  /** Last known state per streamed entity (snapshot + state events). */
  private states = new Map<string, HaState>();

  constructor(private readonly url: string = wsUrl('ws')) {}

  start(): void {
    this.stopped = false;
    this.connect();
    window.addEventListener('online', this.handleOnline);
  }

  stop(): void {
    this.stopped = true;
    window.removeEventListener('online', this.handleOnline);
    window.clearTimeout(this.reconnectTimer);
    window.clearInterval(this.pingTimer);
    this.ws?.close();
    this.ws = null;
    this.setStatus('closed');
  }

  getStatus(): LiveStatus {
    return this.status;
  }

  /** Last known state of a streamed entity (null = unknown / not streamed). */
  getState(entityId: string): HaState | null {
    return this.states.get(entityId) ?? null;
  }

  /** Apply a /ws message (exported for tests; called by the socket handler). */
  handleMessage(msg: LiveMessage): void {
    if (msg.type === 'snapshot') {
      this.states = new Map(Object.entries(msg.states ?? {}));
      const seq = ++this.snapshots;
      this.snapshotListeners.forEach((l) => l(msg.states, seq));
    } else if (msg.type === 'state') {
      if (msg.state) this.states.set(msg.entityId, msg.state);
      else this.states.delete(msg.entityId);
      this.stateListeners.forEach((l) => l(msg.entityId, msg.state));
    } else if (msg.type === 'settings') {
      this.settings.set(msg.screen, msg);
      this.settingsListeners.forEach((l) => l(msg));
    } else if (msg.type === 'package') {
      const { type: _t, ...status } = msg;
      this.pkg = status;
      this.packageListeners.forEach((l) => l(status));
    }
  }

  /** Last settings message received for a screen (null = none yet). */
  getSettings(screen: string): SettingsMessage | null {
    return this.settings.get(screen) ?? null;
  }

  getPackage(): PackageStatus | null {
    return this.pkg;
  }

  onSettings(l: SettingsListener): () => void {
    this.settingsListeners.add(l);
    return () => this.settingsListeners.delete(l);
  }

  onPackage(l: PackageListener): () => void {
    this.packageListeners.add(l);
    return () => this.packageListeners.delete(l);
  }

  onStatus(l: StatusListener): () => void {
    this.statusListeners.add(l);
    return () => this.statusListeners.delete(l);
  }

  onState(l: StateListener): () => void {
    this.stateListeners.add(l);
    return () => this.stateListeners.delete(l);
  }

  onSnapshot(l: SnapshotListener): () => void {
    this.snapshotListeners.add(l);
    return () => this.snapshotListeners.delete(l);
  }

  private handleOnline = () => {
    if (this.status === 'closed' && !this.stopped) {
      window.clearTimeout(this.reconnectTimer);
      this.backoff = 1000;
      this.connect();
    }
  };

  private setStatus(s: LiveStatus) {
    if (s === this.status) return;
    this.status = s;
    this.statusListeners.forEach((l) => l(s));
  }

  private connect() {
    if (this.stopped) return;
    this.setStatus('connecting');
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      this.backoff = 1000;
      this.setStatus('open');
      window.clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send('ping');
      }, 25_000);
    };

    ws.onmessage = (ev) => {
      let msg: LiveMessage;
      try {
        msg = JSON.parse(String(ev.data)) as LiveMessage;
      } catch {
        return;
      }
      this.handleMessage(msg);
    };

    ws.onclose = () => {
      window.clearInterval(this.pingTimer);
      if (this.ws === ws) this.ws = null;
      this.setStatus('closed');
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      // onclose follows; nothing to do here.
    };
  }

  private scheduleReconnect() {
    if (this.stopped) return;
    const jitter = Math.random() * 500;
    const delay = this.backoff + jitter;
    this.backoff = Math.min(this.backoff * 2, 30_000);
    window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = window.setTimeout(() => this.connect(), delay);
  }
}
