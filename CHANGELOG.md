# Changelog

All notable changes to this project. The Home Assistant add-on changelog
shown in the HA UI lives in [`ha-addon/CHANGELOG.md`](ha-addon/CHANGELOG.md).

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
