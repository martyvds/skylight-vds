# Architecture

## Overview

```mermaid
flowchart LR
  subgraph Tablet["Skylight 15&quot; · Android 12 · WebView 95"]
    UI["React 19 SPA<br/>(apps/web, chrome95 build)"]
  end
  subgraph HAHost["Home Assistant host"]
    subgraph Addon["Add-on container :8099"]
      BFF["Node BFF<br/>(apps/server: Express + ws)"]
      Static["Static web dist"]
    end
    Sup["Supervisor proxy<br/>http://supervisor/core"]
    HA["Home Assistant Core"]
  end
  UI -- "HTTP /api/* (relative URLs)" --> BFF
  UI <-- "WebSocket /ws (filtered live states)" --> BFF
  BFF --> Static
  BFF -- "REST + WebSocket API<br/>(SUPERVISOR_TOKEN)" --> Sup --> HA
```

- **Single source of truth: Home Assistant.** Weather (`weather.*`),
  calendars (`calendar.*`), to-dos (`todo.*`), lights/scenes/climate/locks
  and cameras all come from HA. v1 has no separate database and no CalDAV poller.
- **BFF (backend-for-frontend).** Holds the HA credentials, shapes responses
  for the UI, enforces the entity allowlist and multiplexes one HA WebSocket
  to any number of browsers.
- **Hosting.** Primary: an HA add-on (ingress + optional direct port for the
  kiosk). Secondary: `docker compose` on any LAN host, using `HA_URL` + `HA_TOKEN`.
- **Demo mode.** With no HA credentials the BFF serves generic in-memory demo
  data (`"demo": true` in every payload, "Demo data" badge in the header). The UI
  also has a client-side fallback for when the BFF itself is unreachable and
  nothing is cached.

### Credential resolution (server)

| Condition | Mode | HA endpoints |
|---|---|---|
| `DEMO=1` | demo | none |
| `SUPERVISOR_TOKEN` set | supervisor | `http://supervisor/core/api`, `ws://supervisor/core/websocket` |
| `HA_URL` and `HA_TOKEN` set | standalone | `$HA_URL/api`, `ws(s)://…/api/websocket` |
| otherwise | demo | none |

Dashboard config: `/data/options.json` (add-on, or `OPTIONS_PATH`) →
`CONFIG_PATH` → `./config.local.yaml` → `../../config.local.yaml` → built-in
generic demo layout. Env overrides: `PERF_MODE`, `DASHBOARD_TITLE`, `PORT`,
`HOST`, `WEB_DIST`.

### HA APIs used

| Purpose | API |
|---|---|
| States | REST `GET /api/states`, `GET /api/states/:id` |
| Time zone, temperature unit | REST `GET /api/config` (`time_zone`, `unit_system.temperature`; cached 1 h) |
| Calendar events | REST `GET /api/calendars/:entity?start=&end=` |
| Camera snapshot | REST `GET /api/camera_proxy/:entity` |
| Weather forecast | WS `call_service weather.get_forecasts` with `return_response` (type fallback, see below) |
| To-do items | WS `todo/item/list` |
| To-do toggle | WS `call_service todo.update_item` (`item`, `status`) |
| Controls | WS `call_service` |
| Live updates | WS `subscribe_events` → `state_changed` |

The HA WebSocket client reconnects with exponential backoff: ~1 s, doubling,
±25% jitter, capped at 8 s. The backoff resets after every successful
`auth_ok`, so after an HA Core restart the dashboard is back within about a
second of HA accepting connections. A socket that hasn't authenticated within
10 s, or doesn't answer an app-level `ping` within 10 s (sent every 30 s), is
dropped and retried.

### Weather

- `weather.forecast` defaults to `twice_daily` (what the NWS integration
  provides). Types are tried in order: the configured one, then the rest of
  `twice_daily → daily → hourly`. Types the entity doesn't advertise in
  `supported_features` (daily = 1, hourly = 2, twice_daily = 4) are skipped,
  and a type whose service call fails or returns nothing falls through to
  the next. The type that worked is cached per entity.
- `GET /api/weather` keeps `forecast` (raw periods, first 7) and adds
  `forecastType`, `timeZone` and `daily`: one entry per local date
  (`{ date: "YYYY-MM-DD", condition, high, low, precipitation_probability, source }`),
  built by the pure `mergeForecastDaily` in `apps/server/src/weather.ts`.
- Dates use the HA time zone (`GET /api/config`), else the server's local time.
- **twice_daily rule:** every period belongs to the local date it *starts* on.
  A night period starting on the evening of D is "D night" (NWS "Tonight"),
  so D's high comes from its daytime period and D's low from that night.
  If the forecast starts in the evening, the first period is a night and
  that date has only a low (`high: null`). With no night period the low
  falls back to the day's `templow`. If a date has both an early-morning
  "Overnight" and an evening night period, the evening one is used.
  Precipitation is the max of both periods; the condition is the day's,
  falling back to the night's. Without `is_daytime`, periods starting
  06:00–17:59 local count as day.
- daily: one entry per date. Entries stamped exactly at UTC midnight keep
  their UTC date, so they don't slip to the previous evening in negative-offset
  zones. hourly: per-date max/min, max precipitation, most common daytime condition.
- The Calendar tab shows `daily` in each Week column header, in the Day
  view's side panel and as a small icon + high/low in Month cells. Days
  beyond the forecast keep the same header height with a faint placeholder.

### Calendars

- `calendars` is the explicit list. With `calendars_auto: true` every other
  `calendar.*` entity in HA states is added (label = `friendly_name`, color =
  FNV-1a hash of the entity id into a 10-color palette, sorted by label),
  minus `calendars_exclude`. Explicit entries come first, override
  label/color, and **win over `calendars_exclude`**, because listing one is
  an explicit include.
- The list is resolved per request (15 s cache) for `GET /api/calendar` and
  `GET /api/config`, so a new HA calendar shows up on the next calendar
  refresh without a restart. If HA states can't be read, the last good list
  (or the explicit list) is used. `GET /api/calendar` also returns the
  `calendars` it used, and the legends read that instead of the boot-time config.
- **Range requests.** `GET /api/calendar?start=&end=` fetches exactly that
  range from HA (`/api/calendars/:entity?start=&end=`). Bounds are
  `YYYY-MM-DD` (server-local midnight) or ISO date-times with an offset; both
  are required together, `end > start`, and the span is at most 42 days
  (+1 h slack for a DST change), i.e. a 6-week month grid. Anything else is a
  `400` before HA is called (`apps/server/src/calendarRange.ts`). With no
  params the old window (today + `calendarDays`) is used, which the Home card
  relies on. Events carry `location` and `description` (`null` when blank).
- Calendar toggles (frontend only): the Calendar view's **Filter** popover and
  the Home card's legend chips toggle calendar visibility. The hidden set is
  device-local: a JSON array of entity ids in `localStorage`
  (`skylight.hiddenCalendars`), shared by the Home card and the Calendar view
  through `CalendarFilterProvider` (`apps/web/src/lib/calendarFilter.tsx`).
  Events are filtered before grouping or limiting. Unknown ids are ignored but
  kept, so new calendars default to visible. Syncing through an HA helper is
  possible future work.
- `widgets.calendar` is on when the explicit list is non-empty **or** auto is on.
- `/ws` also forwards discovered (non-excluded) `calendar.*` entities in auto
  mode. Calendars are read-only: the service allowlist has no `calendar`
  domain, and event reads are REST.

### BFF routes

| Route | Notes |
|---|---|
| `GET /api/health` | `{ ok, demo, mode, haConnected, version, uptimeSeconds }`; `version` is read from `apps/server/package.json` (fallback: `BUILD_VERSION` env) |
| `GET /api/config` | UI-safe config only (no URLs, no tokens) |
| `GET /api/weather` | current + raw `forecast` + per-date `daily`, `forecastType`, `timeZone` |
| `GET /api/calendar` | merged, color-coded, sorted events (with `location`, `description`) for today + `calendarDays`, or for `?start=&end=` (max 42 days, else `400`); partial failures in `errors`; `calendars` used |
| `GET /api/todos` | lists per configured `todo.*` entity |
| `POST /api/todos/:entityId/toggle` | body `{ uid, completed }` or `{ uid, status }` |
| `GET /api/cameras/:id` | configured camera `id`, else full entity id, else entity object id; configured cameras only |
| `GET /api/helpers` | `{ entities, helpers }`: helper entity ids + values (`dinner_tonight`, `family_note`, `night_dim`, `kiosk_screensaver`, `active_view`) |
| `GET /api/home-info` | `items` (homeInfo), `garage { covers, obstruction_sensors }`, `locks`, `telemetry_sensors`, `safety_sensors`, `persons`, `helpers`, `cameras` |
| `GET /api/persons` | header presence: `persons[] { entity_id, label (short name), name, state, home, available, display (Home / Away / zone / Unknown), picture (version token or null) }` |
| `GET /api/persons/:id/picture` | avatar proxy (configured `person.*` only, by entity id or object id; see Security) |
| `GET /api/screensaver` | `{ enabled, idleMinutes, intervalSeconds, interval, quiet { start, end, mode }, source, photos [{ id, w, h }], updatedAt, error }`, see [Photo screensaver](#photo-screensaver); never Apple URLs |
| `GET /api/screensaver/photo/:id` | resized album photo (`?size=thumb` ~320 px, `?size=blur` 48 px fill, default <= 1280 px), opaque ids only |
| `GET /api/printers` | Print Farm: `printers[] { index, label, status, progress, remaining, task, online, error, image }` (raw HA states, null = not configured; `image` = version token or null). Chip / progress / time left are derived in `apps/web/src/lib/printers.ts` |
| `GET /api/printers/:index/image` | printer thumbnail: `camera.*` snapshot or the `entity_picture` of an `image.*` entity (same fetch rules as avatars; raster only) |
| `GET /api/controls` | `scenes`, `lights`, `fans`, `media_players`, `climate`, `covers`, `locks`, `obstruction_sensors` |
| `POST /api/ha/service` | allowlisted service proxy (see Security) |
| `GET /api/climate` | Climate card: `{ configured, controls, unit, thermostat, sensors }`, see [Climate Control card](#climate-control-card-0111) |
| `POST /api/climate` | `{ service: "set_temperature", temperature }`, `{ service: "set_temperature", target_temp_low, target_temp_high }` or `{ service: "set_hvac_mode", hvac_mode }` (optional `entity_id` = the thermostat); strict, see Security |
| `GET /api/settings?screen=<id>` | per-screen settings: `{ screen, label, screens [{ id, label }], settings, defaults, effective, capabilities { brightness, screenOn, screenOff, status }, status? { entity_id, state, brightness, brightnessPct }, updatedAt }`. No `screen` = `default`; unknown screen `404`. Never service strings. See [Settings tab](#settings-tab-screens-and-schedule-0110) |
| `PUT /api/settings?screen=<id>` | partial update (null = reset an override), zod-validated (`400`), persisted, broadcast as a `settings` message; a saved `brightness` is applied when the screen has a brightness service (`applyError` on failure) |
| `POST /api/settings/test?screen=<id>` | `{ action: "brightness" \| "screen_cycle", brightness? }`: `409` when the service isn't configured for that screen, `429` within 3 s of the last test or while a cycle runs; `screen_cycle` answers `202` and runs off → 10 s → on in the background |
| `GET /api/package` | `{ configured, active, detectedAt, eventType }` (see [Package pill](#package-detected-pill-0110)) |
| `POST /api/package/dismiss` (also `PUT`) | dismiss for every screen; turns off an `input_boolean.*` / `switch.*` in HA, otherwise persists a local dismissal; `404` without `package_entity`, `502` when HA fails |
| `WS /ws` | `snapshot` then `state` messages, configured entities only; plus `settings` (per screen: effective screensaver timing) and `package` messages, sent on connect and on change |
| `GET /*` | built web app with SPA fallback (`WEB_DIST`) |

### Frontend

- `src/views/registry.tsx` is the tab registry. Each view has an id, a label
  and the matching `active_view` helper option:

  | Tab | View | Helper option |
  |---|---|---|
  | Home | `DashboardView` (Weather + Security, calendar, To-do buttons + Climate + Print Farm) | `Home` |
  | Calendar | `CalendarView` (toolbar + Day / Week / Month, per-day weather) | `Calendar` |
  | Chores | `ChoresView` (all to-do lists side by side) | `Chores` |
  | Cameras | `CamerasView` (snapshot grid, tap to enlarge) | `Cameras` |
  | Photos | `PhotosView` (album grid, viewer, Play slideshow; local only) | n/a |
  | Controls | `ControlsView` (scenes, climate, lights, fans, garage, locks, media) | `Controls` |
  | 3D | `FloorplanView` (house3d iframe, local only) | n/a |
  | Settings | `SettingsView` (per-screen brightness, screensaver timing, dimming, schedule; local only, always last) | n/a |

  Eight labeled tabs don't fit beside the clock in a 1280px header, so they live
  in an 84px vertical rail (`components/TabRail.tsx`, 64px-tall tabs) with
  the night-dim toggle at the bottom (8 × 64 + gaps + Dim = 644 of 720 px).
- **Helpers** (`src/lib/helpers.tsx`) load from `/api/helpers` and refetch
  when a helper entity changes on `/ws`:
  - `dinner_tonight` / `family_note` show as header chips, hidden when unset,
    empty, `unknown` or `unavailable` (the BFF sends `null`).
  - `night_dim` on → a static 55% black overlay (no filters) and the
    `.night-dim` class on `<html>`. The rail's moon button calls
    `input_boolean.toggle`.
  - `kiosk_screensaver` on → the photo screensaver (or its clock face), see
    [Photo screensaver](#photo-screensaver). A tap dismisses it locally until
    the helper turns on again; turning the helper off stops it.
  - `active_view` → two-way sync, rules in `src/lib/viewSync.ts` (`ViewSync`):
    - On load the view is `?view=` > remembered (`localStorage`) >
      `defaultView`. Helper values are ignored until `/api/helpers` has been
      fetched live once (`useHelpers().live`; cached values never count).
      The first live *available* value is only a baseline: the local view
      (including tabs tapped meanwhile) wins and is written with
      `input_select.select_option` if it maps to an option and differs.
      While the helper is unknown / unavailable (`active_view: null`, e.g.
      HA still starting) nothing is written and the view is kept.
    - Afterwards the kiosk follows the helper only when its value *changes*.
    - Tapping a tab switches locally and writes the tab's option (Photos and
      3D are local only: `option: null`, nothing is written). For 5 s after the latest write, values equal to an option we
      wrote, or to the helper value from before those writes, are treated as
      echoes / stale polls and ignored; any other value is an external change.
    - If the helper later becomes unavailable, taps stay local. When it
      returns with its previous value (or one we just wrote) that is not a
      change: the local view is kept and written back if it differs. Any
      other value switches.
- **Calendar view** (`views/CalendarView.tsx`, `components/CalendarToolbar.tsx`,
  `widgets/calendarViews.tsx`, pure date math in `lib/calendarDates.ts`):
  - One toolbar row: view picker (**Week ▾**: Day / Week / Month), **Filter**
    (eye-slash; a badge counts hidden calendars; popover with the toggle
    chips and *Show all*), then **< Today >** and the range label. No Timer
    or Add Event. Popovers close on an outside tap or Escape.
  - `<`/`>` step 1 day / 1 week / 1 month (month steps clamp to the last day,
    Jan 31 → Feb 28). Weeks start on Sunday. All date math uses local
    calendar days (`setDate`), never 24 h steps, so DST can't shift days.
  - Week: 7 columns with per-day weather. Day: weather panel, all-day
    events, then a time-ordered list with time range, calendar, location and
    description. Month: a 4–6 week grid incl. dimmed days of adjacent months,
    compact chips with "+N more", weather icon + high/low inside the
    forecast range; tapping a day (also a Week header) opens Day view.
  - Each view fetches only its range (`lib/calendarData.ts`), cached per
    range in `localStorage` (the 8 most recent ranges are kept) and
    refreshed every 5 min, on calendar entity changes and on visibility.
  - The picked view is saved in `localStorage` (`skylight.calendarView`,
    default `week`). After `calendar_idle_reset_minutes` (default 5, `0` =
    off; `GET /api/config` → `calendarIdleResetMinutes`) without
    pointer/touch/key input, the date returns to today, the picked view is
    restored (after drilling into a day) and popovers close.
- `src/widgets/`: `weather`, `calendar` (Home agenda card), `calendarViews` (Calendar tab bodies), `todos`
  (`useTodos` shared with Chores), `controls` (`useControls` + sections shared
  by the Controls view and the lock tiles), `home-info` (Security card,
  title `home_info_title`), `printers` (Print Farm card), `climate` (Climate
  Control card; logic in `lib/climate.ts`).
- Home view layout (1280×720, 632 px of content height): left column
  Weather (content height) + Security (rest; up to 6 tiles as full-width
  rows, more as a 2-column grid), middle the agenda, right column (dense
  cards, `px-4 py-3`): To-do (content height: header + list buttons that
  wrap), Climate Control (content height, `flex-initial`, scrolls inside if
  squeezed; not rendered without `climate_card`) and Print Farm (the rest,
  `flex-auto`, at least 120 px). Measured in headless Chrome with the demo
  (4 lists, thermostat + 4 sensors, 2 printers): To-do 76-236, Climate
  248-514, Print Farm 526-708. There is no controls card on Home; scenes,
  lights and the `climate` list live on the Controls tab.
- **To-do buttons → Chores.** A Home To-do button calls `navigate('chores',
  { todoList })` (`lib/navigation.tsx`). `App.tsx` runs it through the same
  `changeView` as a rail tap (so `ViewSync` writes / echo rules are
  unchanged) and stores a route `{ view, todoList, nonce }`; the nonce never
  repeats, so tapping the same list again after going back Home re-selects
  it. Rail taps and helper-driven switches clear the route. `ChoresView`
  outlines the selected list (`.chore-selected`) and scrolls it into view.
- Garage open/close and unlock need a second tap to confirm.
- `src/lib/useResource.ts` handles stale-while-revalidate fetches backed by `localStorage`.
  Cached data renders instantly (**Stale**) and stays visible when the BFF is
  unreachable (**Offline · age**). Widgets refetch when one of their entities
  changes on `/ws`, after a reconnect, on an interval and when the page becomes visible.
- Optimistic updates (to-do checkboxes, light toggles) roll back on error.

## Ingress path handling

HA ingress serves the add-on at `/api/hassio_ingress/<token>/` and strips that
prefix before proxying, so the server only ever sees `/`, `/api/*` and `/ws`.
The browser, however, sees the prefixed URL. So:

- Vite builds with `base: './'`, which makes every asset URL relative.
- All API and WebSocket URLs are resolved against `document.baseURI`
  (`src/lib/url.ts`). Never write an absolute `/api/...` URL in the frontend.
- The app has no client-side router paths. Views are state, optionally
  set with `?view=`, so the document base is always the ingress root.

## Chrome 95 compatibility rules

The Skylight's WebView is frozen at 95. `build.target`/`cssTarget` are
`chrome95`, so esbuild lowers syntax, but **it does not polyfill APIs or
rewrite CSS features**. `apps/web/test/chrome95-guard.test.ts` enforces the list below.

- Tailwind CSS **v3 only**. v4 output depends on cascade layers, `@property`
  and `color-mix()`.
- CSS: no cascade layers in the output, no `:has()`, no `color-mix()`, no
  `oklch()`/`oklab()`, no container queries, no `@property`, no
  `dvh/svh/lvh`. Flexbox/grid `gap` is fine (Chrome 84+).
- Always write `-webkit-backdrop-filter` next to `backdrop-filter`.
  Autoprefixer runs with `remove: false` so the prefix survives.
- JS: no `Array.prototype.toSorted/toReversed/toSpliced/with` (110),
  `findLast` (97), `structuredClone` (98), `Object.groupBy` (117). `.at()`
  (92) and `Object.hasOwn` (93) are OK. TypeScript `lib` is pinned to
  `ES2021` + DOM to catch most of these at compile time.
- GPU budget (Mali-G52): one static radial-gradient background, no animated
  backgrounds, blur only on top-level cards (`.glass`), never on nested
  chips. `perfMode` (config or `?perf=1`) removes all backdrop blur.

## HA entity contract

All entity ids are placeholders. Map them to your own entities. Every list
item takes **`entity_id`** (canonical). The legacy key `entity` is accepted as
an alias, as is a bare entity-id string. `label` is optional everywhere and
defaults to the title-cased object id. Each category checks the entity domain
(e.g. `scenes` only accepts `scene.*`), and blank values (cleared add-on
fields) count as unset. The same shape is used by `config.local.yaml` and the
add-on `options` (`/data/options.json`).

```yaml
title: "Family Dashboard"          # header title
perfMode: false                    # disable backdrop blur
defaultView: home                  # home | calendar | chores | cameras | photos | controls | floorplan
                                   # (legacy "dashboard" = home)

weather:                           # exactly one weather.* entity (optional)
  entity_id: weather.home_nws
  forecast: twice_daily            # twice_daily (default) | daily | hourly; falls back automatically

calendarDays: 7                    # look-ahead window (Home card)
calendar_idle_reset_minutes: 5     # Calendar tab: back to today after N idle minutes (0 = off)
calendars_auto: false              # true: also show every other calendar.* in HA
calendars_exclude: []              # calendar.* ids hidden in auto mode (explicit entries still show)
calendars:                         # [{ entity_id: calendar.*, label, color }]
  - { entity_id: calendar.family,   label: Family,   color: "#7c9cff" }
  - { entity_id: calendar.parent_1, label: Parent 1, color: "#ff9f7c" }
  - { entity_id: calendar.kid_1,    label: Kid 1,    color: "#7cffb2" }

todos:                             # [{ entity_id: todo.*, label, person? }]
  - { entity_id: todo.kid_1_daily, label: Kid 1, person: Kid 1 }
  - { entity_id: todo.groceries,   label: Groceries }

scenes:                            # [{ entity_id: scene.*, label }]
  - { entity_id: scene.good_morning, label: Good Morning }
  - { entity_id: scene.dinner_time,  label: Dinner Time }
  - { entity_id: scene.movie_night,  label: Movie Night }
  - { entity_id: scene.goodnight,    label: Goodnight }
  - { entity_id: scene.away,         label: Away }

helpers:                           # every key optional (string entity id)
  night_dim: input_boolean.skylight_night_dim
  kiosk_screensaver: input_boolean.skylight_kiosk_screensaver
  dinner_tonight: input_text.skylight_dinner_tonight
  family_note: input_text.skylight_family_note
  active_view: input_select.skylight_active_view   # options: Home, Calendar, Chores, Cameras, Controls

# garage & locks
covers:              [ { entity_id: cover.garage_door, label: Garage Door } ]
locks:               [ { entity_id: lock.front_door,   label: Front Door } ]
locks_controls: true               # lock / confirmed unlock from the tablet (default true)
obstruction_sensors: [ { entity_id: binary_sensor.garage_door_obstruction } ]

cameras:                           # [{ id, entity_id: camera.*, label, refreshSeconds? }]
  - id: front_door                 # URL id for /api/cameras/<id>; defaults to the object id
    entity_id: camera.front_door   # (legacy alias of id: key)
    label: Front Door
    refreshSeconds: 10             # 5–3600, default 10

# controls & telemetry
lights:            [ { entity_id: light.living_room } ]
fans:              [ { entity_id: fan.bedroom } ]
media_players:     [ { entity_id: media_player.living_room } ]
climate:           [ { entity_id: climate.main_floor } ]   # or a single entity: climate.main_floor (Controls tab)
climate_card:                      # Home view Climate Control card (unset = no card)
  thermostat_entity: climate.home
  sensors: [ { entity_id: sensor.bedroom_1_temperature, label: Bedroom 1, humidity_entity: sensor.bedroom_1_humidity } ]
climate_controls: true
telemetry_sensors: [ { entity_id: sensor.outdoor_temperature, label: Outside } ]
safety_sensors:    [ { entity_id: binary_sensor.smoke_detector, label: Smoke } ]
persons:           [ { entity_id: person.parent_1, label: Parent 1 } ]   # label optional: first word of friendly_name

homeInfo: []                       # optional extra status tiles, any domain

screensaver_album_url: ""          # https://www.icloud.com/sharedalbum/#<token> or https://photos.icloud.com/shared/album/<token>
screensaver_idle_minutes: 5        # 0 = no idle start
screensaver_interval_seconds: 15
screensaver_quiet_start: "22:00"
screensaver_quiet_end: "06:00"
screensaver_quiet_mode: clock      # clock | dim | off
```

Notes:

- `calendars` may also be `{ days, items }` (older form). The legacy nested
  `controls: { scenes, lights, fans, media_players, climate }` group is still
  accepted and merged into the flat lists (duplicates dropped).
- `climate` is a list so a future thermostat pairing (e.g. one climate entity
  per floor) slots in without a schema change.
- Status formatting: `lock` shows Locked/Unlocked and flags anything except
  `locked`. `cover` flags `open`/`opening`. Obstruction sensors show
  Obstructed/Clear. Safety sensors show Alert/OK (the Home card collapses them
  into one "Safety · All clear" tile). A door/window/garage `binary_sensor` in
  `homeInfo` shows Open/Closed. `sensor` shows value + unit. `person` shows
  Home/Away/zone.
- Helper values are `null` in the API when not configured, empty, `unknown`
  or `unavailable`. `active_view` is `null` unless it's one of the five options.
- `entity_picture` and other attribute URLs are never forwarded to the browser
  (also stripped from `/ws` states). Person avatars go through
  `GET /api/persons/:id/picture`; the browser only gets a version token.

## Photo screensaver

```mermaid
flowchart LR
  Apple["iCloud shared album<br/>(public link)"] -- "list every 30 min" --> Svc["ScreensaverService<br/>(apps/server/src/screensaver)"]
  Svc -- "download on demand" --> Apple
  Svc --> Cache["LRU caches<br/>memory + /data/screensaver-cache"]
  UI["Tablet"] -- "GET /api/screensaver<br/>(ids + sizes only)" --> Svc
  UI -- "GET /api/screensaver/photo/:id?size=" --> Cache
```

### Options

| Option | Default | Notes |
|---|---|---|
| `screensaver_album_url` | `""` | Public iCloud shared album link. Empty = no photos. Invalid → warning in the log, photos off (never a crash). Server-only: never in `/api/config`, `/api/screensaver` or logs. `SCREENSAVER_ALBUM_URL` env overrides it. |
| `screensaver_idle_minutes` | `5` | Idle start. `0` = only via the helper or **Play slideshow**. Idle start also needs a photo source (`enabled`). |
| `screensaver_interval_seconds` | `15` | 5–3600. |
| `screensaver_quiet_start` / `_end` | `22:00` / `06:00` | `HH:MM`, local tablet time; a window may wrap midnight; start = end means no quiet hours. Invalid → default + warning. |
| `screensaver_quiet_mode` | `clock` | `clock` = dimmed clock only, `dim` = photos under a 60% black layer with the clock, `off` = no quiet behavior. |

### Album fetch (`screensaver/icloud.ts`)

Both link formats are parsed by `screensaver/album.ts` (http/https, `www.`
optional, trailing slashes, query strings, a locale segment or `#/` are
tolerated). The API that matches the link is tried first; if it fails, the
other one is tried, so either link works for either kind of album.

- `https://www.icloud.com/sharedalbum/#<token>`: classic Shared Albums
  ("shared streams"). `POST {"streamCtag":null}` to
  `https://p<NN>-sharedstreams.icloud.com/<token>/sharedstreams/webstream`,
  where NN is decoded from the token (base62: 1 char after a leading `A`, else
  chars 2–3). A wrong partition answers **HTTP 330** with the right host in
  `X-Apple-MMe-Host` (header or JSON body); the request is retried there (max 3
  hops, host must be `p<N>-sharedstreams.icloud.com`). Then
  `POST {"photoGuids":[…]}` to `…/webasseturls` on the same host in batches of
  25 maps derivative checksums to `https://<url_location><url_path>`.
- `https://photos.icloud.com/shared/album/<token>`: a CloudKit public share
  of the Photos container. `POST {"shortGUIDs":[{"value":"<token>"}]}` to
  `https://ckdatabasews.icloud.com/database/1/com.apple.photos.cloud/production/public/records/resolve?sharing_url_key=<token>`
  returns the share's `zoneID` and `anonymousPublicAccess` (a short-lived
  token plus the partition host `https://p<NN>-ckdatabasews.icloud.com`).
  Then `records/query` on `<partition>/…/production/shared/` with
  `sharing_url_key` + `publicAccessAuthToken`, record type
  `CPLAssetAndMasterByAssetDateWithoutHiddenOrDeleted`, paged by
  `continuationMarker` (200 records per page). Each `CPLAsset` references a
  `CPLMaster` whose `res<Name>Res` fields (`resJPEGThumb`, `resJPEGMed`, …)
  carry `downloadURL` (`${f}` replaced by a file name), width, height and
  file type. Edited photos carry rendered derivatives on the `CPLAsset`;
  those win.
- Only JPEG derivatives are used; videos are skipped. Apple's derivatives are
  already display-oriented. The derivative closest to the target **from
  above** is picked (the smallest with long edge >= target, else the largest):
  1280 px for full-screen, 320 px for thumbnails and the blur fill.
- Image bytes are only fetched from `https://*.icloud-content.com`,
  `*.icloud.com` or `*.cdn-apple.com`. Requests time out after 20 s.
- The list refreshes every 30 min. A failed refresh keeps the last good
  list (`error: "unreachable"` / `"not_found"`). Apple asset URLs expire, so a
  401/403/404/410 on a download joins a running list refresh or starts one
  (coalesced: at most one per burst and one per minute) and always retries
  once with whatever URL the listing then has.
- Origin downloads: at most 4 at a time, deduped per id + size. Transient
  failures (network, timeout, 429, 5xx, or a 200 that isn't image bytes) are
  retried twice more after 300 ms and 900 ms. After each successful refresh
  the first 120 thumbnails are pre-warmed in the background (2 workers, same
  download limit).
- Logs carry counts and HTTP statuses only (`[screensaver] album: 120 photos
  (cloudkit)`), never URLs, tokens or names.

### Image proxy and caches

- `GET /api/screensaver/photo/:id?size=full|thumb|blur`. `id` is the first 16
  hex chars of sha256(token + asset key): opaque and stable across refreshes.
  Unknown ids → 404.
- Resizing is pure JavaScript (`jpeg-js` + an area-average resampler in
  `screensaver/image.ts`), so the add-on image has no native modules and runs
  unchanged on amd64 and aarch64 (Alpine/musl). Decode/encode runs one image
  at a time. EXIF orientation is applied. `full` <= 1280 px long edge (a JPEG
  that already fits and isn't rotated is passed through), `thumb` ~320 px,
  `blur` = 48 px with a 3-pass box blur, stretched by the browser as the
  letterbox fill (no CSS `filter`, so no GPU blur). PNG/WebP/GIF pass
  through; HEIC → 415.
- `thumb` / `blur` that fail to download or decode fall back to the `full`
  derivative, resized here (or served as-is when it can't be resized but is
  a browser image). Failures answer `503` + `Retry-After: 2` +
  `Cache-Control: no-store` (415 / 404 also `no-store`) and are never
  cached in memory or on disk. Ids that fail permanently (unsupported format
  for every derivative) are left out of `GET /api/screensaver` for the rest
  of the process. Disk cache hits that aren't image bytes are ignored and
  refetched.
- Caches: memory LRU (300 entries / 48 MB) and disk LRU (4000 files /
  400 MB, index rebuilt from mtimes on start) in `SCREENSAVER_CACHE_DIR`, else
  `/data/screensaver-cache` when `/data/options.json` exists or `/data` is
  writable, else `<tmpdir>/skylight-screensaver-cache`.
  `Cache-Control: private, max-age=86400`.
- Demo mode without an album: 12 generated gradient landscapes (landscape,
  portrait, square), `source: "demo"`.

### Frontend

- `components/Screensaver.tsx` (`ScreensaverProvider`) wraps the shell and
  owns `GET /api/screensaver` (shared with the Photos tab). State rules in
  `lib/screensaver.ts` (`ScreensaverController`):
  - idle (`startIdleTimer`, `screensaver_idle_minutes`, needs `enabled`) → show;
  - helper `kiosk_screensaver` turns on → show (also if on at page load);
    a tap hides it until the helper turns on again;
  - helper turns off → hide (whatever started it) and restart the idle
    countdown, so an untouched kiosk returns to the screensaver N minutes
    later rather than immediately;
  - **Play slideshow** (Photos tab) → show.
  The calendar idle reset is a separate timer and unaffected.
- Look (`screensaverLook`): photos; dimmed photos (quiet + `dim`); clock
  (no photos); dimmed clock (quiet + `clock`, or quiet without photos).
- Slideshow: shuffled (`ShuffleOrder`: each photo once per round, no repeat
  across rounds), 1.4 s opacity crossfade (instant in perf mode), only the
  next photo preloaded, the outgoing slide unmounts after its fade. A photo
  that fails to preload or display is marked bad (`BadPhotos`, 30 min) and
  skipped right away; the viewer steps over bad photos the same way. Each slide
  sits over the blur fill: `object-fit: cover` for near-16:9 landscape photos
  (`photoFit`, aspect within 0.72–1.4× the screen's), `contain` for portrait
  and odd ratios. Overlay (`ClockOverlay`): bottom-left, 44 px in, three
  lines (weather icon + temperature + today's H/L via `todayHighLow` from
  `api/weather`; 12-hour time; full date), white with a soft text shadow and
  no panel, in self-hosted Fraunces (SOFT 100, WONK 0, OFL;
  `src/assets/fonts/`, bundled by Vite with a relative URL). It drifts ±6 px
  each minute. The clock-only looks use the same overlay, dimmed.
- Dismissing: `attachTapSwallow` listens on `window` in the capture phase
  (non-passive) for `pointerdown`/`touchstart`/`mousedown`/`keydown`; the first
  one while visible dismisses and is `preventDefault` + `stopPropagation`ed,
  as are the trailing `pointerup`/`touchend`/`mouseup`/`click` of the same
  gesture (up to 2.5 s, then 450 ms after the finger lifts). React handlers and
  the popover helpers in `lib/dismiss.ts` (document capture) never see it;
  the idle timers (also on `window`) still count it as activity.
- Photos tab (`views/PhotosView.tsx`): 6-column grid of `?size=thumb`
  tiles. Every tile renders an image with the thumbnail source. The first 24 load
  eagerly; the rest use native lazy loading, with a timer and scroll fallback
  that measure against the grid's scroll container. A failed
  thumbnail retries after 2 s, then 6 s, then loads the full-size image
  (`nextThumbnailAttempt`); if that fails too the `<img>` is removed so the
  tile shows its background, never a broken-image icon. The viewer
  (`components/PhotoViewer.tsx`, portal, z-30: under night dim and the
  screensaver) has swipe (`swipeAction`, >= 50 px, mostly horizontal), arrow
  buttons, close, arrow keys / Escape, wrap-around (`viewerReducer`) and
  preloads only the next photo. Empty states: no album, unreachable, empty.

## Security

- **No secrets reach the browser.** `GET /api/config` is a projection of
  the dashboard config. Tokens and HA URLs stay server-side. A unit test
  asserts that tokens and URLs never appear in it.
- **Service allowlist.** `POST /api/ha/service` (`SERVICE_ALLOWLIST` in
  `apps/server/src/app.ts`) only accepts these services:

  | Domain | Services | Data keys passed through |
  |---|---|---|
  | `scene` | `turn_on` | none |
  | `light` | `turn_on`, `turn_off`, `toggle` | `brightness`, `brightness_pct`, `color_temp_kelvin` (turn_on) |
  | `fan` | `turn_on`, `turn_off`, `toggle` | `percentage` (turn_on) |
  | `switch` | `turn_on`, `turn_off`, `toggle` | none |
  | `cover` | `open_cover`, `close_cover`, `stop_cover` | none |
  | `lock` | `lock`, `unlock` | none; only entities in `locks` (not `homeInfo`), only with `locks_controls: true`, and `unlock` needs `"confirm": true` at the top level of the request body |
  | `climate` | `set_temperature`, `set_hvac_mode` | `temperature`, `target_temp_low/high`, `hvac_mode`; only entities in the `climate` list (the Climate card thermostat uses `POST /api/climate`) |
  | `media_player` | `media_play`, `media_pause`, `media_play_pause`, `volume_set`, `volume_up`, `volume_down`, `volume_mute` | `volume_level`, `is_volume_muted` |
  | `input_boolean` | `turn_on`, `turn_off`, `toggle` | none; only the `night_dim` / `kiosk_screensaver` helpers (or a `homeInfo` entry) |
  | `input_select` | `select_option` | `option`; only the `active_view` helper, and only `Home`/`Calendar`/`Chores`/`Cameras`/`Controls` |
  | `todo` | `update_item` | `item`, `status` (`completed`/`needs_action`); configured lists only |

  Every target entity must also be configured and belong to the service's
  domain. All other data keys (including `area_id`/`device_id`/`label_id`/
  `floor_id`) are dropped. Anything else gets `403` and a `[security] service
  call rejected` log line. `input_text` is read-only.
- **Locks.** The UI locks with one tap. Unlocking opens a confirmation
  ("Unlock Front Door?", Cancel / Unlock, auto-cancel after 10 s) on every
  view that can unlock (Home card, Controls), then sends `confirm: true`.
  Unavailable / unknown / jammed / transitional locks can't be tapped; after
  a call the tile shows Locking…/Unlocking… until HA reports the new state
  (30 s timeout → error). Logic: `apps/web/src/lib/lockControl.ts`.
- **Person pictures.** `GET /api/persons/:id/picture` only serves configured
  `person.*` entities and only fetches what that entity's own
  `entity_picture` points to (`apps/server/src/picture.ts`): HA paths
  (`/api/…`, `/local/…`) are fetched from HA with the BFF token; absolute
  `http(s)` URLs get the token only if they are on HA's own origin and path,
  others are fetched without credentials. Protocol-relative URLs, `data:`,
  `file:`, dot segments, backslashes and URL credentials are refused.
  Redirects are not followed, only JPEG/PNG/WebP/GIF (no SVG) up to 2 MB
  are accepted, with a 10 s timeout, `nosniff` and a 10-minute cache.
- **Screensaver album.** The album link and its token stay on the server
  (not in `/api/config`, `/api/screensaver` or logs). Photos are served by
  opaque id only; the BFF fetches image bytes only from Apple content hosts
  over https, with a size cap, and serves them with `nosniff` and a
  `default-src 'none'` CSP. No new service calls.
- **To-do toggles** only work on configured `todo.*` lists. **Camera
  snapshots** only work for configured cameras.
- **`/ws`** accepts nothing from browsers except `ping` (there is no service
  path over the socket) and forwards only configured entities' `state_changed` events: every
  category above plus the helper entities (and, with `calendars_auto`, the
  discovered non-excluded `calendar.*` entities, which are read-only).
- **Screen services** (`screens[].*_service`) are called only by the server,
  only for the screen named in the request or schedule, and never appear in
  any response or log line; the browser gets capability booleans.
  `status_entity` and `package_entity` are not in the generic service
  allowlist. The dedicated package dismiss route can only turn off the
  configured `input_boolean.*` or `switch.*` package entity.
- **Climate card.** `POST /api/climate` only controls `climate_card.thermostat_entity`
  (a different `entity_id` → `403`), only `climate.set_temperature` and
  `climate.set_hvac_mode`, and only with `climate_controls: true` (else
  `403`). The zod schema is strict (unknown keys → `400`); temperatures must
  be JSON numbers (finite), within the entity's `min_temp` / `max_temp`
  (HA defaults 7-35 °C / 45-95 °F when not reported), `temperature` xor
  `target_temp_low` + `target_temp_high` (both, low <= high - 2 °F or - 1 °C, and only if
  `supported_features` allows it), and the type must match the current mode
  (`temperature` in heat / cool, low + high in heat_cool, nothing in off);
  `hvac_mode` from `hvac_modes` and alone.
  A thermostat missing from HA or unavailable → `409`. Rejections log
  `[security] climate call rejected`. The card's entities are streamed on
  `/ws` but are not in the generic allowlist.
- **Direct port 8099** has no authentication by design, because the kiosk can't
  log in to HA. Keep it on a trusted LAN, or disable it and use ingress.
- Public repo hygiene: no tokens, private IPs, MAC addresses or personal
  names in tracked files (CI runs an IP/MAC grep).

## Settings tab, screens and schedule (0.1.10)

Server modules in `apps/server/src/settings/`:

- `services.ts`: parses the `screens[].*_service` strings
  (`^[a-z_]+\.[a-z0-9_]+$`): `button.*` → `button.press { entity_id }`,
  `switch.*` → `switch.turn_on { entity_id }`, `number.*` →
  `number.set_value { entity_id, value }`, anything else is
  `domain.service` with the data (Supervisor path
  `/core/api/services/<domain>/<service>`; called through `ha.callService`).
  Brightness 0-100 is scaled by `brightness_max` and sent under
  `brightness_key` (default `value`, what FreeKiosk rest_commands expect).
  Invalid strings warn at config load (`[config] screens[i] …`) and count as
  unconfigured. Kiosk API keys stay in HA `rest_command`s.
- `store.ts`: `SettingsStore` over `/data/settings.json` (`SETTINGS_PATH`
  overrides; OS temp dir when `/data` isn't writable). One file holds
  `screens` (per-screen records; null = not overridden), `scheduler.lastFired`
  (`"<screen>:<action>" → "YYYY-MM-DD HH:MM"`) and `package` (`lastSeen`,
  `dismissedAt`, `expiredAt`). Zod-validated on load; invalid records are
  dropped individually; a corrupt file is logged and replaced by defaults.
  Writes: temp file in the same directory, fsync, rename, fsync the dir.
- `schedule.ts` (pure, injected clock): `inWindow` (wraps midnight; start ==
  end = never), `localMinute` (`Intl.DateTimeFormat` with `timeZone`,
  `hourCycle: 'h23'`), `eventsAt`, `reconcileTarget`,
  `screenOnBrightness` (dim level inside the dim window, else the saved
  brightness, else the screen's default, else the global `default_brightness`),
  effective values (`defaultsFor`: brightness = screen default or global default, the screensaver options,
  dim window = quiet hours, no dim level).
- `actions.ts`: `ScreenActions`. Screen on = `screen_on_service`, then the
  brightness when one is given (`screenOnBrightness`). Morning on, startup
  reconciliation and the test cycle (off, 10 s, on) all use it.
  Night off = `screen_off_service`.
  Demo mode logs `[screens] (demo) <id>: <action>` and never calls HA. Logs
  carry the screen id and action only.
- `scheduler.ts`: ticks every 20 s; each `<screen>:<action>` fires at most
  once per local minute thanks to the persisted markers (also across
  restarts). Time zone: HA `/api/config` `time_zone`, else `TZ`, else the
  system zone (cached for an hour). Logs `[scheduler] started (tz=<zone or
  system>, screens=<screens with services>)` on start. Startup reconciliation: inside the off
  window ([off time, on time), using the on time even when morning-on is
  disabled, so a noon restart never turns a screen off) → off; else, when the
  status entity reports `screen_on: false` and morning-on is enabled → the
  morning sequence; else power is left alone and the dim or effective
  brightness is sent only when the device reading differs from it. Unknown
  readings send nothing. Each decision is logged. Screens without any
  service are skipped.
- **Off wins.** At the off minute only `screen_off` fires; dim / undim edges
  inside the off window are dropped, since a brightness call can light the
  screen again. A `screen_on` that coincides with a dim edge sets the right
  level itself (dim level inside the dim window, else the saved brightness).
  Equal off and on times form no window and fire nothing.

Browser: `lib/screen.ts` resolves the screen id (`?screen=` → saved to
localStorage `skylight-dashboard:screen` → `default`; ids not in
`config.screens` fall back to `default`). `lib/screenSettings.tsx` fetches
`api/settings?screen=<id>` and applies `settings` messages from `/ws` for the
same id; `ScreensaverProvider` uses those effective interval / idle values
instead of the add-on options. `views/SettingsView.tsx` edits any screen
(debounced PUTs, sliders save on release) and only enables hardware controls
whose capability is true. The slider shows the saved brightness, else the
effective default. Tablet status shows `status.brightnessPct`
(`statusBrightnessPct` in `settings/deviceStatus.ts`: the `screen_brightness`
attribute 0-100, else a `brightness` attribute, 0-255 for `light.*` and
`brightness_max` for others, else the numeric state of a brightness sensor),
plus `screen_on` and `screensaver_active` when reported.

## Climate Control card (0.1.11)

```yaml
climate_card:
  thermostat_entity: climate.home     # optional
  thermostat_label: Thermostat        # optional (default "Thermostat")
  sensors:                            # sensor.*, up to 6
    - entity_id: sensor.bedroom_1_temperature
      label: Bedroom 1
      humidity_entity: sensor.bedroom_1_humidity   # optional sensor.*
climate_controls: true                # default true; false = status only
```

- Config: `normalizeConfig` → `climateCard: { thermostat, sensors } | null`
  (`null` when unset, blank or empty; no default outside the demo config) and
  `climateControls`. The `climate` list is untouched. The add-on ships
  `climate_card` with empty fields, which normalizes to `null`.
- Server: `apps/server/src/climate.ts` (pure). `formatClimate` gives each
  entity a status: `ok`, `missing` (no HA state: "not connected yet") or
  `unavailable` (state `unavailable` / `unknown`: "offline"). Thermostat:
  `hvac_mode` (= state), `hvac_modes`, `hvac_action`, `current_temperature`,
  `temperature`, `target_temp_low/high`, `min_temp` / `max_temp` (unit
  defaults), `step` (`target_temp_step`, else 1), `current_humidity`,
  `preset_mode` / `preset_modes` (read-only) and `setpoint_kind` from the
  current mode (`setpointKindFor`): `heat` / `cool` → `single`,
  `heat_cool` → `range`, `off` → `none`, other modes by what is reported.
  Values of the other kind are sent as `null`, so stale attributes (Matter
  thermostats keep low / high in heat, and the single temperature in
  heat_cool) never pick the stepper. `dual` = `setpoint_kind === 'range'`.
  `resolveTemperatureUnit`: HA `unit_system.temperature` → the thermostat's
  `temperature_unit` → the first sensor's `unit_of_measurement` → a guess
  (any thermostat value > 45 → °F) → °C.
- `/ws`: thermostat, temperature and humidity sensors are read-only live
  entities (`readOnlyEntities`), so the card refetches `GET /api/climate`
  when one changes or first appears in HA. That is how planned entities
  light up after pairing without a restart.
- Browser: `widgets/climate.tsx` + `lib/climate.ts` (`ClimateController`).
  Taps update the shown setpoint immediately; one `set_temperature` goes out
  1 s after the last tap; the optimistic value stays until HA reports it
  (15 s timeout) or until HA reports any new value after the call (a
  thermostat schedule may override ours; HA's value wins), and a failed call
  rolls back with an error line. Mode chips send at once (optimistic,
  rollback); setpoint taps pause until the mode change is confirmed, and an
  optimistic setpoint of the wrong kind is dropped when the mode changes.
  Dual mode steps low / high separately and always sends both, keeping
  low <= high - 2 °F (1 °C). At 1280×720 (demo) the heat_cool row measures 350 px with the
  temperature block 90 px and two 128 px steppers (44 px buttons), no
  overflow; the card is 257 px tall vs 266 px in heat. Controls need
  `climateControls` and a connected thermostat. All buttons are >= 44 px.
- Demo: a Matter-style `climate.home`: heat, idle, 69° and 34% humidity,
  setpoint 68, preset `home`, 40-99 °F, no `target_temp_step`, modes off /
  heat / cool / heat_cool, stale low / high kept across mode changes; plus 4
  bedroom sensors (3 with humidity). `DEMO_CLIMATE=none|missing|sensors|offline` previews
  the other states; `CLIMATE_CONTROLS=0` makes it status only.

## Package detected pill (0.1.10)

`apps/server/src/package.ts`: `evaluatePackage` (pure) and `PackageMonitor`
(subscribes to the entity via `ha.onStateChange`, re-checks event expiry every
minute, persists markers, publishes `package` messages).

- `input_boolean.*` / `switch.*` (primary mode): HA owns the state. Active only
  while `on`, regardless of local dismissal or expiry markers. A tap calls
  `<domain>.turn_off` for the configured entity; the request body cannot choose
  another entity. The pill hides when the HA state is `off`.
- `binary_sensor.*`: active while `on` and not dismissed since `last_changed`.
  A tap persists a local dismissal and calls no HA service.
- `event.*` (secondary mode): active when the state is an ISO timestamp, newer than
  `dismissedAt` and `expiredAt`, within `package_alert_hours` when that is greater than 0 (0 = until tapped), and
  (when `package_event_types` is non-empty) `event_type` is listed. A
  detection that ages out is persisted as `expiredAt` so it never comes back.
- `unknown` / `unavailable` / invalid: inactive.

The header shows a red pill with a gentle opacity pulse on a pseudo-element
(static with `prefers-reduced-motion` or `.perf`); the screensaver shows a
non-interactive copy. A tap calls `POST /api/package/dismiss` (`PUT` remains
supported) and waits for the resulting state. Demo mode seeds
`input_boolean.package_waiting` as `on`.

## 3D house tab (0.1.7)

`FloorplanView` fetches `api/house3d/status` and, when a model is available,
renders `<iframe src="api/house3d/model">` (same origin, relative URL for
ingress). The BFF (`apps/server/src/house3d/`) validates `house3d_path`
(`path.ts`: allowed roots, no `..`, realpath containment, `/config` →
`/homeassistant` fallback), rewrites the HTML (`rewrite.ts`: CDN three.js →
`./vendor/three/...` served from the pinned `three` dependency, Google Fonts
removed, `light-dark()` lowered, polyfills + WebGL2 check + bridge injected)
and serves sibling files under `assets/`. Demo mode serves
`apps/server/demo/house3d-demo.html`.

Bridge messages (`apps/web/src/lib/house3d.ts` ↔ the injected script):
parent → iframe `house3d:pause` / `house3d:resume` (screensaver active or page
hidden); iframe → parent `house3d:ready` (parent re-sends the current state),
`house3d:activity` (→ `useScreensaver().noteActivity()`), `house3d:error`
(→ "3D not supported" card), `house3d:state`. With `house3d_lights_entity`
set, the parent posts `{ type: 'lights', on }` (also accepted:
`house3d:lights`) when the entity is `on`/`off` (live state from `/ws`,
cached in `LiveClient`) and again after every `house3d:ready`; other states
send nothing. The iframe side clicks `#lit` / `[data-lights-toggle]` (at
most 4 times) until its `aria-pressed` matches, remembering the wanted state
until the button exists. The entity is streamed read-only (not in the
service allowlist), like the printer entities. The iframe side gates
`requestAnimationFrame`, so `setAnimationLoop` stops without model changes.
Leaving the tab unmounts the iframe and releases the WebGL context.

## v2: 3D floor plan (live states)

The model now comes from the user (above). Still planned:

1. **Model:** a low-poly glTF of the home (walls extruded from a 2D plan,
   one mesh per room), shipped as a static asset (< 1 MB, Draco/meshopt
   compressed).
2. **Renderer:** three.js (or react-three-fiber) with WebGL 1/2, baked
   lighting, no real-time shadows or post-processing, capped DPR (1.0–1.25)
   and an on-demand render loop. The loop renders only on state change or
   gesture, to fit the Mali-G52 budget. Verify the three.js build output against
   chrome95 first.
3. **Binding:** a `floorplan:` config section mapping room meshes to entities
   (`room: living_room → light.living_room, climate.main_floor`). It reuses
   the existing `/ws` live stream and `/api/ha/service` allowlist.
4. **Interaction:** tap a room to open a glass sheet with that room's controls.
   Two-finger orbit is limited to a fixed isometric range.
5. **Fallback:** a 2D SVG plan when WebGL is unavailable or `perfMode` is on.
