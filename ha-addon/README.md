# Skylight Dashboard: Home Assistant add-on

Runs the dashboard BFF and web UI inside Home Assistant. It talks to HA through
the Supervisor proxy (`http://supervisor/core`) using the injected
`SUPERVISOR_TOKEN`, so you never need to create a long-lived token.

## Install

1. In Home Assistant go to **Settings → Add-ons → Add-on Store → ⋮ → Repositories**.
2. Add `https://github.com/<owner>/<repo>` (your fork's URL).
3. Find **Skylight Dashboard** in the store, then click **Install**.
4. Open the **Configuration** tab, set your entities (see below), then **Start**.
5. Click **Open Web UI** (served through ingress) or add it to the sidebar.

> **Image build note.** Supervisor builds add-ons using only the add-on folder
> as the Docker context, but this Dockerfile needs the whole monorepo. Before
> installing from a repository, publish images with
> `.github/workflows/addon-image.yml` (run it manually or push a `v*` tag),
> then uncomment the `image:` line in `config.yaml` and point it at your
> registry. For a quick local test you can also run
> `docker build -f ha-addon/Dockerfile .` from the repo root.

## Configuration

Every option maps 1:1 onto the [HA entity contract](../docs/architecture.md#ha-entity-contract).
Use your own entity ids. The defaults are generic placeholders.

The full option set (every category, with generic placeholders) is in
[`config.yaml`](config.yaml) under `options:` and mirrors
[`config.example.yaml`](../config.example.yaml). In short:

```yaml
title: Family Dashboard
perfMode: false          # true disables backdrop blur (slow GPUs)
defaultView: home        # home | calendar | chores | cameras | photos | controls | floorplan
weather:
  entity_id: weather.home_nws
  forecast: twice_daily  # twice_daily (default) | daily | hourly
calendarDays: 7
calendar_idle_reset_minutes: 5   # Calendar tab returns to today after 5 idle minutes (0 = off)
calendars_auto: false    # true: show every calendar.* entity in HA
calendars_exclude: []    # calendar.* ids to hide in auto mode
calendars:
  - entity_id: calendar.family
    label: Family
    color: "#7c9cff"
todos:
  - entity_id: todo.kid_1_daily
    label: Kid 1
    person: Kid 1
scenes:
  - entity_id: scene.good_morning
helpers:                 # each optional; clear a field to disable it
  night_dim: input_boolean.skylight_night_dim
  kiosk_screensaver: input_boolean.skylight_kiosk_screensaver
  dinner_tonight: input_text.skylight_dinner_tonight
  family_note: input_text.skylight_family_note
  active_view: input_select.skylight_active_view
covers: [{ entity_id: cover.garage_door }]
locks: [{ entity_id: lock.front_door }]
locks_controls: true     # lock/unlock from the tablet; unlock asks first (false = display only)
obstruction_sensors: [{ entity_id: binary_sensor.garage_door_obstruction }]
cameras:
  - id: front_door
    entity_id: camera.front_door
    label: Front Door
lights: [{ entity_id: light.living_room }]
fans: [{ entity_id: fan.bedroom }]
media_players: [{ entity_id: media_player.living_room }]
climate: [{ entity_id: climate.main_floor }]   # Controls tab (unchanged)
climate_card:                    # Home view Climate Control card (empty = no card), see below
  thermostat_entity: ""
  thermostat_label: ""
  sensors: []
climate_controls: true           # false = Climate card is status only
telemetry_sensors: [{ entity_id: sensor.outdoor_temperature }]
safety_sensors: [{ entity_id: binary_sensor.smoke_detector }]
persons: [{ entity_id: person.parent_1 }]
homeInfo: []
home_info_title: Security        # title of the Home view's status card (empty = Security)
printers: []                     # Print Farm card, see below
screensaver_album_url: ""        # public iCloud shared album link (empty = no photos)
screensaver_idle_minutes: 5      # 0 = only via the helper / Play slideshow
screensaver_interval_seconds: 15
screensaver_quiet_start: "22:00"
screensaver_quiet_end: "06:00"
screensaver_quiet_mode: clock    # clock | dim | off
house3d_path: ""                 # 3D tab model, e.g. /share/skylight/house.html (empty = none)
house3d_lights_entity: ""        # entity that drives the model's Lights toggle (empty = none)
screens: []                      # wall tablets for the Settings tab + schedule (see "Settings tab" below)
package_entity: ""               # input_boolean.* preferred; also switch.* / binary_sensor.* / event.* (empty = none)
package_alert_hours: 0
package_event_types: []
```

**Home view.** Weather sits top left with the **Security** card under it
(garage doors, locks and a Safety summary; rename it with
`home_info_title`). The calendar is in the middle. On the right: a compact
**To-do** card with one button per list (label + open count; a tap opens the
Chores tab with that list selected), the **Climate Control** card (only when
`climate_card` is set) and the **Print Farm** card. Scenes, lights and the
`climate` list are on the **Controls** tab.

**Climate Control card (0.1.11).** Separate from `climate` (which keeps its
shape and feeds the Controls tab):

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

The thermostat shows its current temperature (and humidity, if reported),
the setpoint with - / + (steps by `target_temp_step`, else 1, clamped to
`min_temp` / `max_temp`, taps within about a second are sent as one call),
mode chips from `hvac_modes`, the current action (heating / cooling / idle)
and the current preset as a small label (e.g. "Home", "Going to sleep"). Heat
and cool use one setpoint, `heat_cool` two (low / high), off none, always by
the current mode. If the thermostat runs its own schedule it may change the
setpoint again later; the card shows what Home Assistant reports. The unit comes from your HA unit system (°F or °C).
You can enter entity ids that don't exist yet: the card shows **Thermostat
not connected yet** and **Not connected** for sensors, and fills in by itself
once they are paired. Entities that exist but are unavailable show
**Thermostat offline** / **Offline**. Leave `thermostat_entity` empty and
`sensors: []` to hide the card. Only the configured thermostat can be
controlled, and only its temperature and mode.

**Weather.** NWS weather entities only provide `twice_daily` (day + night)
and `hourly` forecasts, which is why `twice_daily` is the default. If the
entity doesn't support the configured type, the add-on tries the others
(twice_daily → daily → hourly) automatically. The Calendar tab merges
day/night periods into one high/low per date in your HA time zone.

**Calendars.** With `calendars_auto: true` every `calendar.*` entity is
shown, labeled by its friendly name and colored from a fixed palette.
Calendars you add to HA later appear on the next calendar refresh, no
add-on restart needed. Use `calendars_exclude` to hide some. Anything listed
under `calendars` is always shown, even if it's also excluded, and its
`label`/`color` take precedence.

**Calendar tab.** A toolbar across the top has a **Week ▾** picker (Day /
Week / Month), **Filter** (hide or show calendars; a badge shows how many are
hidden), and **<  Today  >** to move by a day, week or month. Tap a day in
the Week or Month view to open it in Day view, which lists times, locations
and notes. The picked view is remembered on the screen. After
`calendar_idle_reset_minutes` (default 5) without a touch the calendar jumps
back to today and closes any open menu; set it to `0` to turn that off.

**Who's home.** The people under `persons` appear in the title bar on every
tab: their Home Assistant picture (or initials), a short name and where they
are. A green ring means home; otherwise the avatar is dimmed and shows
"Away" or the zone name (for example "Work"). Without a `label`, the first
word of the person's name in HA is used. Pictures are fetched by the add-on,
so the tablet never needs a Home Assistant login.

**Print Farm.** A status-only card with one row per 3D printer: a chip
(Printing, Preparing, Paused, Finished, Idle, Error or Offline) and, while a
job is on the printer, a progress bar, the time left with the finish time
("1h 23m left · 6:23 PM") and the job name. Idle and offline printers get a
compact one-line row. Every entity is optional; the names below are what
the ha-bambulab integration
creates:

```yaml
printers:
  - label: Printer 1
    status_entity: sensor.printer_1_print_status      # idle, prepare, running, pause, finish, failed, offline, …
    progress_entity: sensor.printer_1_print_progress  # percent
    remaining_entity: sensor.printer_1_remaining_time # minutes (or an end timestamp)
    task_entity: sensor.printer_1_task_name
    online_entity: binary_sensor.printer_1_online     # off = Offline
    error_entity: binary_sensor.printer_1_print_error # on = Error
    image_entity: image.printer_1_cover_image         # optional thumbnail (image.* or camera.*)
```

The card updates live. A remaining time of 0 (what ha-bambulab reports when
idle) is never shown. Printer entities are display-only: the add-on never
calls services on them. Without printers the card says "No printers
configured".

**Locks.** Locks show on the Security card next to the garage doors as Locked
(green), Unlocked (amber), Jammed (red) or Unavailable (dimmed). With
`locks_controls: true` (the default) tap a lock tile to lock it. Unlocking
always asks first ("Unlock Front Door?") and cancels itself after about 10
seconds; the same applies on the Controls tab. Jammed or unavailable locks
can't be tapped. The dashboard has no login on the direct port, so set
`locks_controls: false` if anyone on your network shouldn't be able to unlock
your doors: the tiles become display-only and the add-on refuses lock and
unlock requests.

**Photo screensaver.** In the Photos app on your iPhone, open a shared
album, tap the people icon and turn on **Public Website** (or copy the
album's share link). Paste the link into `screensaver_album_url`; both
`https://www.icloud.com/sharedalbum/#<token>` and
`https://photos.icloud.com/shared/album/<token>` work. Anyone with that link
can see the album, so only use one you're comfortable sharing that way. The
add-on reads the album itself (every 30 minutes), resizes the photos and
caches them in `/data/screensaver-cache`; the link never reaches the tablet.
If the link isn't a shared album link, the log says so and photos stay off.

- After `screensaver_idle_minutes` (default 5) without a touch: a slideshow
  in random order, `screensaver_interval_seconds` (default 15) per photo, with
  the weather (with today's high/low), the time and the date in the
  bottom-left corner. Set it to `0` to start the
  screensaver only from the helper or the Photos tab. The Calendar tab's
  `calendar_idle_reset_minutes` keeps working on its own.
- Any tap dismisses it; the tap does not press the button underneath.
- Quiet hours (`screensaver_quiet_start` – `screensaver_quiet_end`, default
  22:00–06:00, across midnight is fine): `clock` shows only a dimmed clock,
  `dim` shows dimmed photos, `off` changes nothing.
- The `kiosk_screensaver` helper: turning it on starts the screensaver
  (photos, or the clock during quiet hours or without photos); a tap hides
  it until the helper turns on again. Turning it off stops the screensaver,
  even one that started on its own, and the idle countdown starts over.
- No album: the idle screensaver stays off, the helper shows a clock and the
  Photos tab explains how to connect one. Album unreachable: the last photos
  stay; if there never were any, the clock is shown.

**Photos tab.** Between Cameras and Controls. A grid of all album photos
(thumbnails load as you scroll). Tap one for full screen; swipe or use the
arrows, ✕ to close. **Play slideshow** starts the screensaver now. Browsing
counts as activity, so the screensaver waits until nobody has touched the
screen for `screensaver_idle_minutes`.

**3D tab.** Shows your own 3D house model: a single, self-contained HTML
page that uses [three.js](https://threejs.org/) (for example a model you
built or generated with an import map, `OrbitControls` and room labels).

1. Copy the file to the Home Assistant host, either into the **share**
   folder, e.g. `/share/skylight/house.html`, or into the config folder,
   e.g. `/config/www/house.html` (the add-on sees the config folder as
   `/homeassistant`; both `/config/...` and `/homeassistant/...` work). The
   add-on mounts both folders read-only.
2. Set `house3d_path` to that absolute path and restart the add-on.

Rules: the path must end in `.html` or `.htm`, must not contain `..`, and
must stay inside `/share` or the config folder (symlinks pointing elsewhere
are refused). The tab says **No house model configured** while the option
is empty and **House model file not found** if the file is missing.

The tablets are offline-friendly: three.js loaded from jsDelivr, unpkg,
esm.sh or Skypack (import map or inline module) is replaced by a copy
bundled with the add-on (0.160.0, so pin your model to `three@0.160.0` for
best results), Google Fonts links are dropped in favour of the tablet's own
sans-serif font, and CSS `light-dark()` is rewritten for the tablets'
older browsers. Images, textures or glTF files next to the HTML file are
served too: reference them relatively in HTML/CSS (`floor.png`), or as
`assets/<file>` from JavaScript loaders. Only common model, image, font,
media, `.js`, `.css` and `.json` files are served, never hidden files.

Rendering pauses while the screensaver shows and when you switch to another
tab (the model is unloaded, freeing GPU memory). Orbiting and zooming the
model count as activity, so the screensaver waits while someone is using it.
Tablets without WebGL2 show "3D not supported on this device" instead.

**3D lights.** Set `house3d_lights_entity` to any on/off entity (for example
`light.living_room` or an `input_boolean`) to mirror it onto your model's
Lights toggle. The model needs a button with `id="lit"` (or a
`data-lights-toggle` attribute) whose `aria-pressed` is `"true"` when its
lights are on; the dashboard clicks it until it matches the entity. Other
states (unknown, unavailable) leave the model alone. The entity is
read-only here: the 3D tab never switches your real lights.

The `active_view` input_select should have exactly the options `Home`,
`Calendar`, `Chores`, `Cameras`, `Controls`. Photos, 3D and Settings are
local to the tablet and are never written to the helper.

Only the entities listed here are ever shown, streamed over `/ws`, or
controllable through the dashboard (see [Security](../docs/architecture.md#security)).

## Settings tab, screens and schedule (0.1.10)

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

## Package detected pill (0.1.10)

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

### Example Home Assistant automations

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

### Secondary mode: event entities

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

## Ingress and direct access

- **Ingress** (`Open Web UI`, sidebar panel): served under
  `/api/hassio_ingress/<token>/`. The UI uses relative URLs for assets, API and
  WebSocket, so it works under that prefix. Requires an HA login.
- **Direct port 8099**: lets the wall tablet load
  `http://homeassistant.local:8099/` full-screen without an HA login. Anyone on
  your LAN who can reach that port can see the dashboard and use its
  allowlisted controls. Clear the port in the add-on **Network** settings if
  you don't need it.

## Troubleshooting

- The header shows **Demo data**: the add-on couldn't find `SUPERVISOR_TOKEN`.
  Make sure `homeassistant_api: true` is in place (it is by default) and restart.
- Calendar or to-do cards show **Offline**: check the add-on log. A
  misspelled entity id makes HA return 404 for that entity.
- Settings says **Not connected to this tablet yet**: that screen has no
  `brightness_service` / `screen_on_service` / `screen_off_service`, or the
  strings are invalid (the log shows `[config] screens[...]`). Scheduled and
  test actions are logged as `[screens] <id>: <action>`.
- After an HA Core restart the dashboard reconnects on its own, retrying every
  1–8 s. The log shows `[ha] disconnected; reconnecting in …ms` followed by
  `[ha] connected`.

### Reading the add-on log

The add-on log is **plain text**, not JSON. That's why requesting it through
the HA WebSocket API (a `supervisor/api` message for `/addons/<slug>/logs`)
fails: that path expects a JSON response from the Supervisor. Use one of these:

- **UI:** Settings → Add-ons → Skylight Dashboard → **Log** tab.
- **SSH / Terminal add-on:** `ha addons logs <slug>`. The slug is shown in the
  add-on's URL and info panel; for a repository add-on it is prefixed with a
  short repository hash, like `<hash>_skylight_dashboard`.
- **From inside an add-on container** (Supervisor REST API, plain-text
  response):

  ```sh
  curl -sSL -H "Authorization: Bearer ${SUPERVISOR_TOKEN}" \
    http://supervisor/addons/self/logs
  ```

  Read the body as text (for example `await res.text()`, not `res.json()`).
  Use `addons/<slug>/logs` to read another add-on's log; that needs the
  add-on to have Supervisor API access (`hassio_api`) with a sufficient role.
