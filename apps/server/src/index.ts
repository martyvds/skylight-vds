import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { loadConfig, type RuntimeConfig } from './config.js';
import { RealHaClient } from './ha/client.js';
import { DemoHaClient } from './ha/demo.js';
import type { HaClient } from './ha/types.js';
import { attachLiveSocket } from './ws.js';
import { DiskCache, resolveCacheDir } from './screensaver/cache.js';
import { ScreensaverService } from './screensaver/service.js';

function defaultWebDist(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // apps/server/{src,dist} -> apps/web/dist
  const candidate = path.resolve(here, '../../web/dist');
  return fs.existsSync(path.join(candidate, 'index.html')) ? candidate : null;
}

export function createHaClient(config: RuntimeConfig): HaClient {
  if (config.demo) return new DemoHaClient(config.dashboard);
  const client = new RealHaClient(config.ha);
  client.start();
  return client;
}

async function main() {
  const config = loadConfig();
  if (!config.webDist) config.webDist = defaultWebDist();

  const ha = createHaClient(config);
  const ss = config.dashboard.screensaver;
  for (const w of ss.warnings) console.warn(`[config] ${w}`);
  const screensaver = new ScreensaverService({
    album: ss.album,
    demo: config.demo,
    disk: ss.album
      ? new DiskCache(resolveCacheDir(), { maxEntries: 4000, maxBytes: 400 * 1024 * 1024 }, (m) => console.warn(m))
      : null,
  });
  screensaver.start();
  const app = createApp({ config, ha, screensaver });
  const server = http.createServer(app);
  const live = attachLiveSocket(server, config, ha);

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
  });

  const shutdown = () => {
    console.log('[server] shutting down');
    live.close();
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
