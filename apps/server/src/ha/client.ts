import WebSocket from 'ws';
import type { HaConnection } from '../config.js';
import {
  HaError,
  type CameraSnapshot,
  type HaCalendarEvent,
  type HaClient,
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

/**
 * Home Assistant client: REST for simple reads, WebSocket for subscriptions,
 * todo lists and service calls with responses. Reconnects with backoff.
 */
export class RealHaClient implements HaClient {
  readonly kind = 'ha' as const;
  private ws: WebSocket | null = null;
  private authed = false;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private listeners = new Set<StateChangeListener>();
  private readyWaiters: Array<() => void> = [];
  private backoffMs = 1000;
  private closed = false;
  private reconnectTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly conn: HaConnection,
    private readonly log: (msg: string) => void = (m) => console.log(m),
  ) {}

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

  private connect(): void {
    if (this.closed) return;
    const ws = new WebSocket(this.conn.wsUrl);
    this.ws = ws;
    this.authed = false;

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
          this.backoffMs = 1000;
          this.log('[ha] connected');
          const subId = this.nextId++;
          ws.send(JSON.stringify({ id: subId, type: 'subscribe_events', event_type: 'state_changed' }));
          const waiters = this.readyWaiters;
          this.readyWaiters = [];
          waiters.forEach((w) => w());
          break;
        }
        case 'auth_invalid':
          this.log('[ha] authentication failed (check token)');
          ws.close();
          break;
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
      this.authed = false;
      this.failPending(new HaError('HA WebSocket closed', 503));
      if (this.closed) return;
      const delay = this.backoffMs;
      this.backoffMs = Math.min(this.backoffMs * 2, 30_000);
      this.log(`[ha] disconnected; reconnecting in ${delay}ms`);
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
    });
  }
}
