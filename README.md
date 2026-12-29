# Skylight Dashboard

A dark, glassmorphism family dashboard that runs full-screen on a repurposed
**Skylight Calendar 15"** (Android 12, WebView 95, 1280×720 CSS viewport).
It shows calendars, per-person to-do lists, weather, home controls, door and lock
status and camera snapshots, all sourced from **Home Assistant**.

- **v1:** card layout (this release)
- **v2:** interactive 3D floor plan view (planned, see [docs/architecture.md](docs/architecture.md#v2-3d-floor-plan))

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
| `title`, `defaultView` | Header title, initial tab (`home` / `calendar` / `chores` / `cameras` / `controls` / `floorplan`) |
| `perfMode` | Disable backdrop blur on slow GPUs (also `?perf=1`) |
| `weather.entity_id` | one `weather.*` entity + `forecast: twice_daily\|daily\|hourly` (default `twice_daily`, falls back to what the entity supports) |
| `calendars`, `calendarDays` | `calendar.*` with `label` + `color`, look-ahead window (Home card) |
| `calendar_idle_reset_minutes` | Calendar tab: minutes without a touch before the date jumps back to today, keeping the Day/Week/Month choice (default 5, `0` = off) |
| `calendars_auto`, `calendars_exclude` | also show every other `calendar.*` in HA (default off), minus excludes; explicit `calendars` always win |
| `todos` | `todo.*` with `label` and optional `person` (Chores tab) |
| `scenes` | `scene.*` buttons |
| `helpers` | optional `night_dim`, `kiosk_screensaver` (`input_boolean`), `dinner_tonight`, `family_note` (`input_text`), `active_view` (`input_select`) |
| `covers`, `locks`, `obstruction_sensors` | garage doors, locks, garage obstruction `binary_sensor.*` (lock tiles sit next to the garage tiles on the Home card) |
| `locks_controls` | lock / unlock from the tablet (default `true`). Locking is one tap; unlocking asks for confirmation first. `false` = lock tiles are display-only and the BFF rejects `lock.lock` / `lock.unlock` |
| `cameras` | `{ id, entity_id, label }` snapshots at `/api/cameras/<id>` |
| `lights`, `fans`, `media_players`, `climate` | controls (Controls tab) |
| `telemetry_sensors`, `safety_sensors` | `sensor.*` values, smoke/CO/leak `binary_sensor.*` |
| `persons` | `person.*` presence in the title bar on every view: avatar (the person's HA picture, proxied by the BFF, else initials), short name (`label`, else the first word of the friendly name) and Home / Away / zone |
| `homeInfo` | optional extra status tiles (any domain) |

Environment: `HA_URL`, `HA_TOKEN`, `CONFIG_PATH`, `PORT` (8099), `WEB_DIST`,
`PERF_MODE`, `DEMO=1`, `LOCKS_CONTROLS` (overrides `locks_controls`).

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
