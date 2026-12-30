# Changelog

## 0.1.12

- **Startup no longer wakes a screen that is already on.** Outside the night
  window, the add-on turns a screen on at startup only when its `status_entity`
  reports `screen_on: false` and morning-on is enabled. Brightness is sent only
  when the reported brightness differs. Each decision is logged.
- **Default brightness.** New add-on option `default_brightness` (0-100,
  default 100) and an optional `default_brightness` per screen. The brightness
  saved in Settings always wins. Morning-on and the end of dimming apply the
  effective brightness.
- **Settings** read `screen_brightness`, `screen_on` and `screensaver_active`
  from `status_entity`. The slider shows the saved or effective default
  brightness; Tablet status shows the live reading.
- **Climate Control** keeps at least 2 °F (1 °C) between the low and high
  setpoints in Auto (heat/cool), and shows Off without a stepper when the
  thermostat is off.

## 0.1.11

### Added

- **Climate Control card** on the Home view (between To-do and Print Farm):
  thermostat with current temperature and humidity, setpoint - / +
  (debounced), low / high steppers in heat/cool mode, mode chips, current
  action and preset label, plus up to 6 room
  temperature sensors with optional humidity. Configure it with the new
  `climate_card` option and turn the buttons off with `climate_controls:
  false`. Planned entities that aren't paired yet show "not connected" and
  light up on their own later. The existing `climate` option is unchanged.

### Changed

- **Home To-do card** shows only the list buttons with their counts; a tap
  opens that list on the Chores tab. Buttons wrap instead of scrolling.
- **Settings:** with no saved brightness the slider starts at the tablet's
  actual brightness (from `status_entity`). Morning screen-on, the screen
  cycle test and the startup check no longer force 100% brightness when none
  is saved.
- The log shows `[scheduler] started (tz=…, screens=N)` at startup.

## 0.1.10

### Added

- **Settings tab** (gear icon, last in the rail). Per screen: brightness,
  screensaver photo interval and idle time (override the add-on options,
  live), night dim level with start / end times, and a nightly screen-off /
  morning screen-on schedule with test buttons. Settings are saved in
  `/data/settings.json`.
- **`screens` option.** List your wall tablets with their brightness and
  screen on/off services (e.g. `rest_command`s that call FreeKiosk; keep the
  kiosk API key in the rest_command, not in the add-on). Each tablet opens
  the dashboard with `?screen=<id>`. The add-on runs the schedule itself, so
  it works with no browser open.
- **Package detected pill.** Set `package_entity`, preferably to a persistent
  `input_boolean.*` helper (or a `switch.*`), to show a pulsing red
  "Package detected" pill while it is on. Tapping turns the helper off.
  `binary_sensor.*` is dismissed locally until its state changes. As a secondary
  mode, `event.*` uses `package_alert_hours` (default 0, until tapped) and
  `package_event_types`.

## 0.1.9

### Fixed

- Photos tab thumbnails that showed a broken-image icon. The add-on now
  retries slow or failing photo downloads, refreshes expired album links,
  and builds a thumbnail from the full photo when needed. Failed tiles retry
  in the background and then fall back to the full-size photo, so they no
  longer show a broken image. The slideshow and the photo viewer skip a
  photo that fails to load.

## 0.1.8

### Fixed

- Photos tab thumbnails no longer depend on a JavaScript visibility observer,
  so they still appear on tablets where that observer reports nothing. A
  thumbnail that fails to load retries once.

## 0.1.7

### Added

- **3D house tab.** Show your own 3D house model (a self-contained three.js
  HTML file) on the 3D tab. Copy it to `/share` (e.g.
  `/share/skylight/house.html`) or your config folder (e.g.
  `/config/www/house.html`) and set the new `house3d_path` option. The add-on
  now maps `share` and the Home Assistant config folder read-only for this.
- Works offline: three.js from a CDN is replaced by a bundled copy
  (0.160.0), Google Fonts are replaced by the tablet's own font, and newer CSS
  (`light-dark()`) and JavaScript features are adapted for the tablets'
  browsers.
- Orbit and zoom with your fingers; tap a room label to highlight it.
  Rendering pauses while the screensaver shows, and using the model keeps
  the screensaver away. Tablets without WebGL2 show a friendly message.
- Without a model the tab explains how to add one. Demo mode shows a simple
  sample house.

- **Print Farm card.** List your 3D printers under the new `printers`
  option (entity names from the ha-bambulab integration) to see each one's
  state, progress, time left with the finish time, and job name on the Home
  view. Status only; idle and offline printers take one compact line.
- **Security card.** The Home view's status card (garage doors, locks,
  safety) is now called **Security** and sits under Weather. Rename it with
  the new `home_info_title` option.
- **3D lights.** Set `house3d_lights_entity` to an on/off entity and your
  3D model's Lights toggle follows it (the model needs a button with
  `id="lit"` and `aria-pressed`).

### Changed

- The Home view no longer has a controls card; scenes, lights and climate
  are on the Controls tab. Print Farm takes the bottom-right slot.

### Coming later

- Rooms that light up from Home Assistant states.

## 0.1.6

### Added

- **Photo screensaver.** Point `screensaver_album_url` at a public iCloud
  shared album link (`https://www.icloud.com/sharedalbum/#…` or
  `https://photos.icloud.com/shared/album/…`). After
  `screensaver_idle_minutes` (default 5) without a touch the screen shows a
  slideshow of the album, a new photo every `screensaver_interval_seconds`
  (default 15) in random order, with the weather (current temperature and
  today's high/low), the time and the date in the bottom-left corner, set in
  a soft rounded serif (Fraunces, bundled, works offline). Landscape photos
  fill the screen edge to edge; portrait and odd-ratio photos are framed by a
  soft, blurred copy of themselves. Any tap ends it, and that tap never presses the button
  underneath. New photos in the album appear within about 30 minutes.
- **Quiet hours.** Between `screensaver_quiet_start` and
  `screensaver_quiet_end` (default 22:00–06:00) the screensaver shows only a
  dimmed clock (`screensaver_quiet_mode: clock`), dimmed photos (`dim`), or
  behaves normally (`off`).
- **Photos tab** (after Cameras): all album photos as a scrollable grid.
  Tap one to view it full screen; swipe or use the arrows to browse, ✕ to
  close. **Play slideshow** starts the screensaver right away. Browsing
  keeps the screensaver away.
- The `kiosk_screensaver` helper now starts the photo screensaver (or the
  clock when there are no photos or it is quiet hours). Turning the helper
  off stops it.

### Notes

- Without an album the idle screensaver stays off and the Photos tab
  explains how to connect one. The helper still shows the clock.
- Photos are resized and cached by the add-on (in `/data`), so the tablet
  only downloads small images. The album link is never sent to the tablet.
- Turn off your kiosk app's own screensaver (see the kiosk notes).

## 0.1.5

### Added

- **Who's home in the title bar**, on every tab: each person's Home
  Assistant picture (or initials), a short name and where they are. A green
  ring and green text mean home; a zone name such as "Work" is shown in
  blue and "Away" in light gray. Names like "Parent 1" are shown in full,
  for up to five people. Without a `label` the first word of the person's name
  is used. Pictures are loaded through the add-on, so the tablet needs no
  Home Assistant login. The row of people on the Home card was removed.
- **Door locks on the Home card**, next to the garage door: Locked,
  Unlocked, Jammed or Unavailable, with clear icons and colors.
- **Lock and unlock from the tablet.** New option `locks_controls` (on by
  default). Tap a lock to lock it. Unlocking always asks first ("Unlock
  Front Door?") and cancels itself after about 10 seconds, on the Home card
  and on the Controls tab. Jammed or unavailable locks can't be tapped. Set
  `locks_controls: false` to make locks display-only; the add-on then
  refuses lock and unlock requests.

### Changed

- The title bar is a little taller, and the dinner and note chips are
  labeled again ("Dinner tonight", "Note") above their text.
- Only locks listed under `locks` can be locked or unlocked from the
  dashboard, and an unlock must come from the confirmation step.
  Refused requests are written to the add-on log.

### Fixed

- The health check reported version 0.1.3. It now always reports the
  installed version.

## 0.1.4

### Fixed

- **The dashboard no longer jumps back to Home on its own.** Opening a
  specific view (for example `?view=calendar`, or the tab the screen
  remembered) stayed put only until the `active_view` helper loaded, then
  switched to whatever the helper said. Now the screen keeps its view and
  updates the helper to match. This also holds when the helper is not
  available yet (for example while Home Assistant is still starting) and
  only shows up later.
- The dashboard no longer switches when the helper is briefly unavailable
  and comes back with the same value.
- Tapping tabs quickly, or a tap whose update to Home Assistant fails, no
  longer bounces you back to the previous tab.

### Changed

- The dashboard follows the `active_view` helper only when its value
  **changes** after the page has loaded (from an automation, a script or the
  HA UI). Its own updates are ignored for a few seconds.
- On load the view is chosen in this order: `?view=` in the URL, then the
  tab last used on this screen, then `defaultView`.

## 0.1.3

### Added

- **New Calendar toolbar.** One row across the top of the Calendar tab, like
  the Skylight app: **Week ▾** (switch between Day, Week and Month),
  **Filter**, then **<**, **Today** and **>**, with the dates shown next to
  them. The arrows move by a day, a week or a month.
- **Filter.** The calendar toggle chips moved into the Filter menu, with a
  **Show all** button. A badge on Filter shows how many calendars are hidden.
  The selection is still saved on the device and shared with the Home card.
- **Day view.** One day with its weather (icon, high/low, rain chance),
  all-day events on top and a detailed list with times, calendar, location
  and notes.
- **Month view.** A month grid with colored event chips, "+N more" on busy
  days and the forecast for the coming days. Tap any day to open it.
- The chosen view is remembered. After 5 minutes without a touch the
  calendar goes back to today (and closes any open menu). Change this with
  the new **`calendar_idle_reset_minutes`** option; `0` turns it off.

### Changed

- Week view starts on Sunday.
- Event locations and descriptions from Home Assistant are now shown.

### Fixed

- The add-on image label `io.hass.version` now matches the released version
  (it said `0.1.0`).

## 0.1.2

### Added

- **Toggleable calendars.** Tap a calendar chip in the legend (top right of
  the Calendar view, top of the Home calendar card) to hide or show that
  calendar's events. Hidden calendars are dimmed with a dashed outline and
  their events disappear immediately. A **Show all** button appears while
  anything is hidden. Every chip is at least 48×48 px for touch.
- The selection is shared between the Home card and the Calendar view and is
  saved on the device (browser `localStorage`, key
  `skylight.hiddenCalendars`), so it survives reloads and reboots. Newly
  added calendars are shown by default; removed calendars are ignored.

### Future work

- Optional sync of the hidden calendars through a Home Assistant helper, so
  several screens share one selection. For now the selection is per device.

## 0.1.1

### Added

- **Weather in the Calendar week grid.** Each day column header shows that
  date's condition icon, high/low and precipitation chance. Days beyond the
  forecast range keep the same header height with a subtle placeholder.
  The separate weather card on the Calendar tab is gone, so the week grid
  uses the full width.
- `GET /api/weather` has a new `daily` array (one entry per local date:
  `date`, `condition`, `high`, `low`, `precipitation_probability`, `source`)
  plus `forecastType` and `timeZone`. Existing fields are unchanged.
  twice_daily day/night periods (NWS) are merged per date in the HA time zone.
- **Calendar auto-discovery.** New options `calendars_auto` (default `false`)
  and `calendars_exclude`. With auto on, every `calendar.*` entity in HA is
  shown (label from its friendly name, color from a fixed palette), minus the
  excludes. Explicit `calendars` entries override label/color and always
  show, even if excluded. New HA calendars appear on the next calendar
  refresh without restarting the add-on.
- Troubleshooting notes on reading the add-on log.

### Changed

- `weather.forecast` now defaults to `twice_daily`. If the entity doesn't
  support the configured type, the add-on falls back automatically
  (requested → twice_daily → daily → hourly) and remembers what worked.
- HA WebSocket reconnect: starts at ~1 s, doubles with ±25% jitter, capped at
  8 s (was 30 s). The backoff resets after each successful login, so the
  dashboard reconnects within about a second of HA Core coming back after a
  restart. Connections that never finish authenticating, or stop answering
  pings, are dropped and retried.
