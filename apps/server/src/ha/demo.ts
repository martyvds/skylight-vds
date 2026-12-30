import { deflateSync } from 'node:zlib';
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

  private readonly climateMode: DemoClimateMode;

  constructor(
    private readonly dashboard: DashboardConfig,
    opts: { climate?: DemoClimateMode } = {},
  ) {
    this.climateMode = opts.climate ?? 'full';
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
    this.seedClimateCard();
    for (const cam of d.cameras) this.set(cam.entity_id, 'idle', { friendly_name: cam.label });
    for (const c of d.covers) this.set(c.entity_id, 'closed', { friendly_name: c.label, device_class: 'garage' });
    // Locked, unlocked, then one that is offline (real locks drop out for a while).
    d.locks.forEach((l, i) =>
      this.set(l.entity_id, ['locked', 'unlocked', 'unavailable'][i % 3]!, { friendly_name: l.label }),
    );
    for (const o of d.obstruction_sensors) this.set(o.entity_id, 'off', { friendly_name: o.label, device_class: 'problem' });
    for (const s of d.safety_sensors) this.set(s.entity_id, 'off', { friendly_name: s.label, device_class: 'safety' });
    for (const t of d.telemetry_sensors) this.seedSensor(t);
    // Print Farm: the first printer mid-job, the others idle (ha-bambulab states).
    d.printers.forEach((p, i) => {
      const busy = i === 0;
      const name = (what: string) => ({ friendly_name: `${p.label} ${what}` });
      if (p.status_entity) this.set(p.status_entity, busy ? 'running' : 'idle', name('Print status'));
      if (p.progress_entity)
        this.set(p.progress_entity, busy ? '47' : '0', { ...name('Print progress'), unit_of_measurement: '%' });
      if (p.remaining_entity)
        this.set(p.remaining_entity, busy ? '83' : '0', {
          ...name('Remaining time'),
          unit_of_measurement: 'min',
          device_class: 'duration',
        });
      if (p.task_entity) this.set(p.task_entity, busy ? 'desk_organizer_v2.3mf' : '', name('Task name'));
      if (p.online_entity) this.set(p.online_entity, 'on', { ...name('Online'), device_class: 'connectivity' });
      if (p.error_entity) this.set(p.error_entity, 'off', { ...name('Print error'), device_class: 'problem' });
      if (p.image_entity) this.set(p.image_entity, 'idle', name('Cover image'));
    });
    // Home, in a zone (with a picture), home, away.
    d.persons.forEach((p, i) =>
      this.set(p.entity_id, ['home', 'Work', 'home', 'not_home', 'School'][i % 5]!, {
        friendly_name: p.label,
        ...(i === 1 ? { entity_picture: DEMO_AVATAR_PATH } : {}),
      }),
    );
    for (const h of d.homeInfo) {
      const domain = h.entity_id.split('.')[0];
      if (domain === 'lock') this.set(h.entity_id, 'locked', { friendly_name: h.label });
      else if (domain === 'binary_sensor')
        this.set(h.entity_id, 'off', { friendly_name: h.label, device_class: 'garage_door' });
      else if (domain === 'cover') this.set(h.entity_id, 'closed', { friendly_name: h.label });
      else if (domain === 'sensor') this.seedSensor(h);
      else this.set(h.entity_id, 'on', { friendly_name: h.label });
    }

    if (d.house3dLightsEntity && !this.states.has(d.house3dLightsEntity)) {
      this.set(d.house3dLightsEntity, 'off', { friendly_name: '3D model lights' });
    }

    // Settings tab: read-only tablet status (e.g. a kiosk app's brightness sensor).
    for (const sc of d.screens) {
      if (!sc.statusEntity || this.states.has(sc.statusEntity)) continue;
      if (sc.statusEntity.startsWith('light.')) {
        this.set(sc.statusEntity, 'on', { friendly_name: `${sc.label} tablet screen`, brightness: 204 });
      } else {
        this.set(sc.statusEntity, '80', { friendly_name: `${sc.label} tablet brightness`, unit_of_measurement: '%' });
      }
    }
    // Package pill: a detection 20 minutes before the server started (shows in screenshots).
    const pkg = d.package.entity;
    if (pkg && !this.states.has(pkg)) {
      if (pkg.startsWith('event.')) {
        const type = d.package.eventTypes[0] ?? 'package_detected';
        this.set(pkg, new Date(Date.now() - 20 * 60_000).toISOString(), {
          friendly_name: 'Front door package',
          event_type: type,
          event_types: [type],
        });
      } else {
        this.set(
          pkg,
          'on',
          pkg.startsWith('binary_sensor.')
            ? { friendly_name: 'Front door package', device_class: 'occupancy' }
            : { friendly_name: 'Package waiting' },
        );
      }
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

  /**
   * Climate card: a Matter-style thermostat (heat to 68, 69° and 34% inside,
   * idle, preset Home, 40-99 °F, no target_temp_step) and room sensors.
   * `missing` leaves every climate_card entity out (planned, not paired yet),
   * `sensors` only the thermostat, `offline` makes the thermostat and the
   * second sensor unavailable.
   */
  private seedClimateCard() {
    const card = this.dashboard.climateCard;
    const mode = this.climateMode;
    if (!card || mode === 'missing') return;
    if (card.thermostat && mode !== 'sensors' && !this.states.has(card.thermostat.entity_id)) {
      if (mode === 'offline') {
        this.set(card.thermostat.entity_id, 'unavailable', { friendly_name: card.thermostat.label });
      } else {
        this.set(card.thermostat.entity_id, 'heat', {
          friendly_name: card.thermostat.label,
          hvac_modes: ['off', 'heat', 'cool', 'heat_cool'],
          hvac_action: 'idle',
          current_temperature: 69,
          current_humidity: 34,
          temperature: 68,
          // Stale range values from an earlier heat_cool period (Matter
          // thermostats keep them); the card ignores them in heat.
          target_temp_low: 66,
          target_temp_high: 74,
          min_temp: 40,
          max_temp: 99,
          preset_mode: 'home',
          preset_modes: ['home', 'away', 'going_to_sleep', 'sleep', 'vacation', 'none'],
          // TARGET_TEMPERATURE | TARGET_TEMPERATURE_RANGE | PRESET_MODE | TURN_OFF | TURN_ON
          supported_features: 1 | 2 | 16 | 128 | 256,
        });
      }
    }
    const temps = ['71', '69', '72', '70'];
    const hums = ['44', '47', '41', '45'];
    card.sensors.forEach((s, i) => {
      const offline = mode === 'offline' && i === 1;
      if (!this.states.has(s.entity_id)) {
        this.set(s.entity_id, offline ? 'unavailable' : temps[i % temps.length]!, {
          friendly_name: `${s.label} temperature`,
          unit_of_measurement: '°F',
          device_class: 'temperature',
        });
      }
      if (s.humidity_entity && !this.states.has(s.humidity_entity)) {
        this.set(s.humidity_entity, offline ? 'unavailable' : hums[i % hums.length]!, {
          friendly_name: `${s.label} humidity`,
          unit_of_measurement: '%',
          device_class: 'humidity',
        });
      }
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
    return { time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone, temperature_unit: '°F' };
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

  /**
   * Demo events for any range: a recurring weekly schedule (past and
   * future), so the Month view looks realistic. Saturdays are busy (more
   * events than a month cell fits, i.e. "+N more"), some events have a
   * location and description, and there is a 3-day all-day event mid-month.
   */
  async getCalendarEvents(entityId: string, start: Date, end: Date): Promise<HaCalendarEvent[]> {
    const objectId = entityId.split('.')[1] ?? '';
    const key = Object.keys(DEMO_SCHEDULE).find((k) => objectId.includes(k)) ?? 'family';
    const rules = DEMO_SCHEDULE[key]!;
    const events: HaCalendarEvent[] = [];
    // Start a day early so multi-day events that began before `start` show.
    const day = new Date(start);
    day.setHours(0, 0, 0, 0);
    day.setDate(day.getDate() - 3);
    for (; day < end; day.setDate(day.getDate() + 1)) {
      for (const r of rules) {
        if (!r.when(day)) continue;
        const uid = `${entityId}-${r.summary.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${ymd(day)}`;
        const extra = { uid, location: r.location ?? null, description: r.description ?? null };
        if (r.hour === undefined) {
          const e = new Date(day);
          e.setDate(e.getDate() + (r.days ?? 1));
          if (e <= start) continue;
          events.push({ summary: r.summary, start: { date: ymd(day) }, end: { date: ymd(e) }, ...extra });
          continue;
        }
        const s = new Date(day);
        s.setMinutes(Math.round(r.hour * 60));
        const e = new Date(s.getTime() + (r.hours ?? 1) * 3600_000);
        if (e <= start || s >= end) continue;
        events.push({ summary: r.summary, start: { dateTime: s.toISOString() }, end: { dateTime: e.toISOString() }, ...extra });
      }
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
      else if (domain === 'lock' && (service === 'lock' || service === 'unlock')) {
        // Like a real lock: a short transitional state, then the final one.
        if (cur.state === 'unavailable' || cur.state === 'unknown' || cur.state === 'jammed') continue;
        const final = service === 'lock' ? 'locked' : 'unlocked';
        this.emit(this.set(id, service === 'lock' ? 'locking' : 'unlocking', attrs));
        const t = setTimeout(() => this.emit(this.set(id, final, attrs)), DEMO_LOCK_DELAY_MS);
        t.unref?.();
        continue;
      }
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
        if (cur.state === 'unavailable') continue;
        if (typeof data.temperature === 'number') attrs.temperature = data.temperature;
        if (typeof data.target_temp_low === 'number' && typeof data.target_temp_high === 'number') {
          attrs.target_temp_low = data.target_temp_low;
          attrs.target_temp_high = data.target_temp_high;
        }
        next = typeof data.hvac_mode === 'string' ? data.hvac_mode : cur.state;
        if (next !== cur.state) {
          // heat_cool uses the low / high pair, heat / cool the single
          // setpoint. Like a Matter thermostat, the other kind's values stay
          // behind (stale); only missing ones are filled in.
          const single = typeof attrs.temperature === 'number' ? attrs.temperature : null;
          if (next === 'heat_cool') {
            if (typeof attrs.target_temp_low !== 'number') attrs.target_temp_low = (single ?? 68) - 2;
            if (typeof attrs.target_temp_high !== 'number') attrs.target_temp_high = (single ?? 68) + 4;
          } else if (next !== 'off' && single === null) {
            attrs.temperature = 68;
          }
        }
        const t = typeof attrs.current_temperature === 'number' ? attrs.current_temperature : null;
        const sp = typeof attrs.temperature === 'number' ? attrs.temperature : null;
        const lo = typeof attrs.target_temp_low === 'number' ? attrs.target_temp_low : null;
        const hi = typeof attrs.target_temp_high === 'number' ? attrs.target_temp_high : null;
        if (t !== null && attrs.hvac_action !== undefined) {
          attrs.hvac_action =
            next === 'off'
              ? 'off'
              : (next === 'heat' && sp !== null && sp > t) || (next === 'heat_cool' && lo !== null && lo > t)
                ? 'heating'
                : (next === 'cool' && sp !== null && sp < t) || (next === 'heat_cool' && hi !== null && hi < t)
                  ? 'cooling'
                  : 'idle';
        }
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

  async getEntityPicture(picture: string): Promise<CameraSnapshot> {
    if (picture !== DEMO_AVATAR_PATH) throw new HaError('picture not found', 404);
    return { contentType: 'image/png', body: demoAvatarPng() };
  }

  onStateChange(listener: StateChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async close(): Promise<void> {
    this.listeners.clear();
  }
}

/** DEMO_CLIMATE: which Climate card entities the demo "HA" has. */
export type DemoClimateMode = 'full' | 'sensors' | 'missing' | 'offline';

/** Demo locks report the final state after this long (shows the pending UI). */
export const DEMO_LOCK_DELAY_MS = 1200;

/** entity_picture of the second demo person (served by getEntityPicture). */
export const DEMO_AVATAR_PATH = '/api/image/serve/demo_avatar/512x512';

let avatarCache: Buffer | null = null;

/** A generic 96x96 PNG silhouette, generated in memory (no binary assets in the repo). */
export function demoAvatarPng(): Buffer {
  if (avatarCache) return avatarCache;
  const N = 96;
  const raw = Buffer.alloc((N * 3 + 1) * N);
  for (let y = 0; y < N; y++) {
    raw[y * (N * 3 + 1)] = 0; // filter: none
    for (let x = 0; x < N; x++) {
      const t = (x + y) / (2 * N);
      let r = Math.round(70 + 60 * t);
      let g = Math.round(110 + 40 * t);
      let b = Math.round(190 - 30 * t);
      const head = (x - 48) ** 2 + (y - 38) ** 2 < 17 ** 2;
      const body = (x - 48) ** 2 / 34 ** 2 + (y - 98) ** 2 / 36 ** 2 < 1;
      if (head || body) [r, g, b] = [226, 232, 255];
      const o = y * (N * 3 + 1) + 1 + x * 3;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(N, 0);
  ihdr.writeUInt32BE(N, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  avatarCache = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return avatarCache;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

interface DemoRule {
  when: (day: Date) => boolean;
  summary: string;
  /** Local start hour (fractions allowed); undefined = all-day. */
  hour?: number;
  /** Duration of a timed event in hours (default 1). */
  hours?: number;
  /** Length of an all-day event in days (default 1). */
  days?: number;
  location?: string;
  description?: string;
}

const dow = (...days: number[]) => (d: Date) => days.includes(d.getDay());
const weekdays = dow(1, 2, 3, 4, 5);
/** Every other week (by days since the epoch), so months differ a little. */
const evenWeek = (d: Date) => Math.floor(Math.floor(d.getTime() / 86_400_000 + 4) / 7) % 2 === 0;

/** Weekly demo schedule per calendar (matched by object id substring). */
const DEMO_SCHEDULE: Record<string, DemoRule[]> = {
  family: [
    { when: dow(0), summary: 'Family dinner', hour: 17.5, hours: 1.5, location: 'Home', description: 'Pasta night. Kids set the table.' },
    { when: dow(2), summary: 'Trash & recycling day' },
    { when: dow(6), summary: 'Weekend outing', hour: 10, hours: 2, location: 'City park', description: 'Bring water bottles and sunscreen.' },
    { when: (d) => d.getDate() === 12, summary: 'Grandparents visiting', days: 3, location: 'Home' },
    { when: (d) => d.getDate() === 1, summary: 'Pay bills', hour: 19, hours: 0.5 },
  ],
  parent_1: [
    { when: weekdays, summary: 'Team standup', hour: 9, hours: 0.5, location: 'Video call' },
    { when: dow(4), summary: 'Morning run', hour: 6.5, hours: 0.75 },
    { when: (d) => d.getDate() === 15, summary: 'Dentist appointment', hour: 13, location: 'Main St Dental', description: 'Bring the insurance card.' },
    { when: dow(6), summary: 'Grocery run', hour: 8.5, hours: 1, location: 'Market' },
  ],
  kid_1: [
    { when: dow(2, 4), summary: 'Soccer practice', hour: 16, hours: 1.5, location: 'Field 2', description: 'Shin guards and cleats.' },
    { when: dow(3), summary: 'Piano lesson', hour: 15.5, hours: 0.75 },
    { when: dow(6), summary: 'Soccer game', hour: 9, hours: 1.5, location: 'Field 1' },
  ],
  kid_2: [
    { when: dow(1), summary: 'Swim class', hour: 16, location: 'Community pool' },
    { when: dow(4), summary: 'Art club', hour: 15, hours: 1.5 },
    { when: (d) => d.getDay() === 6 && evenWeek(d), summary: 'Birthday party', hour: 13, hours: 2, location: 'Party place', description: 'Gift is in the hall closet.' },
    { when: (d) => d.getDay() === 6 && !evenWeek(d), summary: 'Playdate', hour: 14, hours: 2 },
  ],
  school: [
    { when: (d) => d.getDay() === 5 && d.getDate() <= 7, summary: 'Early dismissal' },
    { when: (d) => d.getDay() === 3 && d.getDate() >= 15 && d.getDate() <= 21, summary: 'Parent-teacher night', hour: 18, location: 'School library' },
    { when: (d) => d.getDay() === 1 && d.getDate() <= 7, summary: 'Picture day' },
  ],
  holidays: [{ when: (d) => d.getMonth() === 0 && d.getDate() === 1, summary: 'New Year’s Day' }],
};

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
