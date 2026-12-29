import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BACKOFF_CAP_MS,
  CONNECT_TIMEOUT_MS,
  PING_INTERVAL_MS,
  PONG_TIMEOUT_MS,
  RealHaClient,
  reconnectDelay,
  type HaSocket,
} from '../src/ha/client.js';

class FakeSocket extends EventEmitter implements HaSocket {
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.terminate();
  }
  terminate() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }
  /** Simulate HA's auth handshake. */
  authOk() {
    this.readyState = 1;
    this.emit('message', Buffer.from(JSON.stringify({ type: 'auth_required' })));
    this.emit('message', Buffer.from(JSON.stringify({ type: 'auth_ok' })));
  }
  /** Simulate HA going away (e.g. a Core restart). */
  drop() {
    this.terminate();
  }
}

const conn = { mode: 'standalone' as const, restBase: 'http://homeassistant.local:8123/api', wsUrl: 'ws://homeassistant.local:8123/api/websocket', token: 't' };

describe('reconnectDelay', () => {
  it('starts near 1 s, doubles, and caps at 8 s', () => {
    const mid = () => 0.5; // no jitter
    expect([0, 1, 2, 3, 4, 5, 20].map((a) => reconnectDelay(a, mid))).toEqual([1000, 2000, 4000, 8000, 8000, 8000, 8000]);
  });

  it('applies ±25% jitter without exceeding the cap', () => {
    expect(reconnectDelay(0, () => 0)).toBe(750);
    expect(reconnectDelay(0, () => 0.999999)).toBe(1250);
    expect(reconnectDelay(2, () => 0)).toBe(3000);
    for (let a = 0; a < 12; a++) {
      for (const r of [0, 0.3, 0.7, 0.999]) expect(reconnectDelay(a, () => r)).toBeLessThanOrEqual(BACKOFF_CAP_MS);
    }
  });
});

describe('RealHaClient reconnect', () => {
  let sockets: FakeSocket[];
  let client: RealHaClient;
  const latest = () => sockets[sockets.length - 1]!;

  beforeEach(() => {
    vi.useFakeTimers();
    sockets = [];
    client = new RealHaClient(conn, () => undefined, {
      createSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      random: () => 0.5,
    });
  });

  afterEach(async () => {
    await client.close();
    vi.useRealTimers();
  });

  it('backs off 1 s, 2 s, 4 s, 8 s, 8 s while HA is down', () => {
    client.start();
    expect(sockets).toHaveLength(1);
    const delays = [1000, 2000, 4000, 8000, 8000];
    for (const [i, delay] of delays.entries()) {
      latest().drop();
      vi.advanceTimersByTime(delay - 1);
      expect(sockets, `attempt ${i}`).toHaveLength(i + 1);
      vi.advanceTimersByTime(1);
      expect(sockets).toHaveLength(i + 2);
    }
  });

  it('resets the backoff after a successful auth so a Core restart reconnects within ~1 s', () => {
    client.start();
    for (let i = 0; i < 4; i++) {
      latest().drop();
      vi.runOnlyPendingTimers();
    }
    latest().authOk();
    expect(client.isConnected()).toBe(true);
    expect(latest().sent.map((m) => m.type)).toEqual(['auth', 'subscribe_events']);

    const before = sockets.length;
    latest().drop(); // HA Core restart
    expect(client.isConnected()).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(before + 1);
    latest().authOk();
    expect(client.isConnected()).toBe(true);
  });

  it('drops and retries a connection that never authenticates', () => {
    client.start();
    vi.advanceTimersByTime(CONNECT_TIMEOUT_MS);
    expect(sockets[0]!.readyState).toBe(3);
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(2);
  });

  it('pings HA and drops the socket when no pong arrives', () => {
    client.start();
    latest().authOk();
    vi.advanceTimersByTime(PING_INTERVAL_MS);
    const ping = latest().sent.find((m) => m.type === 'ping')!;
    expect(ping).toBeDefined();
    // Answered: stays connected.
    latest().emit('message', Buffer.from(JSON.stringify({ id: ping.id, type: 'pong' })));
    vi.advanceTimersByTime(PONG_TIMEOUT_MS);
    expect(client.isConnected()).toBe(true);
    // Next ping unanswered: dropped, then reconnected after ~1 s.
    vi.advanceTimersByTime(PING_INTERVAL_MS - PONG_TIMEOUT_MS + PONG_TIMEOUT_MS);
    expect(client.isConnected()).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(2);
  });

  it('fails pending commands on disconnect and stops reconnecting after close()', async () => {
    client.start();
    latest().authOk();
    const p = client.getTodoItems('todo.kid_1_daily');
    await Promise.resolve();
    latest().drop();
    await expect(p).rejects.toThrow(/closed/);
    await client.close();
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
  });
});
