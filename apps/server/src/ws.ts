import type { Server } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { liveEntityFilter, type RuntimeConfig } from './config.js';
import type { HaClient, HaState } from './ha/types.js';
import type { BroadcastMessage, Broadcaster } from './broadcast.js';

export interface LiveMessageSnapshot {
  type: 'snapshot';
  demo: boolean;
  haConnected: boolean;
  states: Record<string, HaState>;
}
export interface LiveMessageState {
  type: 'state';
  entityId: string;
  state: HaState | null;
}

/**
 * State as streamed to browsers. `entity_picture` is dropped: it can carry
 * HA access tokens (camera / media player proxies), and person avatars are
 * served by GET /api/persons/:id/picture instead.
 */
export function browserState(s: HaState | null): HaState | null {
  if (!s || !s.attributes || !('entity_picture' in s.attributes)) return s;
  const { entity_picture: _drop, ...attributes } = s.attributes;
  return { ...s, attributes };
}

/**
 * /ws live proxy: sends an initial snapshot of configured entities, then
 * forwards state_changed events for configured entities only (plus
 * auto-discovered calendars when calendars_auto is on).
 */
export interface LiveSocketOptions {
  /** Settings / package messages to forward to every browser. */
  broadcaster?: Broadcaster;
  /** Messages sent to a browser right after its snapshot (current settings, package status). */
  welcome?: () => BroadcastMessage[] | Promise<BroadcastMessage[]>;
}

export function attachLiveSocket(server: Server, config: RuntimeConfig, ha: HaClient, opts: LiveSocketOptions = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const isAllowed = liveEntityFilter(config.dashboard);

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', async (ws: WebSocket & { isAlive?: boolean }) => {
    ws.isAlive = true;
    ws.on('pong', () => (ws.isAlive = true));
    ws.on('message', (raw) => {
      // Only app-level pings are accepted from browsers. There is deliberately
      // no service-call path here: every HA service call goes through the
      // POST /api/ha/service allowlist. Anything else is ignored.
      if (raw.toString() === 'ping' && ws.readyState === WebSocket.OPEN) ws.send('{"type":"pong"}');
    });
    try {
      const all = await ha.getStates();
      const states: Record<string, HaState> = {};
      for (const s of all) if (isAllowed(s.entity_id)) states[s.entity_id] = browserState(s)!;
      const msg: LiveMessageSnapshot = { type: 'snapshot', demo: config.demo, haConnected: ha.isConnected(), states };
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    } catch {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'snapshot', demo: config.demo, haConnected: false, states: {} }));
      }
    }
    if (opts.welcome) {
      try {
        for (const m of await opts.welcome()) if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
      } catch {
        /* the browser falls back to GET /api/settings and /api/package */
      }
    }
  });

  const unsubscribeBroadcast = opts.broadcaster?.subscribe((msg) => {
    const payload = JSON.stringify(msg);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) client.send(payload);
    }
  });

  const unsubscribe = ha.onStateChange((entityId, state) => {
    if (!isAllowed(entityId)) return;
    const payload = JSON.stringify({ type: 'state', entityId, state: browserState(state) } satisfies LiveMessageState);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) client.send(payload);
    }
  });

  const heartbeat = setInterval(() => {
    for (const c of wss.clients as Set<WebSocket & { isAlive?: boolean }>) {
      if (c.isAlive === false) {
        c.terminate();
        continue;
      }
      c.isAlive = false;
      c.ping();
    }
  }, 30_000);
  heartbeat.unref();

  return {
    wss,
    close() {
      clearInterval(heartbeat);
      unsubscribe();
      unsubscribeBroadcast?.();
      for (const c of wss.clients) c.terminate();
      wss.close();
    },
  };
}
