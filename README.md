# Skylight Dashboard

A dark, glassmorphism family dashboard that runs full-screen on a repurposed
**Skylight Calendar 15"** (Android 12, WebView 95, 1280×720 CSS viewport).
It shows calendars, per-person to-do lists, weather, home controls, door and lock
status and camera snapshots, all sourced from **Home Assistant**, plus a photo
screensaver and Photos tab fed by a public iCloud shared album.

- **v1:** card layout (this release)
- **3D tab:** your own three.js house model (`house3d_path`), served offline with pause/resume; one HA entity can drive the model's Lights toggle (`house3d_lights_entity`); live room states are planned (see [docs/architecture.md](docs/architecture.md#3d-house-tab-017))
- **Home view:** Weather + Security (left), calendar (middle), To-do + Print Farm (right); scenes, lights and climate are on the Controls tab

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
| `todos` | `todo.*` with `label` and optional `person` (Chores tab) |
| `scenes` | `scene.*` buttons |
| `helpers` | optional `night_dim`, `kiosk_screensaver` (`input_boolean`), `dinner_tonight`, `family_note` (`input_text`), `active_view` (`input_select`) |
| `covers`, `locks`, `obstruction_sensors` | garage doors, locks, garage obstruction `binary_sensor.*` (lock tiles sit next to the garage tiles on the Security card) |
| `locks_controls` | lock / unlock from the tablet (default `true`). Locking is one tap; unlocking asks for confirmation first. `false` = lock tiles are display-only and the BFF rejects `lock.lock` / `lock.unlock` |
| `cameras` | `{ id, entity_id, label }` snapshots at `/api/cameras/<id>` |
| `lights`, `fans`, `media_players`, `climate` | controls (Controls tab) |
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
| `house3d_lights_entity` | 3D tab: any on/off entity mirrored onto the model's Lights toggle (`#lit` or `[data-lights-toggle]`, state in `aria-pressed`). Read-only (default empty) |

Environment: `HA_URL`, `HA_TOKEN`, `CONFIG_PATH`, `PORT` (8099), `WEB_DIST`,
`PERF_MODE`, `DEMO=1`, `LOCKS_CONTROLS` (overrides `locks_controls`),
`SCREENSAVER_ALBUM_URL` (overrides `screensaver_album_url`),
`HOUSE3D_PATH` (overrides `house3d_path`), `HOUSE3D_ALLOWED_ROOTS`
(comma-separated, default `/share,/homeassistant,/config`),
`HOUSE3D_DISABLE_DEMO=1` (no stand-in model in demo mode),
`SCREENSAVER_CACHE_DIR` (resized photo cache; default `/data/screensaver-cache`
in the add-on, else the OS temp dir).

### Photo screensaver and Photos tab

After `screensaver_idle_minutes` without a touch, the tablet shows a shuffled
slideshow of the album with a small clock and the current weather. A tap
dismisses it without pressing whatever is underneath. The
`kiosk_screensaver` helper starts it too (and stops it when turned off), and
the **Photos** tab has a thumbnail grid, a full-screen viewer and **Play
slideshow**. Without an album the idle screensaver is off, the helper shows a
clock, and demo mode uses generated placeholder images. Details:
[docs/architecture.md](docs/architecture.md#photo-screensaver).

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
