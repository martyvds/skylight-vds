import { vi } from 'vitest';
import type { DashboardConfig, RuntimeConfig } from '../src/config.js';
import type { HaClient, HaState, StateChangeListener } from '../src/ha/types.js';

export const st = (entity_id: string, state: string, attributes: Record<string, unknown> = {}): HaState => ({
  entity_id,
  state,
  attributes,
});

export function runtimeFor(dashboard: DashboardConfig, restBase = 'http://homeassistant.local:8123/api'): RuntimeConfig {
  return {
    dashboard,
    demo: false,
    ha: { mode: 'standalone', restBase, wsUrl: 'ws://x', token: 'secret-token' },
    port: 0,
    host: '127.0.0.1',
    webDist: null,
    source: 'test',
    house3d: { path: dashboard.house3dPath, allowedRoots: ['/share', '/homeassistant', '/config'], demoModel: false },
  };
}

/** Minimal mocked HaClient over a mutable list of states. */
export function mockHaWith(states: HaState[]) {
  const listeners = new Set<StateChangeListener>();
  const ha = {
    kind: 'ha' as const,
    isConnected: () => true,
    getStates: vi.fn(async () => states),
    getState: vi.fn(async (id: string) => states.find((s) => s.entity_id === id) ?? null),
    getCoreConfig: vi.fn(async () => ({ time_zone: 'UTC' })),
    getForecast: vi.fn(async () => []),
    getCalendarEvents: vi.fn(async () => []),
    getTodoItems: vi.fn(async () => []),
    updateTodoItem: vi.fn(async () => undefined),
    callService: vi.fn(async () => ({})),
    getCameraSnapshot: vi.fn(async () => ({ contentType: 'image/jpeg', body: Buffer.from([0xff, 0xd8]) })),
    getEntityPicture: vi.fn(async (_p: string) => ({ contentType: 'image/png', body: Buffer.from([0x89, 0x50, 0x4e, 0x47]) })),
    onStateChange: (l: StateChangeListener) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    emit: (id: string, s: HaState | null) => listeners.forEach((l) => l(id, s)),
    close: async () => undefined,
  } satisfies HaClient & { emit: StateChangeListener };
  return ha;
}
