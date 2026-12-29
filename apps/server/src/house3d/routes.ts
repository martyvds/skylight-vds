import fs from 'node:fs';
import type { Express, Request, Response } from 'express';
import { resolveAssetFile, type FsLike } from './path.js';
import { rewriteHouse3dHtml } from './rewrite.js';
import { demoModelPath, publicHouse3dStatus, resolveHouse3dSource, type House3dSettings } from './source.js';
import { findThreeRoot, resolveVendorFile } from './vendor.js';

/** Larger models are refused (a hand-written HTML model is a few hundred KB at most). */
export const MAX_MODEL_BYTES = 8 * 1024 * 1024;

export interface House3dRouteOptions {
  settings: House3dSettings;
  /** Root of the `three` package (tests); defaults to the installed one. */
  threeRoot?: string | null;
  /** Bundled stand-in model (tests). */
  demoFile?: string;
  fs?: FsLike;
  log?: (msg: string) => void;
}

/**
 * GET /api/house3d/status | model | vendor/three/* | assets/*.
 * Errors are JSON and never include file system paths.
 */
export function mountHouse3dRoutes(app: Express, opts: House3dRouteOptions): void {
  const f = opts.fs ?? fs;
  const threeRoot = opts.threeRoot === undefined ? findThreeRoot() : opts.threeRoot;
  const demoFile = opts.demoFile ?? demoModelPath();
  const log = opts.log ?? ((m: string) => console.warn(m));
  const source = () => resolveHouse3dSource(opts.settings, f, demoFile);

  app.get('/api/house3d/status', (_req, res) => {
    res.json(publicHouse3dStatus(source()));
  });

  app.get('/api/house3d/model', (_req, res) => {
    const src = source();
    if (!src.available || !src.file) {
      return res.status(404).json({ ...publicHouse3dStatus(src), error: 'house model not available' });
    }
    let html: string;
    try {
      const st = fs.statSync(src.file);
      if (st.size > MAX_MODEL_BYTES) return res.status(413).json({ error: 'house model is too large' });
      html = fs.readFileSync(src.file, 'utf8');
    } catch {
      log('[house3d] could not read the model file');
      return res.status(404).json({ error: 'house model not available' });
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(rewriteHouse3dHtml(html));
  });

  const sendFile = (res: Response, file: string, type: string | null, cache: string) => {
    res.setHeader('Cache-Control', cache);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (type) res.setHeader('Content-Type', type);
    res.sendFile(file, { dotfiles: 'allow', cacheControl: false, lastModified: true }, (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: 'not found' });
    });
  };

  app.get('/api/house3d/vendor/three/*', (req: Request, res) => {
    const rel = (req.params as Record<string, string>)[0] ?? '';
    const r = resolveVendorFile(threeRoot, rel, f);
    if (!r.ok) return res.status(r.status).json({ error: r.error });
    sendFile(res, r.file, 'application/javascript; charset=utf-8', 'public, max-age=86400');
  });

  app.get('/api/house3d/assets/*', (req: Request, res) => {
    const src = source();
    if (!src.available || !src.dir) return res.status(404).json({ error: 'house model not available' });
    const rel = (req.params as Record<string, string>)[0] ?? '';
    const r = resolveAssetFile(src.dir, rel, f);
    if (!r.ok) return res.status(r.status).json({ error: r.error });
    sendFile(res, r.file, /\.m?js$/i.test(r.file) ? 'application/javascript; charset=utf-8' : null, 'public, max-age=300');
  });
}
