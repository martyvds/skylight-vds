# Skylight Dashboard

A dark, glassmorphism family dashboard that runs full-screen on a repurposed
**Skylight Calendar 15"** (Android 12, WebView 95, 1280×720 CSS viewport).
It shows calendars, per-person to-do lists, weather, home controls, door and lock
status and camera snapshots, all sourced from **Home Assistant**, plus a photo
screensaver and Photos tab fed by a public iCloud shared album.

- **v1:** card layout (this release)
- **3D tab:** your own three.js house model (`house3d_path`), served offline with pause/resume; one HA entity can drive the model's Lights toggle (`house3d_lights_entity`); live room states are planned (see [docs/architecture.md](docs/architecture.md#3d-house-tab-017))
- **Home view:** Weather + Security (left), calendar (middle), To-do list buttons + Climate Control + Print Farm (right); scenes, lights and the `climate` list are on the Controls tab

```
apps/web      React 19 + TypeScript + Vite 6 + Tailwind CSS v3 (chrome95 build)
apps/server   Node + TypeScript BFF (Express + ws) → Home Assistant REST/WebSocket
ha-addon/     Home Assistant add-on (ingress)
kiosk/        Skylight tablet kiosk setup notes
docs/         Architecture, HA entity contract, Chrome 95 rules, security
```

## Quick start (demo mode, no Home Assistant needed)

Requires Node 20+ (22 recommended).

```sh
npm install
npm run dev
```

Open http://localhost:5173. Without HA credentials the BFF serves generic
demo data and the header shows a **Demo data** badge. Everything is
interactive: to-dos toggle, lights switch.

Production-style, single process:

```sh
npm run build
npm start            # http://localhost:8099
```

## Connect to Home Assistant (standalone)

1. In HA: **Profile → Security → Long-lived access tokens → Create token**.
2. Configure:

   ```sh
   cp config.example.yaml config.local.yaml   # edit entity ids
   cp .env.example .env                       # git-ignored
   # .env
   HA_URL=http://homeassistant.local:8123
   HA_TOKEN=<long-lived-access-token>
   ```

3. Run it with Node (`set -a; . ./.env; set +a; npm run dev`) or Docker:

   ```sh
   docker compose up --build    # http://<host>:8099
   ```

## Home Assistant add-on

Add `https://github.com/<owner>/<repo>` as an add-on repository, install
**Skylight Dashboard**, set your entities in the add-on configuration, then start
it. The add-on authenticates automatically through the Supervisor. See
[ha-addon/README.md](ha-addon/README.md) for details, including ingress
vs. the direct kiosk port.

## Configuration

See [config.example.yaml](config.example.yaml) and the
[HA entity contract](docs/architecture.md#ha-entity-contract). Highlights:

List items use `entity_id` (the legacy `entity` key still works as an alias).

| Key | Purpose |
|---|---|
| `title`, `defaultView` | Header title, initial tab (`home` / `calendar` / `chores` / `cameras` / `photos` / `controls` / `floorplan`) |
| `perfMode` | Disable backdrop blur on slow GPUs (also `?perf=1`) |
| `weather.entity_id` | one `weather.*` entity + `forecast: twice_daily\|daily\|hourly` (default `twice_daily`, falls back to what the entity supports) |
| `calendars`, `calendarDays` | `calendar.*` with `label` + `color`, look-ahead window (Home card) |
| `calendar_idle_reset_minutes` | Calendar tab: minutes without a touch before the date jumps back to today, keeping the Day/Week/Month choice (default 5, `0` = off) |
| `calendars_auto`, `calendars_exclude` | also show every other `calendar.*` in HA (default off), minus excludes; explicit `calendars` always win |
| `todos` | `todo.*` with `label` and optional `person`. Home shows one button per list (label + open count); a tap opens the Chores tab with that list selected |
| `scenes` | `scene.*` buttons |
| `helpers` | optional `night_dim`, `kiosk_screensaver` (`input_boolean`), `dinner_tonight`, `family_note` (`input_text`), `active_view` (`input_select`) |
| `covers`, `locks`, `obstruction_sensors` | garage doors, locks, garage obstruction `binary_sensor.*` (lock tiles sit next to the garage tiles on the Security card) |
| `locks_controls` | lock / unlock from the tablet (default `true`). Locking is one tap; unlocking asks for confirmation first. `false` = lock tiles are display-only and the BFF rejects `lock.lock` / `lock.unlock` |
| `cameras` | `{ id, entity_id, label }` snapshots at `/api/cameras/<id>` |
| `lights`, `fans`, `media_players`, `climate` | controls (Controls tab). `climate` is unchanged and independent of `climate_card` |
| `climate_card` | Home view **Climate Control** card: `{ thermostat_entity?, thermostat_label? (default Thermostat), sensors: [{ entity_id, label?, humidity_entity? }] }` (up to 6 `sensor.*`). Unset or empty = no card. See below |
| `climate_controls` | Climate card setpoint / mode buttons (default `true`); `false` = status only and the BFF refuses `POST /api/climate` |
| `telemetry_sensors`, `safety_sensors` | `sensor.*` values, smoke/CO/leak `binary_sensor.*` |
| `persons` | `person.*` presence in the title bar on every view: avatar (the person's HA picture, proxied by the BFF, else initials), short name (`label`, else the first word of the friendly name) and Home / Away / zone |
| `homeInfo` | optional extra status tiles (any domain) |
| `home_info_title` | title of the Home view's status card (garage doors, locks, safety; default `Security`, empty = `Security`) |
| `printers` | Print Farm card (Home view, bottom right; status only): `{ label, status_entity?, progress_entity?, remaining_entity?, task_entity?, online_entity?, error_entity?, image_entity? }` per printer (`sensor.*`, `binary_sensor.*` for online/error, `image.*`/`camera.*` thumbnail). Names follow ha-bambulab. Read-only: streamed over `/ws`, never callable (default `[]`) |
| `screensaver_album_url` | public iCloud shared album link, `https://www.icloud.com/sharedalbum/#<token>` or `https://photos.icloud.com/shared/album/<token>` (default empty = no photos). Never sent to the browser |
| `screensaver_idle_minutes` | minutes without input before the photo screensaver starts (default 5, `0` = only via the helper / Play slideshow). Independent of `calendar_idle_reset_minutes` |
| `screensaver_interval_seconds` | seconds per photo (default 15) |
| `screensaver_quiet_start`, `screensaver_quiet_end`, `screensaver_quiet_mode` | quiet hours (default 22:00–06:00, may wrap midnight): `clock` = dimmed clock only (default), `dim` = dimmed photos, `off` |
| `house3d_path` | 3D tab: absolute path of a self-contained three.js HTML model inside `/share` or the HA config folder (`/homeassistant`, `/config`), e.g. `/share/skylight/house.html` (default empty). Never sent to the browser |
| `screens` | wall tablets for the Settings tab and the server-side schedule: `{ id, label, brightness_service?, brightness_key? (default value), brightness_max? (default 100), default_brightness?, screen_on_service?, screen_off_service?, status_entity? }` (default `[]`; a `default` screen always exists). See below |
| `default_brightness` | brightness 0-100 used when a screen has no saved brightness (default 100); each screen can override it with its own `default_brightness` |
| `package_entity`, `package_alert_hours`, `package_event_types` | Package detected pill: preferably a persistent `input_boolean.*` helper (also `switch.*` or `binary_sensor.*`); secondary mode `event.*`, with hours a detection stays shown (default 0 = until tapped) and allowed `event_type` values (default `[]` = any) |
| `house3d_lights_entity` | 3D tab: any on/off entity mirrored onto the model's Lights toggle (`#lit` or `[data-lights-toggle]`, state in `aria-pressed`). Read-only (default empty) |

Environment: `HA_URL`, `HA_TOKEN`, `CONFIG_PATH`, `PORT` (8099), `WEB_DIST`,
`PERF_MODE`, `DEMO=1`, `LOCKS_CONTROLS` (overrides `locks_controls`),
`CLIMATE_CONTROLS` (overrides `climate_controls`), `DEMO_CLIMATE` (demo mode
only: `none` = no Climate card, `missing` = nothing paired yet, `sensors` = no
thermostat in HA, `offline` = thermostat and one sensor unavailable),
`SCREENSAVER_ALBUM_URL` (overrides `screensaver_album_url`),
`HOUSE3D_PATH` (overrides `house3d_path`), `HOUSE3D_ALLOWED_ROOTS`
(comma-separated, default `/share,/homeassistant,/config`),
`HOUSE3D_DISABLE_DEMO=1` (no stand-in model in demo mode),
`SCREENSAVER_CACHE_DIR` (resized photo cache; default `/data/screensaver-cache`
in the add-on, else the OS temp dir), `SETTINGS_PATH` (Settings tab store;
default `/data/settings.json` in the add-on, else the OS temp dir), `TZ`
(schedule time zone when HA doesn't report one).

### Photo screensaver and Photos tab

After `screensaver_idle_minutes` without a touch, the tablet shows a shuffled
slideshow of the album with a small clock and the current weather. A tap
dismisses it without pressing whatever is underneath. The
`kiosk_screensaver` helper starts it too (and stops it when turned off), and
the **Photos** tab has a thumbnail grid, a full-screen viewer and **Play
slideshow**. Without an album the idle screensaver is off, the helper shows a
clock, and demo mode uses generated placeholder images. Details:
[docs/architecture.md](docs/architecture.md#photo-screensaver).

### Climate Control card (0.1.11)

The Home view's right column shows a **Climate Control** card between the
To-do buttons and Print Farm when `climate_card` is set. It is separate from
the `climate` list (Controls tab), which keeps its shape.

```yaml
climate_card:
  thermostat_entity: climate.home     # optional
  thermostat_label: Thermostat        # optional
  sensors:                            # list, up to 6
    - entity_id: sensor.bedroom_1_temperature
      label: Bedroom 1
      humidity_entity: sensor.bedroom_1_humidity   # optional
climate_controls: true                # bool, default true; false = status-only
```

- **Thermostat.** Large current temperature (`current_temperature`) with
  `current_humidity` next to it when reported, the setpoint with **-** / **+**
  (steps by `target_temp_step`, else 1, clamped to `min_temp` / `max_temp`;
  taps within about 1 s are sent as one `climate.set_temperature`; the new
  value shows at once and rolls back if the call fails), mode chips from
  `hvac_modes` (`climate.set_hvac_mode`), the current `hvac_action` (Heating
  / Cooling / Idle) in small text and the current preset (`preset_mode`) as
  a small read-only label (`none` is hidden, `going_to_sleep` shows as "Going
  to sleep"; there is no preset control).
- **Steppers follow the current mode.** `heat` and `cool` always use the
  single `temperature`; `heat_cool` always uses two steppers (Heat / Cool)
  for `target_temp_low` / `target_temp_high`, which are sent together with
  low at least 2 °F (1 °C) below high; `off` shows no setpoint. Values of the other kind
  that a thermostat keeps around (e.g. stale low / high in heat) are ignored.
  The BFF rejects a setpoint type that doesn't match the current mode.
  Setpoint buttons pause while a mode change is in flight. All buttons are at
  least 44 px.
- **Thermostat schedules.** Thermostats that run their own schedule (e.g.
  many Matter thermostats) may override a setpoint at the next schedule step.
  After a call, the card shows whatever HA reports next.
- **Units.** From HA's core config (`unit_system.temperature`), else the
  thermostat's `temperature_unit`, else the first sensor's
  `unit_of_measurement`, else a guess from the values, else °C.
- **Sensors.** A 2-column grid: label, temperature, optional humidity.
- **Not paired yet?** Configure the planned entity ids now. Until they exist
  in HA the card shows **Thermostat not connected yet** and each sensor a dim
  **—** with **Not connected**; it lights up by itself once they appear (no
  restart). An entity that exists but is `unavailable` / `unknown` shows
  **Thermostat offline** (no controls) or **Offline** for a sensor.
- Sensors only (no `thermostat_entity`) shows just the grid. With
  `climate_card` unset or empty the card is not rendered and Print Farm takes
  the space.
- **Security.** Calls go to a dedicated `POST /api/climate`, only for the
  configured `thermostat_entity`, only `climate.set_temperature` (either
  `temperature`, or `target_temp_low` + `target_temp_high`) and
  `climate.set_hvac_mode` (a mode from `hvac_modes`), with finite numbers in
  range and no extra fields. The thermostat is not callable through the
  generic `/api/ha/service` proxy (unless it is also in `climate`).

### Settings tab, screens and schedule (0.1.10)

The **Settings** tab (gear icon, last in the rail, above Dim) edits settings
**per screen**: screen brightness (applied live), screensaver photo interval
and idle minutes (they override `screensaver_interval_seconds` /
`screensaver_idle_minutes` for that screen, with **Reset to default**, and
apply live over the WebSocket), a night **dim level** with dim start / end
(default: the screensaver quiet hours), and a nightly **screen off** / morning
**screen on** time, each with its own toggle. Settings is local to the tablet
and is never written to the `active_view` helper.

List your tablets in `screens`. Each kiosk opens the dashboard with
`?screen=<id>` in its start URL, for example
`http://homeassistant.local:8099/?screen=kitchen`. The id is saved in the
browser's localStorage (`skylight-dashboard:screen`), so later reloads
without the parameter keep it. Without a parameter or saved id the screen is
`default`. An id that is not in `screens` also falls back to `default`,
which always exists even if you don't list it.

```yaml
screens:
  - id: kitchen
    label: Kitchen
    brightness_service: rest_command.kitchen_brightness
    brightness_key: value          # FreeKiosk rest_commands use "value", NOT "brightness"
    brightness_max: 100            # the 0-100 slider is scaled to 0..brightness_max
    screen_on_service: rest_command.kitchen_screen_on
    screen_off_service: rest_command.kitchen_screen_off
    status_entity: sensor.kitchen_tablet_brightness   # optional, shown read-only
  - id: hallway
    label: Hallway
    brightness_service: rest_command.hallway_brightness
    brightness_key: value
    screen_on_service: rest_command.hallway_screen_on
    screen_off_service: rest_command.hallway_screen_off
```

- **Services.** `button.<x>` is pressed, `switch.<x>` is turned on,
  `number.<x>` gets `set_value` with `{ entity_id, value }`, and anything else
  is called as `domain.service` (e.g. a `rest_command`) with
  `{ <brightness_key>: <scaled value> }` for brightness and no data for
  on / off. Strings must match `^[a-z_]+\.[a-z0-9_]+$`; invalid ones are
  logged at startup and treated as not configured. Only the add-on server calls
  them, through the Home Assistant API (`/core/api/services/<domain>/<service>`
  under the Supervisor). The browser only learns *whether* each service exists.
- **API keys.** Kiosk API keys (e.g. FreeKiosk's) belong in the HA
  `rest_command` definitions (or `secrets.yaml`), never in the add-on options
  or the browser.
- **No services?** That screen's hardware controls are disabled and Settings
  says **Not connected to this tablet yet**. Screensaver timing still works.
- **Brightness** turns off the tablet's auto-brightness. That is expected.
  The effective brightness is the brightness saved in Settings for that screen,
  otherwise the screen's own `default_brightness`, otherwise the add-on's global
  `default_brightness` (default 100). The Settings slider shows this effective
  value; moving it saves a value for the screen.
- **Tablet status** reads the optional `status_entity` attributes
  `screen_brightness` (0-100), `screen_on` and `screensaver_active`, and shows the
  live reading in Settings. A light's `brightness` attribute and brightness
  sensors are still supported as a fallback.
- **Morning on** calls `screen_on_service`, then sets the effective brightness
  (or the dim level when inside the dim window). When the dim window ends, the
  effective brightness is restored. **Night off** calls `screen_off_service`.
  The **Screen off for 10s, then on** test uses the same effective brightness.
- **Schedule.** The add-on runs the schedule itself, so it works with no
  browser open. It checks every minute in the Home Assistant time zone (else
  `TZ`, else the system zone). Windows may cross midnight (e.g. off 23:00, on
  06:30). Fired minutes are saved, so a restart within the same minute does
  not fire again. On startup each screen is brought to the state the schedule
  implies: inside the off window it is turned off. Outside it, the screen is
  turned on only when `screen_on` is explicitly `false` and morning-on is enabled.
  Outside that case power is left alone, and brightness is sent only when the
  device reports a brightness different from the desired one (saved brightness
  wins). The log records each screen's startup decision.
  **Off wins:** if screen-off and dimming fall in the same minute, or a dim edge
  falls while the screen is scheduled off, no brightness is sent, because
  setting a brightness can light the screen again. Dimming runs only when a dim
  level is set. The **Dim** button in the rail still toggles the `night_dim`
  helper overlay exactly as before.
- **Persistence.** Settings, the scheduler's last-fired markers and the
  package pill markers are saved in `/data/settings.json` (`SETTINGS_PATH`
  overrides it; when `/data` isn't writable the OS temp dir is used). Writes
  are atomic (temp file, fsync, rename). A corrupt file is logged and replaced
  by defaults.

### Package detected pill (0.1.10)

Set `package_entity` to show a gently pulsing red **Package detected** pill in
the header (static with reduced motion or perf mode), also on the
screensaver. The recommended setup is a persistent Home Assistant
`input_boolean` helper: Home Assistant owns the state, and the dashboard
follows it.

```yaml
package_entity: input_boolean.package_waiting   # or switch.*, binary_sensor.*, or event.*
```

- **`input_boolean.*` / `switch.*`**: the pill shows while the entity is `on` and
  hides when it is `off`, for example when an automation clears it after the
  package is picked up. Tapping the pill calls `input_boolean.turn_off` (or
  `switch.turn_off`) through the dashboard server; the pill hides on every
  screen once the state goes `off`. If Home Assistant fails, the pill stays.
  `package_alert_hours` and `package_event_types` do not affect these entities.
- **`binary_sensor.*`**: the pill shows while it is `on`. Tapping dismisses it
  locally on the dashboard until the sensor's state changes again; nothing is
  written to Home Assistant.
- `unknown` / `unavailable` / invalid states never show the pill.

#### Example Home Assistant automations

Create a toggle helper named Package waiting
(`input_boolean.package_waiting`), or define `input_boolean` in
configuration. Add these two automations to `automations.yaml`, replacing
the entity names with your own. The first turns the flag on when a package is
detected; the second clears it when the front door is unlocked.

```yaml
- alias: Package detected
  triggers:
    - trigger: state
      entity_id: event.front_door_package
  conditions:
    - condition: template
      value_template: "{{ trigger.to_state is not none and trigger.to_state.attributes.get('event_type') == 'detected' }}"
  actions:
    - action: input_boolean.turn_on
      target:
        entity_id: input_boolean.package_waiting

- alias: Package picked up
  triggers:
    - trigger: state
      entity_id: lock.front_door
      to: unlocked
  actions:
    - action: input_boolean.turn_off
      target:
        entity_id: input_boolean.package_waiting
```

Adjust the event type if your package sensor reports a different one.

#### Secondary mode: event entities

Instead of a helper, `package_entity` can point directly at an `event.*` entity,
whose state is the time of the last detection (it never clears by itself).

```yaml
package_entity: event.front_door_package
package_alert_hours: 0                     # 0 = until tapped; 1-168 expires after that many hours
package_event_types: [detected]            # event.* only; [] = any event_type
```

In this mode the pill shows while that time is valid and newer than the last
dismissal or expiry. `package_alert_hours` defaults to 0, meaning it stays until
tapped; a positive number hides it after that many hours. Tapping dismisses it
locally on every screen. When `package_event_types` is set, the `event_type`
attribute must be listed. Dismissals and expiries are persisted, so reloads
never re-flash an old detection.

## Kiosk

See [kiosk/README.md](kiosk/README.md) for Fully Kiosk / FreeKiosk setup, the
Android 12 Wi-Fi ownership gotcha, and how to reversibly disable the stock apps.

## Development

```sh
npm run typecheck
npm test
npm run build
```

CI (`.github/workflows/ci.yml`) runs all three on Node 22. Contributor rules,
including Chrome 95 constraints and public-repo privacy, are in [CLAUDE.md](CLAUDE.md).

## License

MIT
