# Changelog

All notable changes to this project. The Home Assistant add-on changelog
shown in the HA UI lives in [`ha-addon/CHANGELOG.md`](ha-addon/CHANGELOG.md).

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

- **Home To-do card → list buttons.** The Home card keeps the list buttons
  (label + open count) but no longer shows items. Buttons wrap onto a second
  row instead of scrolling sideways. A tap opens the Chores tab with that list
  selected (accent ring, scrolled into view) through the same path as a tab
  tap, so the `active_view` sync rules are unchanged; every tap carries a new
  route nonce, so picking the same list again after going back Home works.
- **Climate Control card.** New `climate_card` option (`thermostat_entity`,
  `thermostat_label`, `sensors[] { entity_id, label, humidity_entity }`, up to
  6) and `climate_controls` (default `true`). The existing `climate` list
  (Controls tab) is unchanged. Thermostat: current temperature, setpoint
  -/+ (step from `target_temp_step`, clamped to `min_temp` / `max_temp`,
  ~1 s debounce, optimistic with rollback), dual low / high steppers in
  `heat_cool`, mode chips from `hvac_modes`, subtle `hvac_action`,
  `current_humidity` next to the temperature and a read-only preset label
  (`preset_mode`; `none` hidden, `going_to_sleep` → "Going to sleep").
  Steppers follow the current mode (heat / cool: single, heat_cool:
  low / high, off: none) even when stale attributes of the other kind remain;
  after a call the card shows what HA reports (thermostat schedules may
  override the setpoint). Unit from
  HA core config (`unit_system.temperature`), entity attributes or sensor
  units. Sensors: 2-column grid with temperature and optional humidity.
  Degrades gracefully: unset/empty = no card; sensors only = grid only;
  thermostat not in HA = "Thermostat not connected yet"; unavailable =
  "Thermostat offline"; sensors "Not connected" vs "Offline". Entities
  stream over `/ws` (read-only; not in the generic service allowlist).
- **`GET /api/climate`, `POST /api/climate`.** Dedicated, strictly validated
  route: only the climate_card thermostat, only `climate.set_temperature`
  (`temperature` in heat / cool, `target_temp_low` + `target_temp_high` with
  low <= high in heat_cool, nothing in off)
  and `climate.set_hvac_mode` (mode from `hvac_modes`), finite numbers within
  min/max, no extra fields; `403` with `climate_controls: false`, `409` when
  the thermostat is missing or offline.
- **Home layout.** Right column: To-do (content height), Climate (content
  height, may scroll inside), Print Farm (rest). Dense card padding for these
  three; fits 1280×720 with 4 lists, thermostat + 4 sensors and 2 printers.
- **Settings.** With no saved brightness the slider starts at the tablet's
  actual brightness from `status_entity` (`brightnessPct` in
  `GET /api/settings`: `light.*` 0-255, other `brightness` attributes scaled
  by `brightness_max`, or a brightness sensor's state), else 100, without
  saving it. Screen-on paths (morning on, startup reconciliation, the screen
  cycle test) no longer force brightness 100: without a saved brightness they
  only call `screen_on_service`. Saved brightness and dim levels still apply.
- **Scheduler log.** `[scheduler] started (tz=…, screens=N)` on start.
- **Demo.** Matter-style thermostat: heat, idle, 69°, 34% humidity, setpoint
  68, preset Home, 40-99 °F, plus 4 bedroom sensors.
  `DEMO_CLIMATE=none|missing|sensors|offline` previews the other states;
  `CLIMATE_CONTROLS` overrides `climate_controls`.

## 0.1.10

- **Settings tab.** New last tab in the rail (gear icon, after 3D, above Dim;
  local-only, never written to the `active_view` helper). It edits
  **per-screen** settings, stored by the server in `/data/settings.json`
  (`SETTINGS_PATH` overrides; the OS temp dir when `/data` isn't writable;
  atomic writes; a corrupt file is logged and replaced by defaults):
  screen brightness (live, debounced), screensaver photo interval and idle
  minutes (override `screensaver_interval_seconds` /
  `screensaver_idle_minutes`, with "Reset to default"; applied live over
  `/ws` on the matching screen), a night dim level with dim start / end
  (default: the screensaver quiet hours), and a nightly screen-off / morning
  screen-on schedule. A selector edits any configured screen. Test buttons:
  "Apply brightness" and "Screen off for 10s, then on".
- **Screens.** New `screens` option (`id`, `label`, `brightness_service`,
  `brightness_key` (default `value`, as FreeKiosk rest_commands expect),
  `brightness_max`, `screen_on_service`, `screen_off_service`,
  `status_entity`). Kiosk browsers pick theirs with `?screen=<id>` (saved to
  localStorage); unknown ids fall back to the implicit `default` screen.
  Service strings (`button.*`, `switch.*`, `number.*` or any
  `domain.service`, e.g. a `rest_command`) are only called by the server
  through the HA API and never reach the browser, which only gets capability
  booleans. Screens without services show "Not connected to this tablet yet".
- **Server-side schedule.** Works with no browser open: per screen and minute
  (HA time zone, else `TZ`, else the system zone), screen off, morning on
  (`screen_on_service`, then the brightness, since a screen turned off by
  zeroing its brightness stays dark otherwise), dim start / end. Windows may
  cross midnight. Fired minutes are persisted (no double fire after a
  restart). On startup each screen is reconciled to the state the schedule
  implies. Off wins over dimming: no brightness is sent while the screen is
  scheduled off. Demo mode only logs the actions.
- **Package detected pill.** New `package_entity`, preferably a persistent
  `input_boolean.*` helper (or a `switch.*`) owned by Home Assistant: the pill
  shows while it is on, and a tap turns it off. Also supports `binary_sensor.*`
  (local dismiss until the state changes) and, as a secondary mode, `event.*`
  with `package_alert_hours` (default 0, until tapped) and `package_event_types`.
  A gently pulsing red pill shows in the header (static with reduced motion /
  perf mode) and on the screensaver; a tap dismisses it on every screen.

## 0.1.9

- **Photos thumbnail reliability.** Some Photos tiles could show a
  broken-image icon after an album refresh, while the full-size photo opened
  fine. The likely cause is a burst of uncached thumbnail downloads failing
  at the origin (timeouts, rate limits, expired asset URLs). The server now:
  - retries transient origin failures (network, timeout, 429, 5xx, non-image
    200s) twice, after 300 ms and then 900 ms, with at most 4 downloads at a
    time and in-flight dedupe;
  - refreshes the listing for expired URLs (401/403/404/410) even right
    after another refresh. Refreshes are coalesced so a burst triggers at most
    one, and each failure always retries once;
  - builds `size=thumb` / `size=blur` from the full derivative when the
    thumbnail derivative fails;
  - answers failures with `503`, `Retry-After: 2` and `no-store`, never a
    200 with non-image bytes, and never caches a failure;
  - checks that disk cache hits are image bytes;
  - pre-warms thumbnails in the background after each album refresh;
  - leaves photos that can never be served (HEIC only) out of the list.
- **Client fallbacks.** A failed tile retries after 2 s, then 6 s, then loads
  the full-size image, and hides the image instead of showing a broken icon.
  The slideshow and the photo viewer skip a photo that fails to load (for
  30 minutes) and move on right away.

## 0.1.8

- **Photos thumbnails.** Removed the JavaScript IntersectionObserver gate that
  left Photos tiles without images unless the observer reported them as
  visible. Every tile now renders a ?size=thumb image with a real source. The
  first 24 photos load eagerly; later photos use native lazy loading and async
  decoding. A 1.5 s timer and the grid's own scroll and resize events promote
  nearby images to eager based on layout measurements. A failed thumbnail
  retries once.

## 0.1.7

- **Home view layout.** The left column is now Weather with the
  **Security** card directly under it; the "Home controls" card is gone from
  Home (scenes, lights and climate stay on the Controls tab, which is
  unchanged) and `widgets/ha-controls.tsx` was removed. The right column is
  To-do with the new **Print Farm** card in the bottom-right slot (where the
  status card used to be). Security takes the rest of its column and shows
  up to 6 tiles as full-width rows (label left, state right; more tiles
  switch to the 2-column grid), so 3 locks + 2 garage doors + Safety fit
  without scrolling at 1280×720. Status-only lock tiles are 44 px like the
  other tiles; tappable ones keep the 48 px touch target.
- **`home_info_title`** (default `Security`; empty falls back to
  `Security`): title of the status card, previously hardcoded "Home".
  `/api/config` gains `home_info_title`.
- **Print Farm card (`printers`).** New option `printers: []`, each
  `{ label, status_entity?, progress_entity?, remaining_entity?,
  task_entity?, online_entity?, error_entity?, image_entity? }` (sensor /
  binary_sensor / image or camera domains are validated). Status only, no
  buttons: a chip per printer (Printing, Preparing, Paused, Finished, Idle,
  Error, Offline; `online_entity: off` → Offline, `error_entity: on` →
  Error, then the ha-bambulab status), and while a job is on the printer a
  progress bar with %, time left + local ETA and the job name. Idle/offline
  rows are compact. `apps/web/src/lib/printers.ts` holds the pure helpers
  (`normalizePrinterState`, `formatRemainingTime`: minutes or timestamps,
  null for 0 / negative / unknown so "0m left" never shows). New routes
  `GET /api/printers` and `GET /api/printers/:index/image` (camera snapshot
  or `image.*` entity_picture through the avatar fetch rules, raster only).
  Printer entities are streamed over `/ws` but are not in the service
  allowlist. `/api/config` gains `printers`.
- **3D lights bridge (`house3d_lights_entity`).** Optional entity (any
  domain) whose `on`/`off` state the 3D tab posts to the model as
  `{ type: 'lights', on }` (on change and after `house3d:ready`). The
  injected bridge also accepts `house3d:lights`, finds `#lit` or
  `[data-lights-toggle]`, and clicks it (at most 4 times) until
  `aria-pressed` matches; before the DOM is ready the wanted state is kept.
  The demo model gained a Lights toggle (night sky + room lamps), and the
  demo config points `house3d_lights_entity` at `light.living_room`.
  `LiveClient` now caches the last state per entity (`useEntityState`).
- **Demo data.** Demo mode shows the Security card status-only
  (`locks_controls: false`, no telemetry): Front Door, Back Door and Garage
  Door locks, Main Garage and Small Garage doors, and the Safety summary,
  plus two generic printers (Printer 1 printing 47 % with 83 minutes left,
  Printer 2 idle).
- **3D house tab.** The 3D tab (`FloorplanView`, previously a stub) shows a
  user-supplied, self-contained three.js HTML model in a same-origin iframe
  inside the normal dashboard chrome. New option `house3d_path` (default
  empty) with the add-on's new read-only `share` and `homeassistant_config`
  folder mappings. Path rules (`apps/server/src/house3d/path.ts`): absolute
  POSIX path, no NUL or `..`, `.html`/`.htm`, inside `/share`,
  `/homeassistant` or `/config` (`HOUSE3D_ALLOWED_ROOTS` overrides), and the
  real path must stay inside the real path of its root (no symlink escapes).
  `/config/...` falls back to `/homeassistant/...` when only the latter
  exists. `HOUSE3D_PATH` overrides the option. Without a model the tab shows
  "No house model configured" (or "House model file not found") with setup
  steps.
- **BFF routes** (`apps/server/src/house3d/`): `GET /api/house3d/status`
  (`{ configured, available, demo, reason? }`, never a path),
  `/api/house3d/model` (rewritten HTML, `no-store`),
  `/api/house3d/assets/*` (files next to the model only: realpath
  containment, no dotfiles, extension allowlist) and
  `/api/house3d/vendor/three/*`. `/api/config` gains
  `house3d: { configured, available, demo }`.
- **Offline Three.js.** `three@0.160.0` is a server dependency and is served
  from `node_modules` (allowlist: `build/three.module.js`,
  `build/three.core.js`, `examples/jsm/**/*.js`; one-day cache). Import map
  and inline-module CDN URLs (jsDelivr, unpkg, esm.sh, Skypack, JSPM) for
  `three` and `three/addons/` / `three/examples/jsm/` are rewritten to
  relative `./vendor/three/...` URLs, which also resolve under HA ingress.
  Google Fonts `<link>`s and `@import`s are removed; the requested families
  become `@font-face` aliases of local system fonts.
- **Chrome 95 / WebView 109 compatibility.** CSS `light-dark(a, b)`
  (Chrome 123+) is rewritten to `a` plus `prefers-color-scheme: dark` and
  `:root[data-theme="dark"|"light"]` overrides. Guarded polyfills for
  `Array/String.prototype.at`, `findLast`, `findLastIndex`, `Object.hasOwn`
  and `structuredClone` are injected before any module script, as is a
  WebGL2 check that shows "3D view is not supported on this device" and
  posts `house3d:error` to the dashboard, which then shows a fallback card.
  `touch-action: none` on the canvas for orbit/zoom gestures.
- **Pause/resume and screensaver bridge.** The injected bridge wraps
  `requestAnimationFrame` / `cancelAnimationFrame`, so
  `renderer.setAnimationLoop()` stops without touching the model's code
  while the dashboard sends `house3d:pause` (screensaver showing or page
  hidden) or the iframe's document is hidden, and resumes on
  `house3d:resume`. Touches, wheel and keys in the model are forwarded as
  `house3d:activity` and restart the screensaver idle countdown
  (`ScreensaverProvider` now exposes `active` and `noteActivity()`). Tapping a
  room label (`.lbl`) shows a brief highlight ring. Leaving the tab unmounts
  the iframe and frees its WebGL context.
- **Demo model.** Demo mode serves a generic three-room stand-in
  (`apps/server/demo/house3d-demo.html`: Living Room, Kitchen, Bedroom) that
  deliberately uses a CDN import map, Google Fonts and `light-dark()`, so
  the whole rewrite/vendoring/bridge pipeline runs in demo mode too
  (`HOUSE3D_DISABLE_DEMO=1` turns it off). The Docker image copies
  `apps/server/demo`.
- Tests: `apps/server/test/house3d.test.ts` (path rules, `/config`
  fallback, symlink escapes, rewriting, the bridge script against a fake
  window, vendor/asset traversal, status/model routes incl. demo) and
  `apps/web/test/floorplan.test.tsx` (placeholders, iframe, pause/resume,
  activity forwarding).
- Future work: tint rooms from Home Assistant states (lights, climate,
  doors) through the existing `/ws` stream.

## 0.1.6

- **Photo screensaver from an iCloud shared album.** New options
  `screensaver_album_url` (empty = no photos), `screensaver_idle_minutes`
  (default 5, `0` = no idle start), `screensaver_interval_seconds` (15),
  `screensaver_quiet_start` / `screensaver_quiet_end` (22:00 / 06:00, may
  wrap midnight) and `screensaver_quiet_mode` (`clock` | `dim` | `off`).
  An invalid album link only logs a warning and disables photos; invalid
  quiet times fall back to the defaults with a warning. `SCREENSAVER_ALBUM_URL`
  overrides the option (local testing).
- **Album fetch** (`apps/server/src/screensaver/icloud.ts`): classic
  `www.icloud.com/sharedalbum/#<token>` links use the shared-streams web API
  (partition derived from the token, HTTP 330 + `X-Apple-MMe-Host`
  redirects, `webasseturls` in batches of 25); newer
  `photos.icloud.com/shared/album/<token>` links are CloudKit public shares
  (`records/resolve` → `anonymousPublicAccess`, then paged `records/query`
  of `CPLAssetAndMasterByAssetDateWithoutHiddenOrDeleted` on the share's
  zone). The API matching the link is tried first, then the other. Videos are
  skipped; edited photos use their rendered derivatives. The derivative
  closest to the target from above is used (1280 px full, 320 px thumbs).
  The list refreshes every 30 min, keeps the last good list on failure and
  refetches early when an Apple asset URL has expired. Logs carry counts
  only, never URLs or tokens.
- **Image proxy** `GET /api/screensaver/photo/:id?size=thumb|blur` with
  opaque ids (sha256 of token + asset key). Pure-JS resizing (`jpeg-js` +
  an area-average resampler, EXIF orientation applied), no native modules:
  full <= 1280 px, thumb ~320 px, blur = a 48 px box-blurred copy used as the
  letterbox fill. PNG/WebP/GIF pass through, HEIC/unknown → 415. Bounded
  caches: memory LRU (300 entries / 48 MB) and disk LRU (4000 files /
  400 MB) in `/data/screensaver-cache` in the add-on, else the OS temp dir
  (`SCREENSAVER_CACHE_DIR` overrides).
- `GET /api/screensaver`: `{ enabled, idleMinutes, intervalSeconds,
  interval, quiet { start, end, mode }, source (album | demo | none),
  photos [{ id, w, h }], updatedAt, error }`; no Apple URLs. Unreachable
  album → `enabled: true`, `photos: []`, `error: "unreachable"`.
  `GET /api/config` gains `screensaver` (same settings, no URL).
- Demo mode without an album serves 12 generated landscape gradients
  (landscape, portrait and square) so the screensaver and Photos tab can be
  demoed without real photos.
- **Frontend.** `components/Screensaver.tsx` replaces the helper-only clock
  overlay: shows after the idle timeout (needs a photo source), when
  `kiosk_screensaver` turns on, or via **Play slideshow**. Shuffled
  crossfade, only the next photo preloaded, old slides unmounted; contain
  over the blurred fill; corner clock + weather that drifts every minute
  and switches corner every hour. Quiet hours: `clock` = dimmed clock only,
  `dim` = dimmed photos, `off` = normal. No photos → clock screensaver. The
  dismissing tap is swallowed on `window` in the capture phase
  (pointerdown/touchstart/mousedown + the trailing pointerup/touchend/
  mouseup/click) so it never reaches the control underneath. Helper off →
  hides it and restarts the idle countdown. Pure logic in `lib/screensaver.ts`.
- **Photos tab** (after Cameras, local-only like 3D: `option: null`, never
  written to `active_view`): 6-column thumbnail grid, lazy-loaded through one
  IntersectionObserver (tiles drop their `<img>` again when scrolled far
  away), full-screen viewer with swipe, arrow buttons, close, Escape/arrow
  keys and the same letterbox (`lib/photos.ts`, `components/PhotoViewer.tsx`),
  friendly empty states. Browsing counts as activity.
- `defaultView` accepts `photos`. The rail fits 7 tabs + Dim at 1280×720
  without changes.
- Kiosk docs: keep the kiosk app's own screensaver off.

## 0.1.5

- **Presence in the title bar.** New `components/Presence.tsx` in `Header`,
  shown on every view next to the title: avatar, short name and Home / Away /
  zone for each `persons` entry. Home = green ring + dot and green status;
  in a zone = sky-blue zone name; away = slightly dimmed (grayscale picture)
  with a light-gray "Away". 1–2 people sit in a row (36px avatar, 15/13px
  text); 3–5 are stacked (30px avatar over a 13px name over a 12px place),
  each item as wide as its name, so ~8-character first names and labels like
  "Parent 1" are not truncated. More collapse into "+N"; none renders
  nothing. The duplicate row on the Home card is gone.
- Header is 76px tall (was 64px) so every presence item sits fully inside it
  with a ≥6px margin. The dinner / note chips show a small "Dinner tonight" /
  "Note" label over the value and share the space by content.
- Short names: the configured `label`, else the first word of the person's
  `friendly_name` (production `persons` usually have no labels), else the
  object id. `PersonEntity.configuredLabel` tracks whether a label was set.
- BFF: `GET /api/persons` (`label`, `name`, `state`, `home`, `available`,
  `display`, `picture` version token) and `GET /api/persons/:id/picture`, an
  avatar proxy for configured `person.*` entities only. `apps/server/src/picture.ts`
  resolves the entity's own `entity_picture`: HA paths are fetched from HA
  with the token, absolute URLs only get the token on HA's own origin/path,
  everything else (protocol-relative, `data:`, `file:`, dot segments, URL
  credentials, …) is refused. No redirects, JPEG/PNG/WebP/GIF only, 2 MB cap
  (checked while streaming), 10 s timeout, `nosniff`, 10-minute cache.
  `HaClient.getEntityPicture` added (the demo client serves a generated PNG).
- `/ws` strips `entity_picture` from streamed states (it can carry HA access
  tokens for camera / media player proxies).
- **Lock tiles on the Home card**, next to the garage door: Locked (green),
  Unlocked (amber), Jammed (red), Unavailable (dimmed), Locking…/Unlocking…
  (blue). No tiles when `locks` is empty. Demo has Front / Back / Patio Door
  (locked / unlocked / unavailable), with a short transitional state.
- **Lock controls.** New option `locks_controls` (bool, default `true`;
  env override `LOCKS_CONTROLS`), exposed to the UI as `locksControls`.
  Lock is one tap; unlock opens a confirmation modal ("Unlock Front Door?",
  64px Cancel / Unlock, auto-cancel after 10 s) on the Home card and the
  Controls view (replacing the old two-tap confirm for locks). Unavailable /
  unknown / jammed locks are disabled; a pending state lasts until HA reports
  the new state (30 s timeout → error). Flow in `apps/web/src/lib/lockControl.ts`
  (`LockController`, `lockView`), UI in `apps/web/src/widgets/locks.tsx`.
- **Allowlist.** `lock.lock` / `lock.unlock` only for entities in `locks`
  (a lock that is only a `homeInfo` tile is no longer controllable), only
  with `locks_controls: true`, and `lock.unlock` needs `"confirm": true` in
  the request body. Every rejected service call is logged as
  `[security] service call rejected …`. `/ws` still has no service path.
- **Health version.** `/api/health` read a hardcoded `0.1.3`; it now reads
  `apps/server/package.json` (fallback: `BUILD_VERSION`, which the Dockerfile
  now also sets as an env var). A test checks it against
  `ha-addon/config.yaml` and every package / lockfile version.
- Tests: header presence (home / away / zone / no picture / unlabeled short
  name / 0–7 people), lock tile states, the lock flow (single-tap lock,
  confirm, cancel, auto-cancel, disabled states, timeout, failures),
  `locks_controls` allowlist, `confirm` flag, `/ws` service attempts, the
  picture proxy allowlist and SSRF guard, and the version.

## 0.1.4

- Fix: opening the dashboard on a specific view (`?view=calendar`, the
  remembered tab, or a tab tapped while loading) no longer jumps back to
  Home when the `active_view` helper loads or reports its state. Cause: the
  sync effect in `App.tsx` treated the first value it saw (the empty `null`
  before `/api/helpers` returned) as the baseline, so the first real value
  ("Home") counted as a change; `?view=` protection was spent on that `null`.
  A stale poll racing a tab write also bounced the view back.
- View sync moved into a pure controller, `apps/web/src/lib/viewSync.ts`
  (`ViewSync`), used by `App.tsx`:
  - Precedence on load: `?view=` > remembered view (`localStorage`) >
    `defaultView`. The helper's state is ignored until it has been fetched
    live once (`useHelpers().live`; cached values never switch the view).
    The first live *available* value is only a baseline: the local view wins
    and is written to the helper with `select_option` when it maps to an
    option and differs (3D stays local). If the helper is unknown /
    unavailable at load (`active_view: null`, e.g. HA still starting), the
    view and any taps are kept and nothing is written until a real value
    arrives, which then becomes the baseline.
  - Afterwards only a change of the helper value switches the view.
  - Echo suppression: for 5 s after our latest write, values equal to an
    option we wrote or to the helper value from before those writes are
    ignored; any other value is an external change and switches. Covers
    rapid consecutive taps and failed writes (rollback keeps the tapped tab).
  - A helper that becomes unavailable and returns with its previous value
    (or an option we wrote) doesn't switch; the local view is written back
    if it differs. A different value switches.
- `selectActiveView` always calls HA (the controller decides when) and rolls
  back only if nothing newer replaced its optimistic value.
- Tests: `apps/web/test/view-sync.test.ts` (initial load, helper
  unavailable at load and later, echoes, rapid taps, external changes,
  missing helper).

## 0.1.3

- Calendar view reworked around a Skylight-style toolbar row: a **Week ▾**
  view picker (Day / Week / Month), **Filter** (eye-slash icon, hidden-count
  badge), then **< Today >** and the range label ("Dec 27 – Jan 2",
  "Tuesday, Dec 29", "January 2027"). Timer and Add Event are intentionally
  not included. Pill buttons, ≥ 48 px touch targets, no extra blur.
- Filter popover holds the v0.1.2 calendar toggle chips and "Show all"; it
  closes on an outside tap or Escape. The hidden set (`skylight.hiddenCalendars`)
  is still shared with the Home calendar card. The Calendar view's top-right
  legend is now a read-only color key.
- Views: Week (Sunday-first, per-day weather), Day (weather panel, all-day
  events, detailed time-ordered list with location and description, "now"
  line), Month (4–6 week grid with dimmed adjacent-month days, compact
  chips, "+N more", weather icon + high/low in the forecast range; tap a day
  to open it). `<`/`>` step a day, week or month. Date math lives in
  `apps/web/src/lib/calendarDates.ts` and is DST-safe.
- BFF: `GET /api/calendar?start=&end=` fetches that range from HA
  (validated, max 42 days, `400` otherwise); without params the old
  today + `calendarDays` window is unchanged. Events now include
  `description` (and blank `location`/`description` are `null`).
- Frontend fetches only the range a view needs, caches it per range (last 8
  ranges kept in `localStorage`) and refreshes every 5 minutes.
  `useResource` now handles a changing path.
- The chosen view is persisted (`skylight.calendarView`). New option
  `calendar_idle_reset_minutes` (default 5, `0` disables; config.ts,
  add-on options/schema, `config.example.yaml`, `GET /api/config` →
  `calendarIdleResetMinutes`): after that long without input the calendar
  returns to today, keeps the chosen view and closes popovers.
- Demo mode: a recurring multi-week schedule (past and future) with busy
  Saturdays, a 3-day all-day event, locations and descriptions.
- Add-on image: `io.hass.version` comes from the `BUILD_VERSION` build arg
  (passed by `addon-image.yml` from the resolved version; `dev` for local
  builds) instead of a hardcoded `0.1.0`.

## 0.1.2

- Calendar legends are now toggle chips (`aria-pressed`, ≥ 48 px touch
  targets) on the Calendar view and the Home calendar card, with a "Show all"
  reset while anything is hidden. Events are filtered before any grouping or
  limiting.
- Hidden calendars are a device-local set of entity ids in `localStorage`
  (`skylight.hiddenCalendars`), shared through `CalendarFilterProvider` /
  `useCalendarFilter` (`apps/web/src/lib/calendarFilter.tsx`). Unknown ids
  are ignored, new calendars default to visible, and unavailable storage or
  corrupt data falls back to "show everything".
- Add-on image workflow: the GitHub Release body now comes from the matching
  `ha-addon/CHANGELOG.md` section (falling back to "Skylight Dashboard
  vX.Y.Z") plus generated notes, instead of fixed "Initial release" text.
- Future work: optional Home Assistant helper sync for the hidden calendars.

## 0.1.1

- Calendar view: per-day weather (icon, high/low, precipitation) in the week
  grid headers; the side weather card was removed.
- BFF: `GET /api/weather` returns a per-date `daily` array. Pure merge logic
  lives in `apps/server/src/weather.ts` (`mergeForecastDaily`).
- Weather forecast type defaults to `twice_daily`, with automatic fallback to
  the types the entity supports.
- Calendars: `calendars_auto` and `calendars_exclude` options; the calendar
  list is resolved per request. `GET /api/calendar` also returns the
  `calendars` it used, which the legends read.
- HA WebSocket reconnect backoff: 1 s → 8 s with jitter, plus a connect
  timeout and ping/pong liveness check.
- Add-on README: how to read add-on logs.

## 0.1.0

- Initial release: monorepo (Node BFF + React web app), HA add-on, kiosk docs.
