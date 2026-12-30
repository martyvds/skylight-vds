import WebSocket from 'ws';
import type { HaConnection } from '../config.js';
import { fetchPicture, resolvePicture } from '../picture.js';
import {
  HaError,
  type CameraSnapshot,
  type HaCalendarEvent,
  type HaClient,
  type HaCoreConfig,
  type HaForecast,
  type HaState,
  type HaTodoItem,
  type StateChangeListener,
  type TodoStatus,
} from './types.js';

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

const COMMAND_TIMEOUT_MS = 15_000;
const REST_TIMEOUT_MS = 15_000;

/** Reconnect backoff: ~1 s first retry, doubling, capped at 8 s, ±25% jitter. */
export const BACKOFF_BASE_MS = 1000;
export const BACKOFF_CAP_MS = 8000;
/** A socket that hasn't authenticated by then is dropped and retried. */
export const CONNECT_TIMEOUT_MS = 10_000;
/** App-level `ping` interval; a missing `pong` within PONG_TIMEOUT_MS drops the socket. */
export const PING_INTERVAL_MS = 30_000;
export const PONG_TIMEOUT_MS = 10_000;

/**
 * Delay before reconnect attempt `attempt` (0-based): exponential from
 * BACKOFF_BASE_MS with ±25% jitter, never above BACKOFF_CAP_MS.
 */
export function reconnectDelay(attempt: number, random: () => number = Math.random): number {
  const exp = BACKOFF_BASE_MS * 2 ** Math.min(Math.max(0, attempt), 10);
  const jittered = exp * (0.75 + 0.5 * random());
  return Math.round(Math.min(BACKOFF_CAP_MS, Math.max(250, jittered)));
}

/** Minimal socket surface the client uses (lets tests inject a fake). */
export interface HaSocket {
  readyState: number;
  send(data: string): void;
  close(): void;
  terminate(): void;
  on(event: 'message', cb: (data: { toString(): string }) => void): unknown;
  on(event: 'error', cb: (err: Error) => void): unknown;
  on(event: 'close', cb: () => void): unknown;
  on(event: 'open', cb: () => void): unknown;
}

export interface RealHaClientOptions {
  /** Socket factory (tests). Defaults to `new WebSocket(url)`. */
  createSocket?: (url: string) => HaSocket;
  /** Jitter source (tests). */
  random?: () => number;
}

/**
 * Home Assistant client: REST for simple reads, WebSocket for subscriptions,
 * todo lists and service calls with responses. Reconnects with backoff.
 */
export class RealHaClient implements HaClient {
  readonly kind = 'ha' as const;
  private ws: HaSocket | null = null;
  private authed = false;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private listeners = new Set<StateChangeListener>();
  private readyWaiters: Array<() => void> = [];
  private attempt = 0;
  private closed = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private connectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private pongTimer: NodeJS.Timeout | null = null;
  private pingId: number | null = null;
  private readonly createSocket: (url: string) => HaSocket;
  private readonly random: () => number;

  constructor(
    private readonly conn: HaConnection,
    private readonly log: (msg: string) => void = (m) => console.log(m),
    opts: RealHaClientOptions = {},
  ) {
    this.createSocket = opts.createSocket ?? ((url) => new WebSocket(url) as unknown as HaSocket);
    this.random = opts.random ?? Math.random;
  }

  start(): void {
    this.connect();
  }

  isConnected(): boolean {
    return this.authed;
  }

  /* ----------------------------- REST ----------------------------- */

  private async rest(pathname: string, init: RequestInit = {}): Promise<Response> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REST_TIMEOUT_MS);
    try {
      const res = await fetch(`${this.conn.restBase}${pathname}`, {
        ...init,
        signal: ctrl.signal,
        headers: {
          Authorization: `Bearer ${this.conn.token}`,
          'Content-Type': 'application/json',
          ...(init.headers ?? {}),
        },
      });
      if (!res.ok) {
        throw new HaError(`HA ${init.method ?? 'GET'} ${pathname} -> ${res.status}`, res.status === 404 ? 404 : 502);
      }
      return res;
    } catch (err) {
      if (err instanceof HaError) throw err;
      throw new HaError(`HA request failed: ${(err as Error).message}`);
    } finally {
      clearTimeout(timer);
    }
  }

  async getStates(): Promise<HaState[]> {
    return (await (await this.rest('/states')).json()) as HaState[];
  }

  async getState(entityId: string): Promise<HaState | null> {
    try {
      return (await (await this.rest(`/states/${encodeURIComponent(entityId)}`)).json()) as HaState;
    } catch (err) {
      if (err instanceof HaError && err.status === 404) return null;
      throw err;
    }
  }

  async getCoreConfig(): Promise<HaCoreConfig> {
    const cfg = (await (await this.rest('/config')).json()) as Record<string, unknown>;
    const units = cfg.unit_system && typeof cfg.unit_system === 'object' ? (cfg.unit_system as Record<string, unknown>) : {};
    return {
      time_zone: typeof cfg.time_zone === 'string' ? cfg.time_zone : undefined,
      temperature_unit: typeof units.temperature === 'string' ? units.temperature : undefined,
    };
  }

  async getCalendarEvents(entityId: string, start: Date, end: Date): Promise<HaCalendarEvent[]> {
    const qs = new URLSearchParams({ start: start.toISOString(), end: end.toISOString() });
    const res = await this.rest(`/calendars/${encodeURIComponent(entityId)}?${qs.toString()}`);
    return (await res.json()) as HaCalendarEvent[];
  }

  async getCameraSnapshot(entityId: string): Promise<CameraSnapshot> {
    const res = await this.rest(`/camera_proxy/${encodeURIComponent(entityId)}`, {
      headers: { Accept: 'image/*' },
    });
    return {
      contentType: res.headers.get('content-type') ?? 'image/jpeg',
      body: Buffer.from(await res.arrayBuffer()),
    };
  }

  async getEntityPicture(picture: string): Promise<CameraSnapshot> {
    const target = resolvePicture(picture, this.conn.restBase);
    if (!target) throw new HaError('entity_picture is not a fetchable image URL', 403);
    return fetchPicture(target, this.conn.token);
  }

  /* --------------------------- WebSocket --------------------------- */

  async getForecast(entityId: string, type: 'daily' | 'hourly' | 'twice_daily'): Promise<HaForecast[]> {
    const result = (await this.command({
      type: 'call_service',
      domain: 'weather',
      service: 'get_forecasts',
      service_data: { type },
      target: { entity_id: entityId },
      return_response: true,
    })) as { response?: Record<string, { forecast?: HaForecast[] }> } | undefined;
    return result?.response?.[entityId]?.forecast ?? [];
  }

  async getTodoItems(entityId: string): Promise<HaTodoItem[]> {
    const result = (await this.command({ type: 'todo/item/list', entity_id: entityId })) as
      | { items?: HaTodoItem[] }
      | undefined;
    return result?.items ?? [];
  }

  async updateTodoItem(entityId: string, uid: string, status: TodoStatus): Promise<void> {
    // HA exposes item updates as the todo.update_item service.
    await this.command({
      type: 'call_service',
      domain: 'todo',
      service: 'update_item',
      service_data: { item: uid, status },
      target: { entity_id: entityId },
    });
  }

  async callService(domain: string, service: string, data: Record<string, unknown>): Promise<unknown> {
    const { entity_id, ...rest } = data;
    return this.command({
      type: 'call_service',
      domain,
      service,
      service_data: rest,
      ...(entity_id !== undefined ? { target: { entity_id } } : {}),
    });
  }

  onStateChange(listener: StateChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.clearSocketTimers();
    this.ws?.close();
    this.failPending(new HaError('HA client closed'));
  }

  private waitReady(timeoutMs = 10_000): Promise<void> {
    if (this.authed) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.readyWaiters = this.readyWaiters.filter((w) => w !== done);
        reject(new HaError('Home Assistant WebSocket not connected', 503));
      }, timeoutMs);
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      this.readyWaiters.push(done);
    });
  }

  private async command(msg: Record<string, unknown>): Promise<unknown> {
    await this.waitReady();
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) throw new HaError('HA WebSocket not open', 503);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new HaError(`HA command ${String(msg.type)} timed out`, 504));
      }, COMMAND_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, ...msg }));
    });
  }

  private failPending(err: Error) {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
      this.pending.delete(id);
    }
  }

  private clearSocketTimers() {
    for (const t of [this.connectTimer, this.pingTimer, this.pongTimer]) if (t) clearTimeout(t);
    this.connectTimer = this.pingTimer = this.pongTimer = null;
    this.pingId = null;
  }

  /** Drop a socket that looks dead; its `close` handler schedules the reconnect. */
  private drop(ws: HaSocket, why: string) {
    if (this.ws !== ws) return;
    this.log(`[ha] ${why}; dropping connection`);
    try {
      ws.terminate();
    } catch {
      /* ignore */
    }
  }

  private schedulePing(ws: HaSocket) {
    this.pingTimer = setTimeout(() => {
      if (this.ws !== ws || !this.authed) return;
      const id = this.nextId++;
      this.pingId = id;
      try {
        ws.send(JSON.stringify({ id, type: 'ping' }));
      } catch {
        /* close handler takes over */
      }
      this.pongTimer = setTimeout(() => this.drop(ws, 'no pong from Home Assistant'), PONG_TIMEOUT_MS);
    }, PING_INTERVAL_MS);
  }

  private connect(): void {
    if (this.closed) return;
    this.reconnectTimer = null;
    let ws: HaSocket;
    try {
      ws = this.createSocket(this.conn.wsUrl);
    } catch (err) {
      this.log(`[ha] websocket error: ${(err as Error).message}`);
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    this.authed = false;
    this.clearSocketTimers();
    // A connection that never authenticates (HA still starting, proxy hang) is retried.
    this.connectTimer = setTimeout(() => this.drop(ws, 'connect/auth timed out'), CONNECT_TIMEOUT_MS);

    ws.on('message', (data) => {
      let msg: Record<string, any>;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      switch (msg.type) {
        case 'auth_required':
          ws.send(JSON.stringify({ type: 'auth', access_token: this.conn.token }));
          break;
        case 'auth_ok': {
          this.authed = true;
          this.attempt = 0;
          if (this.connectTimer) clearTimeout(this.connectTimer);
          this.connectTimer = null;
          this.log('[ha] connected');
          const subId = this.nextId++;
          ws.send(JSON.stringify({ id: subId, type: 'subscribe_events', event_type: 'state_changed' }));
          this.schedulePing(ws);
          const waiters = this.readyWaiters;
          this.readyWaiters = [];
          waiters.forEach((w) => w());
          break;
        }
        case 'auth_invalid':
          this.log('[ha] authentication failed (check token)');
          ws.close();
          break;
        case 'pong': {
          if (msg.id === this.pingId) {
            if (this.pongTimer) clearTimeout(this.pongTimer);
            this.pongTimer = null;
            this.pingId = null;
            this.schedulePing(ws);
          }
          break;
        }
        case 'result': {
          const p = this.pending.get(msg.id);
          if (!p) break;
          clearTimeout(p.timer);
          this.pending.delete(msg.id);
          if (msg.success) p.resolve(msg.result);
          else p.reject(new HaError(msg.error?.message ?? 'HA command failed', 502));
          break;
        }
        case 'event': {
          const ev = msg.event;
          if (ev?.event_type === 'state_changed' && ev.data?.entity_id) {
            for (const l of this.listeners) {
              try {
                l(ev.data.entity_id, ev.data.new_state ?? null);
              } catch {
                /* listener errors must not break the socket */
              }
            }
          }
          break;
        }
      }
    });

    ws.on('error', (err) => this.log(`[ha] websocket error: ${err.message}`));
    ws.on('close', () => {
      if (this.ws !== ws) return; // a stale socket
      this.authed = false;
      this.clearSocketTimers();
      this.failPending(new HaError('HA WebSocket closed', 503));
      if (this.closed) return;
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect() {
    if (this.closed || this.reconnectTimer) return;
    const delay = reconnectDelay(this.attempt++, this.random);
    this.log(`[ha] disconnected; reconnecting in ${delay}ms`);
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }
}
