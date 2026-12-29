# CLAUDE.md

Family wall dashboard for a repurposed Skylight Calendar 15" (Android 12,
**WebView 95**, 1280×720 CSS viewport, DPR 1.5). All data comes from Home
Assistant through a Node BFF. Read `docs/architecture.md` before larger changes.

## Commands (repo root)

```sh
npm install          # npm workspaces: apps/*
npm run dev          # BFF :8099 (tsx watch) + Vite :5173 (proxies /api and /ws)
npm run typecheck
npm test             # vitest in apps/server and apps/web
npm run build        # server → apps/server/dist, web → apps/web/dist
npm start            # serves the built web app + API on :8099
```

Single workspace: `npm run test -w apps/server`, etc. With no HA credentials
the server runs in **demo mode**.

## Layout

- `apps/server/src/`: `config.ts` (YAML/options.json + env → RuntimeConfig),
  `ha/client.ts` (real HA REST+WS), `ha/demo.ts` (demo data), `app.ts`
  (Express routes), `ws.ts` (`/ws` live proxy), `index.ts` (boot),
  `screensaver/` (iCloud shared album fetch, pure-JS resize, LRU caches).
- `apps/web/src/`: `views/` (tab registry: Home=DashboardView, Calendar,
  Chores, Cameras, Photos, Controls, Floorplan), `widgets/`, `lib/` (api, live WS,
  cache, useResource, helpers context), `components/` (TabRail, Header, Overlays).
- `ha-addon/`: add-on config, Dockerfile (repo-root context), `run.sh`.
- `kiosk/`, `docs/`: device setup and architecture.

## Rules

- **Chrome 95 target.** Tailwind CSS **v3 only**, never v4. No `:has()`,
  `color-mix()`, `oklch()`, container queries, `@property`, `dvh`. No
  `toSorted/toReversed/with/findLast/structuredClone/Object.groupBy`. Pair
  `backdrop-filter` with `-webkit-backdrop-filter`. `test/chrome95-guard.test.ts`
  enforces this. Keep `lib: ES2021` in `apps/web/tsconfig.json`.
- **GPU budget.** Static background only, blur only on `.glass` cards,
  respect `perfMode` (`.perf` class on `<html>`).
- **Touch targets ≥ 48px** (`touch` class or `min-h-[48px]`+).
- **Relative URLs only** in the frontend (`apiUrl()`, `wsUrl()`); it runs
  under an HA ingress prefix.
- **Security.** Never send tokens/HA URLs to the browser. New service calls
  must go through the `/api/ha/service` allowlist (configured entities + safe
  domains). Add tests for new routes using the mocked `HaClient`.
- Keep BFF response types in `apps/web/src/lib/types.ts` in sync with `apps/server/src/app.ts`.

## Public repo privacy (strict)

This repository is **public**. Never commit secrets, HA tokens, API keys,
`.env` files, `config.local.yaml`, private LAN IPs, MAC addresses, or any
real personal or family names or personal entity ids. Use generic
placeholders only: `http://homeassistant.local:8123`,
`<long-lived-access-token>`, `calendar.family`, `calendar.parent_1`,
`calendar.kid_1`, `todo.kid_1_daily`, `todo.groceries`, `weather.home`,
`camera.front_door`, and names like "Parent 1", "Kid 1", "Kid 2".
Write the repository URL as `https://github.com/<owner>/<repo>`.
