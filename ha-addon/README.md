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
defaultView: home        # home | calendar | chores | cameras | controls | floorplan
weather:
  entity_id: weather.home_nws
  forecast: daily        # daily | hourly | twice_daily
calendarDays: 7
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
obstruction_sensors: [{ entity_id: binary_sensor.garage_door_obstruction }]
cameras:
  - id: front_door
    entity_id: camera.front_door
    label: Front Door
lights: [{ entity_id: light.living_room }]
fans: [{ entity_id: fan.bedroom }]
media_players: [{ entity_id: media_player.living_room }]
climate: [{ entity_id: climate.main_floor }]
telemetry_sensors: [{ entity_id: sensor.outdoor_temperature }]
safety_sensors: [{ entity_id: binary_sensor.smoke_detector }]
persons: [{ entity_id: person.parent_1 }]
homeInfo: []
```

The `active_view` input_select should have exactly the options `Home`,
`Calendar`, `Chores`, `Cameras`, `Controls`.

Only the entities listed here are ever shown, streamed over `/ws`, or
controllable through the dashboard (see [Security](../docs/architecture.md#security)).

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
