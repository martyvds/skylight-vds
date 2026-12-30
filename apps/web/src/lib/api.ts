import { apiUrl } from './url';
import type { TodoStatus } from './types';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

const TIMEOUT_MS = 10_000;

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(apiUrl(path), {
      ...init,
      signal: ctrl.signal,
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    });
    if (!res.ok) {
      let msg = `${res.status} ${res.statusText}`;
      try {
        const body = (await res.json()) as { error?: string };
        if (body.error) msg = body.error;
      } catch {
        /* non-JSON error */
      }
      throw new ApiError(msg, res.status);
    }
    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(err instanceof Error ? err.message : 'network error', 0);
  } finally {
    window.clearTimeout(timer);
  }
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body: unknown) => request<T>(path, { method: 'POST', body: JSON.stringify(body) }),
  put: <T>(path: string, body: unknown) => request<T>(path, { method: 'PUT', body: JSON.stringify(body) }),

  toggleTodo: (entityId: string, uid: string, status: TodoStatus) =>
    request<{ ok: boolean; status: TodoStatus }>(`api/todos/${encodeURIComponent(entityId)}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ uid, status }),
    }),

  /** `confirm: true` is required by the BFF for lock.unlock (after the on-screen confirmation). */
  callService: (
    domain: string,
    service: string,
    entityId: string,
    data: Record<string, unknown> = {},
    opts: { confirm?: boolean } = {},
  ) =>
    request<{ ok: boolean }>('api/ha/service', {
      method: 'POST',
      body: JSON.stringify({ domain, service, entityId, data, ...(opts.confirm ? { confirm: true } : {}) }),
    }),
};
