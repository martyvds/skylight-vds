import { ACTIVE_VIEW_OPTIONS, type DashboardConfig, type LabeledEntity } from '../config.js';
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

/**
 * In-memory stand-in for Home Assistant used when no HA credentials are
 * configured. Generic placeholder data only. Toggles and todo updates are
 * applied to memory so the UI is fully interactive in demo mode.
 */
export class DemoHaClient implements HaClient {
  readonly kind = 'demo' as const;
  private states = new Map<string, HaState>();
  private todos = new Map<string, HaTodoItem[]>();
  private listeners = new Set<StateChangeListener>();

  constructor(private readonly dashboard: DashboardConfig) {
    this.seed();
  }

  isConnected(): boolean {
    return true;
  }

  private set(entity_id: string, state: string, attributes: Record<string, unknown> = {}) {
    const now = new Date().toISOString();
    const s: HaState = { entity_id, state, attributes, last_changed: now, last_updated: now };
    this.states.set(entity_id, s);
    return s;
  }

  private seed() {
    const d = this.dashboard;
    if (d.weather) {
      this.set(d.weather.entity_id, 'partlycloudy', {
        friendly_name: 'Home',
        temperature: 68,
        temperature_unit: '°F',
        humidity: 52,
        wind_speed: 7,
        wind_speed_unit: 'mph',
        // Like the NWS integration: hourly (2) + twice_daily (4), no daily.
        supported_features: 6,
      });
    }
    // Calendar entities: the configured ones plus extras that only show up
    // with calendars_auto (calendar.holidays is a good calendars_exclude demo).
    for (const c of d.calendars) this.set(c.entity_id, 'off', { friendly_name: c.label });
    for (const [id, name] of DEMO_EXTRA_CALENDARS) {
      if (!this.states.has(id)) this.set(id, 'off', { friendly_name: name });
    }
    for (const s of d.scenes) this.set(s.entity_id, 'unknown', { friendly_name: s.label });
    d.lights.forEach((l, i) =>
      this.set(l.entity_id, i % 2 === 0 ? 'on' : 'off', {
        friendly_name: l.label,
        brightness: i % 2 === 0 ? 180 : undefined,
      }),
    );
    d.fans.forEach((f, i) =>
      this.set(f.entity_id, i === 0 ? 'on' : 'off', { friendly_name: f.label, percentage: i === 0 ? 33 : 0 }),
    );
    d.media_players.forEach((m, i) =>
      this.set(m.entity_id, i === 0 ? 'playing' : 'paused', {
        friendly_name: m.label,
        media_title: 'Morning Playlist',
        media_artist: 'Demo Radio',
        volume_level: 0.35,
        is_volume_muted: false,
      }),
    );
    for (const c of d.climate) {
      this.set(c.entity_id, 'heat', {
        friendly_name: c.label,
        hvac_modes: ['off', 'heat', 'cool', 'heat_cool'],
        current_temperature: 69,
        temperature: 70,
        target_temp_step: 1,
        hvac_action: 'idle',
        temperature_unit: '°F',
      });
    }
    for (const cam of d.cameras) this.set(cam.entity_id, 'idle', { friendly_name: cam.label });
    for (const c of d.covers) this.set(c.entity_id, 'closed', { friendly_name: c.label, device_class: 'garage' });
    d.locks.forEach((l, i) => this.set(l.entity_id, i === 1 ? 'unlocked' : 'locked', { friendly_name: l.label }));
    for (const o of d.obstruction_sensors) this.set(o.entity_id, 'off', { friendly_name: o.label, device_class: 'problem' });
    for (const s of d.safety_sensors) this.set(s.entity_id, 'off', { friendly_name: s.label, device_class: 'safety' });
    for (const t of d.telemetry_sensors) this.seedSensor(t);
    d.persons.forEach((p, i) => this.set(p.entity_id, ['home', 'not_home', 'home', 'School'][i % 4]!, { friendly_name: p.label }));
    for (const h of d.homeInfo) {
      const domain = h.entity_id.split('.')[0];
      if (domain === 'lock') this.set(h.entity_id, 'locked', { friendly_name: h.label });
      else if (domain === 'binary_sensor')
        this.set(h.entity_id, 'off', { friendly_name: h.label, device_class: 'garage_door' });
      else if (domain === 'cover') this.set(h.entity_id, 'closed', { friendly_name: h.label });
      else if (domain === 'sensor') this.seedSensor(h);
      else this.set(h.entity_id, 'on', { friendly_name: h.label });
    }

    const hp = d.helpers;
    if (hp.night_dim) this.set(hp.night_dim, 'off', { friendly_name: 'Skylight night dim' });
    if (hp.kiosk_screensaver) this.set(hp.kiosk_screensaver, 'off', { friendly_name: 'Skylight screensaver' });
    if (hp.dinner_tonight) this.set(hp.dinner_tonight, 'Tacos & salad', { friendly_name: 'Dinner tonight', max: 255 });
    if (hp.family_note)
      this.set(hp.family_note, 'Library books due Friday', { friendly_name: 'Family note', max: 255 });
    if (hp.active_view)
      this.set(hp.active_view, 'Home', { friendly_name: 'Skylight active view', options: [...ACTIVE_VIEW_OPTIONS] });

    const demoLists: Record<string, string[]> = {
      kid: ['Make bed', 'Brush teeth', 'Pack backpack', 'Feed the pet', 'Read 20 minutes'],
      groceries: ['Milk', 'Eggs', 'Bananas', 'Bread', 'Coffee'],
      other: ['Water plants', 'Take out recycling', 'Unload dishwasher'],
    };
    d.todos.forEach((t, idx) => {
      const key = t.entity_id.includes('grocer') ? 'groceries' : t.entity_id.includes('kid') ? 'kid' : 'other';
      this.todos.set(
        t.entity_id,
        demoLists[key]!.map((summary, i) => ({
          uid: `${t.entity_id}-${i}`,
          summary,
          status: (i + idx) % 3 === 0 ? 'completed' : 'needs_action',
        })),
      );
      this.set(t.entity_id, String(demoLists[key]!.length), { friendly_name: t.label });
    });
  }

  private seedSensor(e: LabeledEntity) {
    const id = e.entity_id;
    if (/humid/.test(id)) this.set(id, '41', { friendly_name: e.label, unit_of_measurement: '%', device_class: 'humidity' });
    else if (/energy|power/.test(id)) this.set(id, '12.4', { friendly_name: e.label, unit_of_measurement: 'kWh', device_class: 'energy' });
    else if (/indoor|inside/.test(id)) this.set(id, '70.5', { friendly_name: e.label, unit_of_measurement: '°F', device_class: 'temperature' });
    else this.set(id, '64', { friendly_name: e.label, unit_of_measurement: '°F', device_class: 'temperature' });
  }

  private emit(state: HaState) {
    for (const l of this.listeners) l(state.entity_id, state);
  }

  async getStates(): Promise<HaState[]> {
    return [...this.states.values()];
  }

  async getState(entityId: string): Promise<HaState | null> {
    return this.states.get(entityId) ?? null;
  }

  async getCoreConfig(): Promise<HaCoreConfig> {
    return { time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone };
  }

  /**
   * Demo forecasts cover 5 local days, so a 7-day week grid shows the
   * "beyond forecast" placeholder for the last two columns. `daily` is
   * rejected like on an NWS entity, which exercises the type fallback.
   */
  async getForecast(entityId: string, type: 'daily' | 'hourly' | 'twice_daily'): Promise<HaForecast[]> {
    const supported = this.states.get(entityId)?.attributes.supported_features;
    const bit = { daily: 1, hourly: 2, twice_daily: 4 }[type];
    if (typeof supported === 'number' && (supported & bit) === 0) {
      throw new HaError(`Weather entity does not support '${type}' forecast`, 400);
    }
    const conditions = ['sunny', 'partlycloudy', 'cloudy', 'rainy', 'partlycloudy', 'sunny', 'snowy'];
    const nightConditions = ['clear-night', 'partlycloudy', 'cloudy', 'rainy', 'clear-night', 'cloudy', 'snowy'];
    const now = new Date();
    if (type === 'hourly') {
      return Array.from({ length: 48 }, (_, i) => ({
        datetime: new Date(now.getTime() + (i + 1) * 3600_000).toISOString(),
        condition: conditions[Math.floor(i / 6) % conditions.length],
        temperature: 62 + Math.round(8 * Math.sin(i / 4)),
        precipitation_probability: (i * 7) % 60,
      }));
    }
    const DAYS = 5;
    const highs = [72, 69, 64, 58, 66, 71, 60];
    const lows = [54, 52, 49, 45, 50, 55, 44];
    const dayPop = [5, 10, 30, 80, 20, 0, 40];
    const nightPop = [0, 20, 60, 40, 10, 10, 70];
    if (type === 'daily') {
      return Array.from({ length: DAYS }, (_, i) => {
        const day = new Date(now);
        day.setHours(12, 0, 0, 0);
        day.setDate(day.getDate() + i);
        return {
          datetime: day.toISOString(),
          condition: conditions[i],
          temperature: highs[i],
          templow: lows[i],
          precipitation_probability: Math.max(dayPop[i]!, nightPop[i]!),
        };
      });
    }
    // twice_daily, NWS-style: 06:00 day + 18:00 night periods. In the
    // evening the first period is tonight (no daytime high for today).
    const periods: HaForecast[] = [];
    for (let i = 0; i < DAYS; i++) {
      const dayStart = new Date(now);
      dayStart.setHours(6, 0, 0, 0);
      dayStart.setDate(dayStart.getDate() + i);
      const nightStart = new Date(dayStart);
      nightStart.setHours(18, 0, 0, 0);
      const dayEnd = nightStart;
      if (dayEnd > now) {
        periods.push({
          datetime: (i === 0 && dayStart < now ? now : dayStart).toISOString(),
          is_daytime: true,
          condition: conditions[i],
          temperature: highs[i],
          precipitation_probability: dayPop[i],
        });
      }
      periods.push({
        datetime: (i === 0 && nightStart < now ? now : nightStart).toISOString(),
        is_daytime: false,
        condition: nightConditions[i],
        temperature: lows[i],
        precipitation_probability: nightPop[i],
      });
    }
    return periods;
  }

  async getCalendarEvents(entityId: string, start: Date, end: Date): Promise<HaCalendarEvent[]> {
    const templates: Record<string, Array<[number, number, number, string, string?]>> = {
      family: [
        [0, 18, 1.5, 'Family dinner'],
        [2, -1, 0, 'Trash & recycling day'],
        [5, 10, 2, 'Weekend outing', 'Park'],
      ],
      parent_1: [
        [0, 9, 1, 'Team standup'],
        [1, 13, 1, 'Dentist appointment'],
        [3, 7, 1, 'Morning run'],
      ],
      kid_1: [
        [0, 16, 1, 'Soccer practice', 'Field 2'],
        [2, 15.5, 1, 'Piano lesson'],
        [4, -1, 0, 'Field trip'],
      ],
      kid_2: [
        [1, 16, 1, 'Swim class'],
        [3, 15, 1.5, 'Art club'],
        [6, 11, 2, 'Birthday party'],
      ],
      school: [
        [1, -1, 0, 'Picture day'],
        [4, 18, 1, 'Parent-teacher night'],
      ],
      holidays: [[5, -1, 0, 'Public holiday']],
    };
    const objectId = entityId.split('.')[1] ?? '';
    const key = Object.keys(templates).find((k) => objectId.includes(k)) ?? 'family';
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const events: HaCalendarEvent[] = [];
    for (const [dayOffset, hour, durationH, summary, location] of templates[key]!) {
      const s = new Date(today);
      s.setDate(s.getDate() + dayOffset);
      if (hour < 0) {
        const e = new Date(s);
        e.setDate(e.getDate() + 1);
        events.push({
          summary,
          start: { date: ymd(s) },
          end: { date: ymd(e) },
          uid: `${entityId}-${dayOffset}`,
          location: location ?? null,
        });
        continue;
      }
      s.setMinutes(Math.round(hour * 60));
      const e = new Date(s.getTime() + durationH * 3600_000);
      if (e < start || s > end) continue;
      events.push({
        summary,
        start: { dateTime: s.toISOString() },
        end: { dateTime: e.toISOString() },
        uid: `${entityId}-${dayOffset}`,
        location: location ?? null,
      });
    }
    return events;
  }

  async getTodoItems(entityId: string): Promise<HaTodoItem[]> {
    return (this.todos.get(entityId) ?? []).map((t) => ({ ...t }));
  }

  async updateTodoItem(entityId: string, uid: string, status: TodoStatus): Promise<void> {
    const item = this.todos.get(entityId)?.find((t) => t.uid === uid);
    if (!item) throw new HaError(`Unknown todo item ${uid}`, 404);
    item.status = status;
    const s = this.states.get(entityId);
    if (s) this.emit(s);
  }

  async callService(domain: string, service: string, data: Record<string, unknown>): Promise<unknown> {
    const ids = ([] as unknown[]).concat(data.entity_id ?? []).map(String);
    for (const id of ids) {
      const cur = this.states.get(id);
      if (!cur) continue;
      let next: string | null = null;
      const attrs = { ...cur.attributes };
      if (service === 'turn_on') next = 'on';
      else if (service === 'turn_off') next = 'off';
      else if (service === 'toggle') next = cur.state === 'on' ? 'off' : 'on';
      else if (service === 'lock') next = 'locked';
      else if (service === 'unlock') next = 'unlocked';
      else if (service === 'open_cover') next = 'open';
      else if (service === 'close_cover') next = 'closed';
      else if (service === 'stop_cover') next = cur.state === 'opening' || cur.state === 'closing' ? 'open' : cur.state;
      else if (service === 'media_play') next = 'playing';
      else if (service === 'media_pause') next = 'paused';
      else if (service === 'media_play_pause') next = cur.state === 'playing' ? 'paused' : 'playing';
      else if (service === 'select_option' && typeof data.option === 'string') next = data.option;
      else if (domain === 'media_player' && service.startsWith('volume_')) {
        const v = typeof attrs.volume_level === 'number' ? attrs.volume_level : 0.3;
        if (service === 'volume_set' && typeof data.volume_level === 'number') attrs.volume_level = data.volume_level;
        if (service === 'volume_up') attrs.volume_level = Math.min(1, Math.round((v + 0.05) * 100) / 100);
        if (service === 'volume_down') attrs.volume_level = Math.max(0, Math.round((v - 0.05) * 100) / 100);
        if (service === 'volume_mute') attrs.is_volume_muted = data.is_volume_muted === true;
        next = cur.state;
      } else if (domain === 'climate') {
        if (typeof data.temperature === 'number') attrs.temperature = data.temperature;
        next = typeof data.hvac_mode === 'string' ? data.hvac_mode : cur.state;
      }
      // Scenes are stateless in HA; their state is the last-activated timestamp.
      if (domain === 'scene') next = new Date().toISOString();
      if (domain === 'light') attrs.brightness = next === 'on' ? (attrs.brightness ?? 200) : undefined;
      if (domain === 'fan') {
        if (typeof data.percentage === 'number') attrs.percentage = data.percentage;
        else if (next === 'on' && !attrs.percentage) attrs.percentage = 33;
        if (next === 'off') attrs.percentage = 0;
      }
      if (next !== null) this.emit(this.set(id, next, attrs));
    }
    return { context: { id: 'demo' } };
  }

  async getCameraSnapshot(entityId: string): Promise<CameraSnapshot> {
    const time = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360"><title>${escapeXml(entityId)} (demo)</title>
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1b2440"/><stop offset="1" stop-color="#0d1222"/></linearGradient></defs>
<rect width="640" height="360" fill="url(#g)"/>
<path d="M0 290 L180 200 L320 260 L470 170 L640 250 L640 360 L0 360Z" fill="#1f2b4d"/>
<rect x="250" y="120" width="140" height="150" rx="6" fill="#2a375e"/><rect x="300" y="190" width="40" height="80" fill="#3a4a7a"/>
<text x="620" y="40" text-anchor="end" font-family="monospace" font-size="22" fill="#8fa0d8">${escapeXml(time)}</text>
</svg>`;
    return { contentType: 'image/svg+xml', body: Buffer.from(svg) };
  }

  onStateChange(listener: StateChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async close(): Promise<void> {
    this.listeners.clear();
  }
}

/** Calendar entities the demo "HA" has beyond the configured ones. */
export const DEMO_EXTRA_CALENDARS: ReadonlyArray<[string, string]> = [
  ['calendar.school', 'School'],
  ['calendar.holidays', 'Holidays'],
];

function ymd(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
}
