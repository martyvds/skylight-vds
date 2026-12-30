/**
 * Built-in client-side demo data. Used only when the BFF is unreachable AND
 * nothing is cached yet (e.g. a static preview), so the UI never renders
 * empty. Normal demo mode is served by the BFF itself ("demo": true).
 * Generic names only.
 */
import { localDayKey } from './format';
import type {
  ClimateCardConfig,
  ClimateData,
  CalendarData,
  ControlsData,
  HelpersData,
  ScreensaverData,
  ScreensaverSettings,
  HelperValues,
  HomeInfoData,
  HomeInfoItem,
  LabeledEntity,
  PersonInfo,
  PersonsData,
  PrinterConfig,
  PrintersData,
  TodosData,
  UiConfig,
  WeatherData,
} from './types';

const CALS = [
  { entity_id: 'calendar.family', label: 'Family', color: '#7c9cff' },
  { entity_id: 'calendar.parent_1', label: 'Parent 1', color: '#ff9f7c' },
  { entity_id: 'calendar.kid_1', label: 'Kid 1', color: '#7cffb2' },
  { entity_id: 'calendar.kid_2', label: 'Kid 2', color: '#f7d774' },
];

const e = (entity_id: string, label: string): LabeledEntity => ({ entity_id, label });

const HELPER_IDS = {
  night_dim: 'input_boolean.skylight_night_dim',
  kiosk_screensaver: 'input_boolean.skylight_kiosk_screensaver',
  dinner_tonight: 'input_text.skylight_dinner_tonight',
  family_note: 'input_text.skylight_family_note',
  active_view: 'input_select.skylight_active_view',
};

export function demoConfig(): UiConfig {
  return {
    title: 'Family Dashboard',
    perfMode: false,
    defaultView: 'home',
    demo: true,
    widgets: { weather: true, calendar: true, todos: true, controls: true, homeInfo: true, cameras: true },
    weather: { entity_id: 'weather.home_nws', forecast: 'twice_daily' },
    calendars: CALS,
    calendarsAuto: false,
    calendarDays: 7,
    calendarIdleResetMinutes: 5,
    // No BFF = no photos: the screensaver falls back to the clock.
    screensaver: DEMO_SCREENSAVER_SETTINGS,
    // No BFF = no model to serve.
    house3d: { configured: false, available: false, demo: false },
    todos: [
      { ...e('todo.kid_1_daily', 'Kid 1'), person: 'Kid 1' },
      { ...e('todo.kid_2_daily', 'Kid 2'), person: 'Kid 2' },
      { ...e('todo.groceries', 'Groceries'), person: null },
    ],
    scenes: [
      e('scene.good_morning', 'Good Morning'),
      e('scene.dinner_time', 'Dinner Time'),
      e('scene.movie_night', 'Movie Night'),
      e('scene.goodnight', 'Goodnight'),
      e('scene.away', 'Away'),
    ],
    helpers: HELPER_IDS,
    activeViewOptions: ['Home', 'Calendar', 'Chores', 'Cameras', 'Controls'],
    covers: DEMO_COVERS.map((c) => e(c.entity_id, c.label)),
    locks: DEMO_LOCKS().map((l) => e(l.entity_id, l.label)),
    // Status-only: the Security card shows 3 locks + 2 garage doors + Safety.
    locksControls: false,
    obstruction_sensors: [e('binary_sensor.garage_door_obstruction', 'Garage Obstruction')],
    cameras: [{ id: 'front_door', entity_id: 'camera.front_door', label: 'Front Door', refreshSeconds: 10 }],
    lights: [e('light.living_room', 'Living Room')],
    fans: [e('fan.bedroom', 'Bedroom Fan')],
    media_players: [e('media_player.living_room', 'Living Room Speaker')],
    climate: [e('climate.main_floor', 'Main Floor')],
    climateCard: DEMO_CLIMATE_CARD,
    climateControls: true,
    telemetry_sensors: [],
    safety_sensors: DEMO_SAFETY().map((s) => e(s.entity_id, s.label)),
    persons: DEMO_PERSONS.map((p) => e(p.entity_id, p.label)),
    homeInfo: [],
    home_info_title: 'Security',
    printers: DEMO_PRINTERS,
    house3d_lights_entity: '',
  };
}

const DEMO_CLIMATE_CARD: ClimateCardConfig = {
  thermostat: e('climate.home', 'Thermostat'),
  sensors: [1, 2, 3, 4].map((n) => ({
    ...e(`sensor.bedroom_${n}_temperature`, `Bedroom ${n}`),
    humidity_entity: n < 4 ? `sensor.bedroom_${n}_humidity` : null,
  })),
};

/** Client-side fallback: Matter-style thermostat (heat to 68, 69° / 34%, idle, preset Home), 4 bedrooms. */
export function demoClimate(): ClimateData {
  const temps = [71, 69, 72, 70];
  const hums = [44, 47, 41];
  return {
    demo: true,
    configured: true,
    controls: true,
    unit: '°F',
    thermostat: {
      entity_id: 'climate.home',
      label: 'Thermostat',
      status: 'ok',
      hvac_mode: 'heat',
      hvac_modes: ['off', 'heat', 'cool', 'heat_cool'],
      hvac_action: 'idle',
      current_temperature: 69,
      current_humidity: 34,
      temperature: 68,
      target_temp_low: null,
      target_temp_high: null,
      min_temp: 40,
      max_temp: 99,
      step: 1,
      dual: false,
      setpoint_kind: 'single',
      preset_mode: 'home',
      preset_modes: ['home', 'away', 'going_to_sleep', 'sleep', 'vacation', 'none'],
      supports_single: true,
      supports_range: true,
    },
    sensors: DEMO_CLIMATE_CARD.sensors.map((s, i) => ({
      entity_id: s.entity_id,
      label: s.label,
      status: 'ok',
      temperature: temps[i]!,
      unit: '°F',
      humidity: s.humidity_entity ? { entity_id: s.humidity_entity, status: 'ok', value: hums[i]! } : null,
    })),
  };
}

const printer = (n: number): PrinterConfig => ({
  label: `Printer ${n}`,
  status_entity: `sensor.printer_${n}_print_status`,
  progress_entity: `sensor.printer_${n}_print_progress`,
  remaining_entity: `sensor.printer_${n}_remaining_time`,
  task_entity: `sensor.printer_${n}_task_name`,
  online_entity: `binary_sensor.printer_${n}_online`,
  error_entity: `binary_sensor.printer_${n}_print_error`,
  image_entity: null,
});

const DEMO_PRINTERS: PrinterConfig[] = [printer(1), printer(2)];

/** Client-side fallback: Printer 1 mid-job, Printer 2 idle (ha-bambulab states). */
export function demoPrinters(): PrintersData {
  return {
    demo: true,
    printers: [
      {
        index: 0,
        label: 'Printer 1',
        status: 'running',
        progress: '47',
        remaining: '83',
        task: 'desk_organizer_v2.3mf',
        online: 'on',
        error: 'off',
        image: null,
      },
      { index: 1, label: 'Printer 2', status: 'idle', progress: '0', remaining: '0', task: '', online: 'on', error: 'off', image: null },
    ],
  };
}

const DEMO_HELPERS: HelperValues = {
  dinner_tonight: 'Tacos & salad',
  family_note: 'Library books due Friday',
  night_dim: false,
  kiosk_screensaver: false,
  active_view: null,
};

const DEMO_SCREENSAVER_SETTINGS: ScreensaverSettings = {
  enabled: false,
  idleMinutes: 5,
  intervalSeconds: 15,
  quiet: { start: '22:00', end: '06:00', mode: 'clock' },
};

/** Client-side fallback when the BFF is unreachable: no photos. */
export function demoScreensaver(): ScreensaverData {
  return {
    ...DEMO_SCREENSAVER_SETTINGS,
    demo: true,
    source: 'none',
    interval: DEMO_SCREENSAVER_SETTINGS.intervalSeconds,
    photos: [],
    updatedAt: null,
    error: null,
  };
}

export function demoHelpers(): HelpersData {
  return { demo: true, entities: HELPER_IDS, helpers: DEMO_HELPERS };
}

const tile = (entity_id: string, label: string, state: string, display: string, attention = false): HomeInfoItem => ({
  entity_id,
  label,
  domain: entity_id.split('.')[0]!,
  state,
  display,
  attention,
});

function dayAt(offset: number, hour: number): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + offset);
  d.setMinutes(Math.round(hour * 60));
  return d;
}

export function demoWeather(): WeatherData {
  const conds = ['sunny', 'partlycloudy', 'cloudy', 'rainy', 'partlycloudy'];
  return {
    demo: true,
    entity_id: 'weather.home_nws',
    available: true,
    condition: 'partlycloudy',
    temperature: 68,
    temperatureUnit: '°F',
    humidity: 52,
    windSpeed: 7,
    windSpeedUnit: 'mph',
    forecast: conds.map((condition, i) => ({
      datetime: dayAt(i, 12).toISOString(),
      condition,
      temperature: 70 + i,
      templow: 52 + i,
      precipitationProbability: [5, 10, 30, 80, 20][i]!,
    })),
    forecastType: 'daily',
    timeZone: null,
    // 5 days, so the last columns of a 7-day week show the placeholder.
    daily: conds.map((condition, i) => ({
      date: localDayKey(dayAt(i, 12)),
      condition,
      high: 70 + i,
      low: 52 + i,
      precipitation_probability: [5, 10, 30, 80, 20][i]!,
      source: 'daily' as const,
    })),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Client-side fallback events. Without a range: the next 7 days (Home card).
 * With a range: a simple weekly schedule across it (Calendar view).
 */
export function demoCalendar(rangeStart?: Date, rangeEnd?: Date): CalendarData {
  const start = rangeStart ?? dayAt(0, 0);
  const end = rangeEnd ?? dayAt(7, 0);
  const weekly: Array<[number, number, number, string, string | null]> = [
    // [weekday, calendar index, hour, summary, location]
    [1, 1, 9, 'Team standup', 'Video call'],
    [2, 2, 16, 'Soccer practice', 'Field 2'],
    [0, 0, 18, 'Family dinner', null],
    [1, 3, 16, 'Swim class', 'Community pool'],
    [3, 2, 15.5, 'Piano lesson', null],
    [6, 0, 10, 'Weekend outing', 'City park'],
    [6, 2, 9, 'Soccer game', 'Field 1'],
    [6, 1, 12, 'Grocery run', null],
    [6, 3, 14, 'Playdate', null],
  ];
  const events: CalendarData['events'] = [];
  for (let d = new Date(start.getFullYear(), start.getMonth(), start.getDate()); d < end; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
    for (const [wd, cal, hour, summary, location] of weekly) {
      if (d.getDay() !== wd) continue;
      const s = new Date(d.getFullYear(), d.getMonth(), d.getDate(), Math.floor(hour), Math.round((hour % 1) * 60));
      const c = CALS[cal]!;
      events.push({
        id: `${c.entity_id}:${localDayKey(d)}:${hour}`,
        calendar: c.entity_id,
        label: c.label,
        color: c.color,
        summary,
        start: s.toISOString(),
        end: new Date(s.getTime() + 3600_000).toISOString(),
        allDay: false,
        location,
        description: null,
      });
    }
  }
  events.sort((x, y) => new Date(x.start).getTime() - new Date(y.start).getTime());
  return { demo: true, start: start.toISOString(), end: end.toISOString(), events, errors: [], calendars: CALS };
}

export function demoTodos(): TodosData {
  const list = (entity_id: string, label: string, items: string[], person: string | null = null) => ({
    entity_id,
    label,
    person,
    error: null,
    items: items.map((summary, i) => ({
      uid: `${entity_id}-${i}`,
      summary,
      status: i === 0 ? ('completed' as const) : ('needs_action' as const),
      due: null,
    })),
  });
  return {
    demo: true,
    lists: [
      list('todo.kid_1_daily', 'Kid 1', ['Make bed', 'Brush teeth', 'Pack backpack', 'Read 20 minutes'], 'Kid 1'),
      list('todo.kid_2_daily', 'Kid 2', ['Make bed', 'Feed the pet', 'Practice piano'], 'Kid 2'),
      list('todo.groceries', 'Groceries', ['Milk', 'Eggs', 'Bananas', 'Bread']),
    ],
  };
}

const person = (entity_id: string, label: string, state: string): PersonInfo => ({
  entity_id,
  label,
  name: label,
  state,
  home: state === 'home',
  available: true,
  display: state === 'home' ? 'Home' : state === 'not_home' ? 'Away' : state,
  picture: null,
});

const DEMO_PERSONS: PersonInfo[] = [
  person('person.parent_1', 'Parent 1', 'home'),
  person('person.parent_2', 'Parent 2', 'Work'),
  person('person.kid_1', 'Kid 1', 'home'),
  person('person.kid_2', 'Kid 2', 'not_home'),
];

const DEMO_LOCKS = (): HomeInfoItem[] => [
  tile('lock.front_door', 'Front Door', 'locked', 'Locked'),
  { ...tile('lock.back_door', 'Back Door', 'unlocked', 'Unlocked'), attention: true },
  { ...tile('lock.garage_door', 'Garage Door', 'unavailable', 'Unavailable'), attention: true },
];

const DEMO_COVERS = [
  { entity_id: 'cover.main_garage', label: 'Main Garage' },
  { entity_id: 'cover.small_garage', label: 'Small Garage' },
];

const DEMO_SAFETY = (): HomeInfoItem[] => [
  tile('binary_sensor.smoke_detector', 'Smoke', 'off', 'OK'),
  tile('binary_sensor.co_detector', 'CO', 'off', 'OK'),
  tile('binary_sensor.water_leak', 'Water Leak', 'off', 'OK'),
];

export function demoPersons(): PersonsData {
  return { demo: true, persons: DEMO_PERSONS };
}

export function demoHomeInfo(): HomeInfoData {
  return {
    demo: true,
    items: [],
    garage: {
      covers: DEMO_COVERS.map((c) => tile(c.entity_id, c.label, 'closed', 'Closed')),
      obstruction_sensors: [tile('binary_sensor.garage_door_obstruction', 'Garage Obstruction', 'off', 'Clear')],
    },
    locks: DEMO_LOCKS(),
    telemetry_sensors: [],
    safety_sensors: DEMO_SAFETY(),
    persons: DEMO_PERSONS,
    helpers: DEMO_HELPERS,
    cameras: [],
  };
}

export function demoControls(): ControlsData {
  return {
    demo: true,
    scenes: [{ entity_id: 'scene.movie_night', label: 'Movie Night', available: true }],
    lights: [{ entity_id: 'light.living_room', label: 'Living Room', state: 'on', on: true, brightnessPct: 70 }],
    fans: [{ entity_id: 'fan.bedroom', label: 'Bedroom Fan', state: 'off', on: false, percentage: 0 }],
    media_players: [],
    climate: [
      {
        entity_id: 'climate.main_floor',
        label: 'Main Floor',
        mode: 'heat',
        modes: ['off', 'heat', 'cool'],
        action: 'idle',
        current: 69,
        target: 70,
        targetLow: null,
        targetHigh: null,
        step: 1,
        unit: '°F',
      },
    ],
    covers: DEMO_COVERS.map((c) => tile(c.entity_id, c.label, 'closed', 'Closed')),
    locks: DEMO_LOCKS(),
    obstruction_sensors: [],
  };
}
