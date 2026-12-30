export interface HaState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed?: string;
  last_updated?: string;
}

export interface HaForecast {
  datetime: string;
  condition?: string;
  temperature?: number;
  templow?: number;
  precipitation_probability?: number;
  precipitation?: number;
  /** twice_daily only: true for the daytime period, false for the night period. */
  is_daytime?: boolean;
}

/** Subset of HA `GET /api/config` the BFF uses. */
export interface HaCoreConfig {
  time_zone?: string;
  /** `unit_system.temperature`, e.g. "°F" or "°C". */
  temperature_unit?: string;
}

export interface HaCalendarEvent {
  summary: string;
  start: { dateTime?: string; date?: string };
  end: { dateTime?: string; date?: string };
  description?: string | null;
  location?: string | null;
  uid?: string | null;
  recurrence_id?: string | null;
}

export type TodoStatus = 'needs_action' | 'completed';

export interface HaTodoItem {
  uid: string;
  summary: string;
  status: TodoStatus;
  due?: string | null;
  description?: string | null;
}

export interface CameraSnapshot {
  contentType: string;
  body: Buffer;
}

export type StateChangeListener = (entityId: string, newState: HaState | null) => void;

/**
 * Everything the BFF needs from Home Assistant. Implemented by the real
 * REST+WebSocket client and by the in-memory demo client; tests mock it.
 */
export interface HaClient {
  readonly kind: 'ha' | 'demo';
  isConnected(): boolean;
  getStates(): Promise<HaState[]>;
  getState(entityId: string): Promise<HaState | null>;
  /** HA core config (time zone). */
  getCoreConfig(): Promise<HaCoreConfig>;
  getForecast(entityId: string, type: 'daily' | 'hourly' | 'twice_daily'): Promise<HaForecast[]>;
  getCalendarEvents(entityId: string, start: Date, end: Date): Promise<HaCalendarEvent[]>;
  getTodoItems(entityId: string): Promise<HaTodoItem[]>;
  updateTodoItem(entityId: string, uid: string, status: TodoStatus): Promise<void>;
  callService(
    domain: string,
    service: string,
    data: Record<string, unknown>,
  ): Promise<unknown>;
  getCameraSnapshot(entityId: string): Promise<CameraSnapshot>;
  /**
   * Fetch an `entity_picture` value (see picture.ts for what's allowed).
   * The caller must only pass pictures of configured person entities.
   */
  getEntityPicture(picture: string): Promise<CameraSnapshot>;
  onStateChange(listener: StateChangeListener): () => void;
  close(): Promise<void>;
}

export class HaError extends Error {
  constructor(
    message: string,
    public readonly status = 502,
  ) {
    super(message);
  }
}
