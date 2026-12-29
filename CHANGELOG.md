# Changelog

All notable changes to this project. The Home Assistant add-on changelog
shown in the HA UI lives in [`ha-addon/CHANGELOG.md`](ha-addon/CHANGELOG.md).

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
