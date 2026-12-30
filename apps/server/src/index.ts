import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { loadConfig, type RuntimeConfig } from './config.js';
import { RealHaClient } from './ha/client.js';
import { DemoHaClient, type DemoClimateMode } from './ha/demo.js';
import type { HaClient } from './ha/types.js';
import { attachLiveSocket } from './ws.js';
import { DiskCache, resolveCacheDir } from './screensaver/cache.js';
import { ScreensaverService } from './screensaver/service.js';
import { house3dWarning, resolveHouse3dSource } from './house3d/source.js';
import { Broadcaster } from './broadcast.js';
import { PackageMonitor } from './package.js';
import { ScreenActions } from './settings/actions.js';
import { settingsMessage } from './settings/routes.js';
import { Scheduler } from './settings/scheduler.js';
import { resolveSettingsPath, SettingsStore } from './settings/store.js';

function defaultWebDist(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // apps/server/{src,dist} -> apps/web/dist
  const candidate = path.resolve(here, '../../web/dist');
  return fs.existsSync(path.join(candidate, 'index.html')) ? candidate : null;
}

export function createHaClient(config: RuntimeConfig): HaClient {
  if (config.demo) return new DemoHaClient(config.dashboard, { climate: demoClimateMode(process.env.DEMO_CLIMATE) });
  const client = new RealHaClient(config.ha);
  client.start();
  return client;
}

/** DEMO_CLIMATE=full (default) | sensors | missing | offline | none (see loadConfig for none). */
function demoClimateMode(v: string | undefined): DemoClimateMode {
  return v === 'sensors' || v === 'missing' || v === 'offline' ? v : 'full';
}

async function main() {
  const config = loadConfig();
  if (!config.webDist) config.webDist = defaultWebDist();

  const ha = createHaClient(config);
  const ss = config.dashboard.screensaver;
  for (const w of ss.warnings) console.warn(`[config] ${w}`);
  for (const w of config.dashboard.warnings) console.warn(`[config] ${w}`);
  const h3w = house3dWarning(config.house3d);
  if (h3w) console.warn(`[config] ${h3w}`);
  const screensaver = new ScreensaverService({
    album: ss.album,
    demo: config.demo,
    prewarm: true,
    disk: ss.album
      ? new DiskCache(resolveCacheDir(), { maxEntries: 4000, maxBytes: 400 * 1024 * 1024 }, (m) => console.warn(m))
      : null,
  });
  screensaver.start();

  const d = config.dashboard;
  const settingsStore = new SettingsStore({ path: resolveSettingsPath() });
  const broadcaster = new Broadcaster();
  const screenActions = new ScreenActions({ ha, demo: config.demo });
  const packages = new PackageMonitor({
    config: d.package,
    ha,
    store: settingsStore,
    onChange: (st) => broadcaster.publish({ type: 'package', ...st }),
  });
  void packages.start();
  const scheduler = new Scheduler({ dashboard: d, store: settingsStore, actions: screenActions, ha });
  scheduler.start();

  const app = createApp({ config, ha, screensaver, settingsStore, broadcaster, screenActions, packages });
  const server = http.createServer(app);
  const live = attachLiveSocket(server, config, ha, {
    broadcaster,
    welcome: () => [
      ...d.screens.map((s) => settingsMessage(d, settingsStore, s.id)),
      { type: 'package', ...packages.status() },
    ],
  });

  server.on('error', (err: NodeJS.ErrnoException) => {
    console.error(
      err.code === 'EADDRINUSE'
        ? `[server] port ${config.port} is already in use (set PORT to use another)`
        : `[server] ${err.message}`,
    );
    process.exit(1);
  });

  server.listen(config.port, config.host, () => {
    console.log(`[server] listening on http://${config.host}:${config.port}`);
    console.log(`[server] config: ${config.source}`);
    console.log(`[server] HA mode: ${config.ha.mode}${config.demo ? ' (demo data)' : ''}`);
    console.log(`[server] web: ${config.webDist ?? 'not served (dev mode)'}`);
    console.log(`[server] screensaver photos: ${screensaver.source}`);
    console.log(`[server] settings: ${settingsStore.path} (${d.screens.length} screen(s))`);
    const h3 = resolveHouse3dSource(config.house3d);
    console.log(`[server] 3D model: ${h3.demo ? 'demo stand-in' : h3.available ? 'configured' : (h3.reason ?? 'unavailable')}`);
  });

  const shutdown = () => {
    console.log('[server] shutting down');
    live.close();
    scheduler.stop();
    packages.stop();
    screensaver.stop();
    void ha.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[server] fatal:', err instanceof Error ? err.message : err);
  process.exit(1);
});
