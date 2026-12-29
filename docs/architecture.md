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
| Time zone | REST `GET /api/config` (`time_zone`, cached 1 h) |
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
| `GET /api/controls` | `scenes`, `lights`, `fans`, `media_players`, `climate`, `covers`, `locks`, `obstruction_sensors` |
| `POST /api/ha/service` | allowlisted service proxy (see Security) |
| `WS /ws` | `snapshot` then `state` messages, configured entities only |
| `GET /*` | built web app with SPA fallback (`WEB_DIST`) |

### Frontend

- `src/views/registry.tsx` is the tab registry. Each view has an id, a label
  and the matching `active_view` helper option:

  | Tab | View | Helper option |
  |---|---|---|
  | Home | `DashboardView` (v1 cards) | `Home` |
  | Calendar | `CalendarView` (toolbar + Day / Week / Month, per-day weather) | `Calendar` |
  | Chores | `ChoresView` (all to-do lists side by side) | `Chores` |
  | Cameras | `CamerasView` (snapshot grid, tap to enlarge) | `Cameras` |
  | Controls | `ControlsView` (scenes, climate, lights, fans, garage, locks, media) | `Controls` |
  | 3D | `FloorplanView` (v2 stub, local only) | n/a |

  Six labeled tabs don't fit beside the clock in a 1280px header, so they live
  in an 84px vertical rail (`components/TabRail.tsx`, 64px-tall tabs) with
  the night-dim toggle at the bottom.
- **Helpers** (`src/lib/helpers.tsx`) load from `/api/helpers` and refetch
  when a helper entity changes on `/ws`:
  - `dinner_tonight` / `family_note` show as header chips, hidden when unset,
    empty, `unknown` or `unavailable` (the BFF sends `null`).
  - `night_dim` on → a static 55% black overlay (no filters) and the
    `.night-dim` class on `<html>`. The rail's moon button calls
    `input_boolean.toggle`.
  - `kiosk_screensaver` on → full-screen dim clock (drifts once a minute
    against burn-in). A tap dismisses it locally until the helper turns on again.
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
    - Tapping a tab switches locally and writes the tab's option (3D is local
      only). For 5 s after the latest write, values equal to an option we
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
  by the Home card and Controls view), `ha-controls`, `home-info`.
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
defaultView: home                  # home | calendar | chores | cameras | controls | floorplan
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
climate:           [ { entity_id: climate.main_floor } ]   # or a single entity: climate.main_floor
telemetry_sensors: [ { entity_id: sensor.outdoor_temperature, label: Outside } ]
safety_sensors:    [ { entity_id: binary_sensor.smoke_detector, label: Smoke } ]
persons:           [ { entity_id: person.parent_1, label: Parent 1 } ]   # label optional: first word of friendly_name

homeInfo: []                       # optional extra status tiles, any domain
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
  | `climate` | `set_temperature`, `set_hvac_mode` | `temperature`, `target_temp_low/high`, `hvac_mode` |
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
- **To-do toggles** only work on configured `todo.*` lists. **Camera
  snapshots** only work for configured cameras.
- **`/ws`** accepts nothing from browsers except `ping` (there is no service
  path over the socket) and forwards only configured entities' `state_changed` events: every
  category above plus the helper entities (and, with `calendars_auto`, the
  discovered non-excluded `calendar.*` entities, which are read-only).
- **Direct port 8099** has no authentication by design, because the kiosk can't
  log in to HA. Keep it on a trusted LAN, or disable it and use ingress.
- Public repo hygiene: no tokens, private IPs, MAC addresses or personal
  names in tracked files (CI runs an IP/MAC grep).

## v2: 3D floor plan

The `FloorplanView` slot is reserved. Plan:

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
