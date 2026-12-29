# Changelog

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
