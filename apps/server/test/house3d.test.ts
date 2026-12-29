import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import {
  ConfigError,
  configuredEntities,
  liveEntityFilter,
  loadConfig,
  normalizeConfig,
  publicConfig,
  type RuntimeConfig,
} from '../src/config.js';
import {
  isInside,
  parseAllowedRoots,
  resolveAssetFile,
  resolveHouse3dFile,
  validateHouse3dPath,
  type FsLike,
} from '../src/house3d/path.js';
import {
  HOUSE3D_BRIDGE_SCRIPT,
  mapThreeCdnUrl,
  pickLightDark,
  rewriteHouse3dHtml,
  rewriteImportMapJson,
  rewriteLightDark,
  VENDOR_THREE_JSM,
  VENDOR_THREE_MAIN,
} from '../src/house3d/rewrite.js';
import { demoModelPath, resolveHouse3dSource, type House3dSettings } from '../src/house3d/source.js';
import { findThreeRoot, resolveVendorFile } from '../src/house3d/vendor.js';
import { mockHaWith, runtimeFor } from './mock-ha.js';

/* ------------------------------ fixtures ------------------------------ */

let tmp: string;
let share: string;
let outside: string;

const MODEL = `<!doctype html><html><head><title>t</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600&amp;family=Space+Grotesk&display=swap">
<style>:root{--bg:light-dark(#fff,#000)} body{color:light-dark(rgb(1, 2, 3), rgb(4, 5, 6));margin:0}</style>
<script type="importmap">{"imports":{"three":"https://unpkg.com/three@0.160.0/build/three.module.js","three/addons/":"https://unpkg.com/three@0.160.0/examples/jsm/"}}</script>
</head><body><div id="load">Loading</div><img src="floor.png"><script type="module">import * as THREE from 'three';</script></body></html>`;

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'house3d-')));
  share = path.join(tmp, 'share');
  outside = path.join(tmp, 'outside');
  fs.mkdirSync(path.join(share, 'skylight', 'textures'), { recursive: true });
  fs.mkdirSync(path.join(share, 'skylight', '.hidden'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(share, 'skylight', 'house.html'), MODEL);
  fs.writeFileSync(path.join(share, 'skylight', 'floor.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  fs.writeFileSync(path.join(share, 'skylight', 'textures', 'wood.jpg'), Buffer.from([0xff, 0xd8]));
  fs.writeFileSync(path.join(share, 'skylight', 'notes.yaml'), 'secret: 1');
  fs.writeFileSync(path.join(share, 'skylight', '.hidden', 'x.png'), 'x');
  fs.writeFileSync(path.join(share, 'secret.png'), 'parent dir');
  fs.writeFileSync(path.join(outside, 'evil.html'), '<html></html>');
  fs.writeFileSync(path.join(outside, 'evil.png'), 'x');
  fs.symlinkSync(path.join(outside, 'evil.html'), path.join(share, 'skylight', 'link.html'));
  fs.symlinkSync(path.join(outside, 'evil.png'), path.join(share, 'skylight', 'link.png'));
  fs.mkdirSync(path.join(share, 'skylight', 'dir.html'));
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const settings = (p: string, extra: Partial<House3dSettings> = {}): House3dSettings => ({
  path: p,
  allowedRoots: [share],
  demoModel: false,
  ...extra,
});

function appFor(h: House3dSettings, demo = false) {
  const rc: RuntimeConfig = { ...runtimeFor(normalizeConfig({})), demo, house3d: h };
  return createApp({ config: rc, ha: mockHaWith([]), log: () => undefined });
}

/** In-memory FsLike: files and dirs by absolute path, plus symlinks. */
function memFs(files: string[], dirs: string[], links: Record<string, string> = {}): FsLike {
  const resolve = (p: string): string => {
    for (const [from, to] of Object.entries(links)) if (isInside(p, from, '/')) return to + p.slice(from.length);
    return p;
  };
  return {
    realpathSync(p: string) {
      const r = resolve(p);
      if (!files.includes(r) && !dirs.includes(r)) throw new Error('ENOENT');
      return r;
    },
    statSync(p: string) {
      const r = resolve(p);
      if (!files.includes(r) && !dirs.includes(r)) throw new Error('ENOENT');
      return { isFile: () => files.includes(r), isDirectory: () => dirs.includes(r) };
    },
  };
}

/* --------------------------- path validation --------------------------- */

describe('house3d path validation', () => {
  it('empty = not configured', () => {
    expect(validateHouse3dPath('')).toMatchObject({ ok: false, reason: 'not-configured' });
    expect(validateHouse3dPath('   ')).toMatchObject({ ok: false, reason: 'not-configured' });
  });

  it('accepts .html/.htm inside the default roots', () => {
    expect(validateHouse3dPath('/share/skylight/house.html')).toEqual({ ok: true, path: '/share/skylight/house.html' });
    expect(validateHouse3dPath('/homeassistant/www/House.HTM')).toMatchObject({ ok: true });
    expect(validateHouse3dPath('/config/www/house.html')).toMatchObject({ ok: true });
    expect(validateHouse3dPath('/share//skylight/./house.html')).toEqual({ ok: true, path: '/share/skylight/house.html' });
  });

  it.each([
    ['relative', 'share/house.html'],
    ['dot-dot', '/share/../etc/house.html'],
    ['dot-dot at the end of a folder', '/share/skylight/../../house.html'],
    ['NUL byte', '/share/house\0.html'],
    ['backslash', '/share\\house.html'],
    ['not html', '/share/house.js'],
    ['html in the middle', '/share/house.html.txt'],
  ])('rejects %s', (_n, p) => {
    expect(validateHouse3dPath(p)).toMatchObject({ ok: false, reason: 'invalid-path' });
  });

  it('rejects paths outside the allowed roots (and prefix look-alikes)', () => {
    for (const p of ['/etc/house.html', '/data/house.html', '/sharex/house.html', '/share']) {
      expect(validateHouse3dPath(p + (p.endsWith('.html') ? '' : '.html')).ok, p).toBe(false);
    }
    expect(validateHouse3dPath('/sharex/house.html')).toMatchObject({ reason: 'outside-allowed-roots' });
  });

  it('HOUSE3D_ALLOWED_ROOTS: comma list, normalized; blank/invalid → defaults', () => {
    expect(parseAllowedRoots(undefined)).toEqual(['/share', '/homeassistant', '/config']);
    expect(parseAllowedRoots('')).toEqual(['/share', '/homeassistant', '/config']);
    expect(parseAllowedRoots(' /media/ , /srv/models ,relative, /')).toEqual(['/media', '/srv/models']);
    expect(parseAllowedRoots('relative,/')).toEqual(['/share', '/homeassistant', '/config']);
    expect(validateHouse3dPath('/media/house.html', parseAllowedRoots('/media'))).toMatchObject({ ok: true });
    expect(validateHouse3dPath('/share/house.html', parseAllowedRoots('/media'))).toMatchObject({ ok: false });
  });

  it('error messages never echo the configured path', () => {
    const r = validateHouse3dPath('/private/family/house.html');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).not.toContain('family');
  });
});

describe('resolveHouse3dFile (disk)', () => {
  it('resolves a real file inside the root', () => {
    const r = resolveHouse3dFile(path.join(share, 'skylight/house.html'), [share]);
    expect(r).toEqual({ ok: true, file: path.join(share, 'skylight/house.html'), dir: path.join(share, 'skylight') });
  });

  it('missing file → not-found; directory → not-a-file', () => {
    expect(resolveHouse3dFile(path.join(share, 'nope.html'), [share])).toMatchObject({ ok: false, reason: 'not-found' });
    expect(resolveHouse3dFile(path.join(share, 'skylight/dir.html'), [share])).toMatchObject({ reason: 'not-a-file' });
  });

  it('blocks symlinks that escape the allowed root', () => {
    expect(resolveHouse3dFile(path.join(share, 'skylight/link.html'), [share])).toMatchObject({
      ok: false,
      reason: 'outside-allowed-roots',
    });
  });

  it('/config/... falls back to /homeassistant/... when /config has no such file', () => {
    const f = memFs(['/homeassistant/www/house.html'], ['/homeassistant', '/homeassistant/www']);
    expect(resolveHouse3dFile('/config/www/house.html', undefined, f)).toEqual({
      ok: true,
      file: '/homeassistant/www/house.html',
      dir: '/homeassistant/www',
    });
  });

  it('/config/... wins when it exists', () => {
    const f = memFs(['/config/www/house.html', '/homeassistant/www/house.html'], ['/config', '/homeassistant']);
    expect(resolveHouse3dFile('/config/www/house.html', undefined, f)).toMatchObject({ file: '/config/www/house.html' });
  });

  it('the fallback still enforces realpath containment', () => {
    const f = memFs(['/etc/house.html'], ['/homeassistant', '/homeassistant/www', '/etc'], { '/homeassistant/www': '/etc' });
    expect(resolveHouse3dFile('/config/www/house.html', undefined, f)).toMatchObject({
      ok: false,
      reason: 'outside-allowed-roots',
    });
  });

  it('no fallback when /homeassistant is not an allowed root', () => {
    const f = memFs(['/homeassistant/www/house.html'], ['/homeassistant', '/config']);
    expect(resolveHouse3dFile('/config/www/house.html', ['/config'], f)).toMatchObject({ reason: 'not-found' });
  });
});

describe('resolveAssetFile', () => {
  const dir = () => path.join(share, 'skylight');
  it('serves allowed sibling files and subfolders', () => {
    expect(resolveAssetFile(dir(), 'floor.png')).toEqual({ ok: true, file: path.join(dir(), 'floor.png') });
    expect(resolveAssetFile(dir(), 'textures/wood.jpg')).toMatchObject({ ok: true });
  });
  it.each([
    ['dot-dot', '../secret.png', 400],
    ['nested dot-dot', 'textures/../../secret.png', 400],
    ['absolute', '/etc/passwd', 400],
    ['NUL', 'floor\0.png', 400],
    ['backslash', '..\\secret.png', 400],
    ['the folder itself', '', 400],
    ['hidden folder', '.hidden/x.png', 403],
    ['disallowed type', 'notes.yaml', 403],
    ['the model folder is not listable', 'textures', 403],
    ['symlink escape', 'link.png', 403],
    ['missing', 'nope.png', 404],
  ])('rejects %s', (_n, rel, status) => {
    expect(resolveAssetFile(dir(), rel)).toMatchObject({ ok: false, status });
  });
});

/* ------------------------------ rewriting ------------------------------ */

describe('mapThreeCdnUrl', () => {
  it.each([
    ['https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js', VENDOR_THREE_MAIN],
    ['https://unpkg.com/three@0.158.0/build/three.module.min.js', VENDOR_THREE_MAIN],
    ['https://esm.sh/three@0.160.0', VENDOR_THREE_MAIN],
    ['https://esm.sh/three', VENDOR_THREE_MAIN],
    ['https://cdn.skypack.dev/three@0.160.0', VENDOR_THREE_MAIN],
    ['https://cdn.jsdelivr.net/npm/three@0.160.0/+esm', VENDOR_THREE_MAIN],
    ['https://ga.jspm.io/npm:three@0.160.0/build/three.module.js', VENDOR_THREE_MAIN],
    ['https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.core.js', './vendor/three/build/three.core.js'],
    ['https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/', VENDOR_THREE_JSM],
    ['https://unpkg.com/three@0.160.0/addons/', VENDOR_THREE_JSM],
    [
      'https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/controls/OrbitControls.js',
      './vendor/three/examples/jsm/controls/OrbitControls.js',
    ],
  ])('%s', (url, want) => {
    expect(mapThreeCdnUrl(url)).toBe(want);
  });

  it('leaves other URLs alone', () => {
    expect(mapThreeCdnUrl('https://cdn.jsdelivr.net/npm/three-mesh-bvh@0.7.0/build/index.module.js')).toBeNull();
    expect(mapThreeCdnUrl('https://example.com/three.module.js')).toBeNull();
    expect(mapThreeCdnUrl('./local.js')).toBeNull();
    expect(mapThreeCdnUrl('https://unpkg.com/three@0.160.0/examples/jsm/../../evil.js')).toBeNull();
  });
});

describe('rewriteImportMapJson', () => {
  it('rewrites three + addons in imports and scopes; keeps the rest', () => {
    const out = JSON.parse(
      rewriteImportMapJson(
        JSON.stringify({
          imports: {
            three: 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js',
            'three/addons/': 'https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/',
            'three/examples/jsm/': 'https://unpkg.com/three@0.160.0/examples/jsm/',
            other: 'https://example.com/x.js',
          },
          scopes: { '/x/': { three: 'https://esm.sh/three@0.160.0' } },
        }),
      ),
    );
    expect(out.imports).toEqual({
      three: './vendor/three/build/three.module.js',
      'three/addons/': './vendor/three/examples/jsm/',
      'three/examples/jsm/': './vendor/three/examples/jsm/',
      other: 'https://example.com/x.js',
    });
    expect(out.scopes['/x/'].three).toBe('./vendor/three/build/three.module.js');
  });

  it('returns invalid JSON unchanged', () => {
    expect(rewriteImportMapJson('{ nope')).toBe('{ nope');
  });
});

describe('light-dark()', () => {
  it('pickLightDark picks the right argument, nested functions included', () => {
    expect(pickLightDark('color: light-dark(rgb(1, 2, 3), rgb(4, 5, 6))', 0)).toBe('color: rgb(1, 2, 3)');
    expect(pickLightDark('color: light-dark(rgb(1, 2, 3), rgb(4, 5, 6))', 1)).toBe('color: rgb(4, 5, 6)');
    expect(pickLightDark('border: 1px solid light-dark(#fff, #000)', 1)).toBe('border: 1px solid #000');
    expect(pickLightDark('x: light-dark(light-dark(a, b), c)', 0)).toBe('x: a');
  });

  it('rewrites to the light value plus media + data-theme overrides', () => {
    const css = rewriteLightDark(':root { --bg: light-dark(#fff, #000); color-scheme: light dark } .card, html .x { color: light-dark(red, blue) }');
    const [body, extra] = css.split('/* house3d');
    expect(body).not.toMatch(/light-dark\(/);
    expect(body).toContain('--bg: #fff');
    expect(body).toContain('color: red');
    expect(extra).toContain('@media (prefers-color-scheme: dark){');
    expect(extra).toMatch(/@media \(prefers-color-scheme: dark\)\{\n:root\{--bg: #000\}\n\.card, html \.x\{color: blue\}\n\}/);
    expect(extra).toContain(':root[data-theme="dark"]{--bg: #000}');
    expect(extra).toContain(':root[data-theme="dark"] .card, html[data-theme="dark"] .x{color: blue}');
    expect(extra).toContain(':root[data-theme="light"]{--bg: #fff}');
    expect(extra).toContain(':root[data-theme="light"] .card, html[data-theme="light"] .x{color: red}');
    expect(css).not.toMatch(/light-dark\(/);
  });

  it('keeps @media wrappers and leaves CSS without light-dark untouched', () => {
    const css = rewriteLightDark('@media (min-width: 600px) { .a { color: light-dark(red, blue) } }');
    expect(css).toContain('@media (prefers-color-scheme: dark){\n@media (min-width: 600px){.a{color: blue}}\n}');
    expect(css).toContain('@media (min-width: 600px){:root[data-theme="dark"] .a{color: blue}}');
    const plain = '.a { color: red } /* c */';
    expect(rewriteLightDark(plain)).toBe(plain);
  });
});

describe('rewriteHouse3dHtml', () => {
  const out = rewriteHouse3dHtml(MODEL);

  it('import map → local relative vendor URLs', () => {
    const map = /<script type="importmap">([\s\S]*?)<\/script>/.exec(out)![1]!;
    expect(JSON.parse(map).imports).toEqual({
      three: './vendor/three/build/three.module.js',
      'three/addons/': './vendor/three/examples/jsm/',
    });
    expect(out).not.toMatch(/unpkg\.com|jsdelivr/);
  });

  it('strips Google Fonts and aliases the families to local fonts', () => {
    expect(out).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com/);
    expect(out).toContain('@font-face{font-family:"Inter";src:local("Inter"), local("Roboto")');
    expect(out).toContain('font-family:"Space Grotesk"');
    expect(out).toContain('--house3d-sans:');
  });

  it('strips @import of Google Fonts inside <style>', () => {
    const r = rewriteHouse3dHtml(`<head><style>@import url('https://fonts.googleapis.com/css2?family=Roboto+Slab'); a{b:c}</style></head>`);
    expect(r).not.toContain('googleapis');
    expect(r).toContain('font-family:"Roboto Slab"');
  });

  it('rewrites light-dark() in <style>', () => {
    expect(out).not.toMatch(/light-dark\(/);
    expect(out).toContain('--bg:#fff');
    expect(out).toContain(':root[data-theme="dark"]{--bg:#000}');
  });

  it('injects polyfills, the WebGL2 check, the bridge and touch CSS before any module script', () => {
    const bridge = out.indexOf('data-house3d="bridge"');
    expect(bridge).toBeGreaterThan(-1);
    expect(bridge).toBeLessThan(out.indexOf('type="importmap"'));
    expect(bridge).toBeLessThan(out.indexOf('type="module"'));
    expect(bridge).toBeGreaterThan(out.indexOf('<head>'));
    for (const s of [
      "'at'",
      "'findLast'",
      "'findLastIndex'",
      "'hasOwn'",
      'structuredClone',
      "getContext('webgl2')",
      'webgl2-unavailable',
      '3D view is not supported on this device (WebGL2 unavailable)',
      'house3d:pause',
      'house3d:resume',
      'house3d:activity',
      'house3d:ready',
      'house3d:state',
      'visibilitychange',
      '.lbl',
    ]) {
      expect(out, s).toContain(s);
    }
    expect(out).toContain('html, body, #c, canvas { touch-action: none; }');
    expect(out).toContain('.lbl.house3d-lbl-active');
  });

  it('relative asset URLs → assets/; absolute, data and vendor URLs untouched', () => {
    expect(out).toContain('<img src="assets/floor.png">');
    const r = rewriteHouse3dHtml(
      `<html><body><img src="./a/b.png"><img src="data:image/png;base64,x"><img src="/x.png"><script src="vendor/x.js"></script><link rel="icon" href="https://e.com/i.png"><a href="page.html">x</a><style>.x{background:url('tex.jpg')}</style></body></html>`,
    );
    expect(r).toContain('src="assets/a/b.png"');
    expect(r).toContain('src="data:image/png;base64,x"');
    expect(r).toContain('src="/x.png"');
    expect(r).toContain('src="vendor/x.js"');
    expect(r).toContain('href="https://e.com/i.png"');
    expect(r).toContain('<a href="page.html">');
    expect(r).toContain("url('assets/tex.jpg')");
  });

  it('works without <head> and rewrites CDN URLs in inline module scripts', () => {
    const r = rewriteHouse3dHtml(
      `<!doctype html><html><body><script type="module">import * as T from "https://unpkg.com/three@0.160.0/build/three.module.js";</script></body></html>`,
    );
    expect(r).toMatch(/^<!doctype html><html>\n<head>\n<script data-house3d="bridge">/);
    expect(r).toContain('import * as T from "./vendor/three/build/three.module.js"');
  });
});

/* ------------------------- injected bridge script ------------------------- */

/** A fake Lights toggle: click flips aria-pressed (or does nothing when `stuck`). */
function fakeToggle(pressed = false, stuck = false) {
  const attrs: Record<string, string> = { 'aria-pressed': String(pressed) };
  const btn = {
    clicks: 0,
    getAttribute: (k: string): string | null => attrs[k] ?? null,
    click() {
      btn.clicks++;
      if (!stuck) attrs['aria-pressed'] = attrs['aria-pressed'] === 'true' ? 'false' : 'true';
    },
    get pressed() {
      return attrs['aria-pressed'];
    },
  };
  return btn;
}
type FakeToggle = ReturnType<typeof fakeToggle>;

function runBridge({ webgl2 = true, hidden = false } = {}) {
  const dom: { lit: FakeToggle | null; dataToggle: FakeToggle | null } = { lit: null, dataToggle: null };
  type L = (ev: Record<string, unknown>) => void;
  const winL: Record<string, L[]> = {};
  const docL: Record<string, L[]> = {};
  const posted: Array<Record<string, unknown>> = [];
  const frames = new Map<number, (t: number) => void>();
  let seq = 0;
  const parent = { postMessage: (m: Record<string, unknown>) => posted.push(m) };
  const appended: Array<{ id: string; textContent: string }> = [];
  const load = { style: { display: '' } };
  const doc = {
    hidden,
    readyState: 'loading',
    body: { appendChild: (el: { id: string; textContent: string }) => appended.push(el) },
    addEventListener: (t: string, f: L) => (docL[t] ??= []).push(f),
    createElement: (tag: string) =>
      tag === 'canvas'
        ? { getContext: (k: string) => (k === 'webgl2' && webgl2 ? { getExtension: () => null } : null) }
        : { id: '', textContent: '', setAttribute: () => undefined },
    getElementById: (id: string) =>
      id === 'load' ? load : id === 'lit' ? dom.lit : (appended.find((a) => a.id === id) ?? null),
    querySelector: (sel: string) => (sel === '[data-lights-toggle]' ? dom.dataToggle : null),
    querySelectorAll: () => [],
  };
  const win: Record<string, unknown> = {
    parent,
    requestAnimationFrame: (cb: (t: number) => void) => {
      frames.set(++seq, cb);
      return seq;
    },
    cancelAnimationFrame: (id: number) => frames.delete(id),
    addEventListener: (t: string, f: L) => (winL[t] ??= []).push(f),
    structuredClone: undefined,
  };
  new Function('window', 'document', 'location', HOUSE3D_BRIDGE_SCRIPT)(win, doc, { origin: 'http://dash.local' });
  const fire = (t: string, ev: Record<string, unknown> = {}) => (winL[t] ?? []).forEach((f) => f({ type: t, ...ev }));
  const fireDoc = (t: string) => (docL[t] ?? []).forEach((f) => f({ type: t }));
  const flush = () => {
    const cbs = [...frames.values()];
    frames.clear();
    cbs.forEach((cb) => cb(16));
  };
  const lights = (data: Record<string, unknown>) => fire('message', { source: parent, data });
  return { win, doc, dom, posted, frames, fire, fireDoc, flush, parent, appended, load, lights };
}

describe('house3d bridge script (iframe side)', () => {
  it('gates requestAnimationFrame on pause/resume from the parent only', () => {
    const b = runBridge();
    const raf = b.win.requestAnimationFrame as (cb: () => void) => number;
    let calls = 0;
    const loop = () => {
      calls++;
      raf(loop);
    };
    raf(loop);
    expect(b.frames.size).toBe(1);
    b.flush();
    expect(calls).toBe(1);

    b.fire('message', { source: {}, data: { type: 'house3d:pause' } }); // not the parent: ignored
    expect(b.frames.size).toBe(1);

    b.fire('message', { source: b.parent, data: { type: 'house3d:pause' } });
    expect(b.frames.size).toBe(0); // the scheduled frame was cancelled and queued
    expect(b.posted).toContainEqual({ type: 'house3d:state', paused: true });
    b.flush();
    expect(calls).toBe(1);

    b.fire('message', { source: b.parent, data: { type: 'house3d:resume' } });
    expect(b.frames.size).toBe(1);
    expect(b.posted.at(-1)).toEqual({ type: 'house3d:state', paused: false });
    b.flush();
    expect(calls).toBe(2);
  });

  it('cancelAnimationFrame drops queued callbacks', () => {
    const b = runBridge();
    const raf = b.win.requestAnimationFrame as (cb: () => void) => number;
    const caf = b.win.cancelAnimationFrame as (id: number) => void;
    b.fire('message', { source: b.parent, data: { type: 'house3d:pause' } });
    let ran = false;
    const id = raf(() => (ran = true));
    caf(id);
    b.fire('message', { source: b.parent, data: { type: 'house3d:resume' } });
    b.flush();
    expect(ran).toBe(false);
  });

  it('pauses while the document is hidden', () => {
    const b = runBridge();
    const raf = b.win.requestAnimationFrame as (cb: () => void) => number;
    raf(() => undefined);
    b.doc.hidden = true;
    b.fireDoc('visibilitychange');
    expect(b.frames.size).toBe(0);
    b.doc.hidden = false;
    b.fireDoc('visibilitychange');
    expect(b.frames.size).toBe(1);
  });

  it('forwards activity (throttled) and posts ready', () => {
    const b = runBridge();
    b.fire('pointerdown', { clientX: 1, clientY: 1 });
    b.fire('pointerdown', { clientX: 1, clientY: 1 }); // throttled
    expect(b.posted.filter((m) => m.type === 'house3d:activity')).toHaveLength(1);
    b.fireDoc('DOMContentLoaded');
    expect(b.posted).toContainEqual({ type: 'house3d:ready', webgl2: true });
  });

  it('defines missing polyfills on the window (structuredClone)', () => {
    const b = runBridge();
    const clone = b.win.structuredClone as (v: unknown) => unknown;
    const src = { a: [1, { b: new Date(0) }], m: new Map([[1, new Set([2])]]) };
    const c = clone(src) as typeof src;
    expect(c).toEqual(src);
    expect(c).not.toBe(src);
    expect(c.a[1]).not.toBe(src.a[1]);
    expect(() => clone({ f: () => 1 })).toThrow();
  });

  it('lights: clicks #lit until aria-pressed matches, both message types, only from the parent', () => {
    const b = runBridge();
    const lit = fakeToggle(false);
    b.dom.lit = lit;
    b.lights({ type: 'lights', on: true });
    expect(lit.pressed).toBe('true');
    expect(lit.clicks).toBe(1);
    b.lights({ type: 'lights', on: true }); // already on: no click
    expect(lit.clicks).toBe(1);
    b.lights({ type: 'house3d:lights', on: false });
    expect(lit.pressed).toBe('false');
    expect(lit.clicks).toBe(2);
    b.fire('message', { source: {}, data: { type: 'lights', on: true } }); // not the parent
    expect(lit.pressed).toBe('false');
    b.lights({ type: 'lights', on: 1 }); // Boolean(on)
    expect(lit.pressed).toBe('true');
  });

  it('lights: anything but aria-pressed="true" counts as off', () => {
    const b = runBridge();
    const lit = fakeToggle(false);
    b.dom.lit = lit;
    lit.getAttribute = () => null; // no attribute: off; the click can't change it
    b.lights({ type: 'lights', on: false });
    expect(lit.clicks).toBe(0);
    const mixed = fakeToggle(false);
    mixed.getAttribute = () => 'mixed';
    b.dom.lit = mixed;
    b.lights({ type: 'lights', on: false });
    expect(mixed.clicks).toBe(0);
  });

  it('lights: the click loop is bounded (a toggle that never changes gets at most 4 clicks)', () => {
    const b = runBridge();
    const lit = fakeToggle(false, true);
    b.dom.lit = lit;
    b.lights({ type: 'lights', on: true });
    expect(lit.clicks).toBe(4);
  });

  it('lights: falls back to [data-lights-toggle]', () => {
    const b = runBridge();
    const t = fakeToggle(true);
    b.dom.dataToggle = t;
    b.lights({ type: 'lights', on: false });
    expect(t.pressed).toBe('false');
  });

  it('lights: before the toggle exists the wanted state is kept and applied when the DOM is ready', () => {
    const b = runBridge();
    b.lights({ type: 'lights', on: true }); // no button yet
    const lit = fakeToggle(false);
    b.dom.lit = lit;
    expect(lit.clicks).toBe(0);
    b.fireDoc('DOMContentLoaded');
    expect(lit.pressed).toBe('true');
    expect(b.posted).toContainEqual({ type: 'house3d:ready', webgl2: true });
    b.fire('load'); // idempotent
    expect(lit.clicks).toBe(1);
  });

  it('lights: no message = the model keeps its own state', () => {
    const b = runBridge();
    const lit = fakeToggle(true);
    b.dom.lit = lit;
    b.fireDoc('DOMContentLoaded');
    expect(lit.clicks).toBe(0);
  });

  it('without WebGL2: error to the parent, #load hidden, message shown, never renders', () => {
    const b = runBridge({ webgl2: false });
    expect(b.posted).toContainEqual({ type: 'house3d:error', reason: 'webgl2-unavailable' });
    b.fireDoc('DOMContentLoaded');
    expect(b.load.style.display).toBe('none');
    expect(b.appended[0]!.textContent).toBe('3D view is not supported on this device (WebGL2 unavailable)');
    (b.win.requestAnimationFrame as (cb: () => void) => number)(() => undefined);
    expect(b.frames.size).toBe(0);
  });
});

/* ------------------------------- vendor ------------------------------- */

describe('vendored three', () => {
  const root = findThreeRoot();

  it('is installed at the pinned version', () => {
    expect(root).not.toBeNull();
    expect(JSON.parse(fs.readFileSync(path.join(root!, 'package.json'), 'utf8')).version).toBe('0.160.0');
  });

  it('resolveVendorFile allowlist', () => {
    expect(resolveVendorFile(root, 'build/three.module.js')).toMatchObject({ ok: true });
    expect(resolveVendorFile(root, 'examples/jsm/controls/OrbitControls.js')).toMatchObject({ ok: true });
    expect(resolveVendorFile(root, 'build/three.cjs')).toMatchObject({ ok: false, status: 403 });
    expect(resolveVendorFile(root, 'package.json')).toMatchObject({ ok: false, status: 403 });
    expect(resolveVendorFile(root, 'src/Three.js')).toMatchObject({ ok: false, status: 403 });
    expect(resolveVendorFile(root, 'examples/jsm/../../package.js')).toMatchObject({ ok: false, status: 400 });
    expect(resolveVendorFile(root, 'build/three.core.js')).toMatchObject({ ok: false, status: 404 }); // not in 0.160
    expect(resolveVendorFile(null, 'build/three.module.js')).toMatchObject({ ok: false, status: 404 });
  });

  it('GET /api/house3d/vendor/three/* serves JS with long caching', async () => {
    const app = appFor(settings(''));
    const res = await request(app).get('/api/house3d/vendor/three/build/three.module.js').expect(200);
    expect(res.headers['content-type']).toBe('application/javascript; charset=utf-8');
    expect(res.headers['cache-control']).toBe('public, max-age=86400');
    expect(res.text).toContain('REVISION');
    const addon = await request(app).get('/api/house3d/vendor/three/examples/jsm/renderers/CSS2DRenderer.js').expect(200);
    expect(addon.text).toContain('CSS2DObject');
  });

  it.each([
    ['/api/house3d/vendor/three/package.json', 403],
    ['/api/house3d/vendor/three/build/three.cjs', 403],
    ['/api/house3d/vendor/three/examples/jsm/%2e%2e/%2e%2e/package.js', 400],
    ['/api/house3d/vendor/three/examples/jsm/controls/OrbitControls.js%00.js', 400],
    ['/api/house3d/vendor/three/examples/jsm/nope.js', 404],
  ])('rejects %s', async (url, status) => {
    const res = await request(appFor(settings(''))).get(url);
    expect(res.status).toBe(status);
  });
});

/* ------------------------------- routes ------------------------------- */

describe('house3d routes', () => {
  it('unconfigured (non-demo): status + 404 model', async () => {
    const app = appFor(settings(''));
    expect((await request(app).get('/api/house3d/status').expect(200)).body).toEqual({
      configured: false,
      available: false,
      demo: false,
      reason: 'not-configured',
    });
    const m = await request(app).get('/api/house3d/model').expect(404);
    expect(m.body.error).toBeTruthy();
    await request(app).get('/api/house3d/assets/floor.png').expect(404);
  });

  it('configured but missing', async () => {
    const app = appFor(settings(path.join(share, 'missing.html')));
    const s = (await request(app).get('/api/house3d/status').expect(200)).body;
    expect(s).toEqual({ configured: true, available: false, demo: false, reason: 'not-found' });
    await request(app).get('/api/house3d/model').expect(404);
  });

  it('configured outside the roots / via an escaping symlink', async () => {
    for (const p of [path.join(outside, 'evil.html'), path.join(share, 'skylight/link.html')]) {
      const s = (await request(appFor(settings(p))).get('/api/house3d/status').expect(200)).body;
      expect(s).toMatchObject({ configured: true, available: false, reason: 'outside-allowed-roots' });
      await request(appFor(settings(p))).get('/api/house3d/model').expect(404);
    }
  });

  it('valid: status, rewritten model, sibling assets', async () => {
    const app = appFor(settings(path.join(share, 'skylight/house.html')));
    const s = (await request(app).get('/api/house3d/status').expect(200)).body;
    expect(s).toEqual({ configured: true, available: true, demo: false });
    expect(JSON.stringify(s)).not.toContain(share);

    const m = await request(app).get('/api/house3d/model').expect(200);
    expect(m.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(m.headers['cache-control']).toBe('no-store');
    expect(m.text).toContain('./vendor/three/build/three.module.js');
    expect(m.text).toContain('data-house3d="bridge"');

    const a = await request(app).get('/api/house3d/assets/floor.png').expect(200);
    expect(a.headers['content-type']).toBe('image/png');
    await request(app).get('/api/house3d/assets/textures/wood.jpg').expect(200);
  });

  it.each([
    ['/api/house3d/assets/%2e%2e/secret.png', 400],
    ['/api/house3d/assets/textures/%2e%2e/%2e%2e/secret.png', 400],
    ['/api/house3d/assets/..%2fsecret.png', 400],
    ['/api/house3d/assets/notes.yaml', 403],
    ['/api/house3d/assets/.hidden/x.png', 403],
    ['/api/house3d/assets/link.png', 403],
    ['/api/house3d/assets/house.html', 403],
    ['/api/house3d/assets/', 400],
  ])('asset route rejects %s', async (url, status) => {
    const app = appFor(settings(path.join(share, 'skylight/house.html')));
    expect((await request(app).get(url)).status).toBe(status);
  });

  it('demo mode serves the bundled stand-in model through the full pipeline', async () => {
    const app = appFor(settings('', { demoModel: true }), true);
    expect((await request(app).get('/api/house3d/status').expect(200)).body).toEqual({
      configured: false,
      available: true,
      demo: true,
    });
    const m = await request(app).get('/api/house3d/model').expect(200);
    expect(m.text).toContain('Living Room');
    expect(m.text).toContain('Kitchen');
    expect(m.text).toContain('Bedroom');
    expect(m.text).not.toMatch(/cdn\.jsdelivr\.net|fonts\.googleapis\.com|fonts\.gstatic\.com|light-dark\(/);
    expect(m.text).toContain('"three": "./vendor/three/build/three.module.js"');
    expect(m.text).toContain('"three/addons/": "./vendor/three/examples/jsm/"');
    expect(m.text).toContain('setAnimationLoop');
    // The Lights toggle the bridge drives (house3d_lights_entity).
    expect(m.text).toContain('<button id="lit" aria-pressed="false">Lights</button>');
  });

  it('a configured path wins over the demo model', async () => {
    const app = appFor(settings(path.join(share, 'missing.html'), { demoModel: true }), true);
    expect((await request(app).get('/api/house3d/status')).body).toMatchObject({ configured: true, demo: false });
  });

  it('every import in the demo model resolves to an allowlisted vendor file', () => {
    const html = rewriteHouse3dHtml(fs.readFileSync(demoModelPath(), 'utf8'));
    const root = findThreeRoot();
    const specifiers = [...html.matchAll(/from '([^']+)'/g)].map((m) => m[1]!);
    expect(specifiers).toEqual(['three', 'three/addons/controls/OrbitControls.js', 'three/addons/renderers/CSS2DRenderer.js']);
    for (const s of specifiers) {
      const rel = s === 'three' ? 'build/three.module.js' : 'examples/jsm/' + s.slice('three/addons/'.length);
      expect(resolveVendorFile(root, rel), s).toMatchObject({ ok: true });
    }
  });
});

/* ------------------------------- config ------------------------------- */

describe('house3d config', () => {
  it('house3d_path defaults to "" and is trimmed; null is blank', () => {
    expect(normalizeConfig({}).house3dPath).toBe('');
    expect(normalizeConfig({ house3d_path: null }).house3dPath).toBe('');
    expect(normalizeConfig({ house3d_path: ' /share/house.html ' }).house3dPath).toBe('/share/house.html');
  });

  it('house3d_lights_entity: optional entity id of any domain, blank = none, read-only', () => {
    expect(normalizeConfig({}).house3dLightsEntity).toBeNull();
    expect(normalizeConfig({ house3d_lights_entity: '' }).house3dLightsEntity).toBeNull();
    expect(normalizeConfig({ house3d_lights_entity: null }).house3dLightsEntity).toBeNull();
    expect(normalizeConfig({ house3d_lights_entity: ' light.living_room ' }).house3dLightsEntity).toBe('light.living_room');
    expect(normalizeConfig({ house3d_lights_entity: 'input_boolean.night_mode' }).house3dLightsEntity).toBe(
      'input_boolean.night_mode',
    );
    expect(() => normalizeConfig({ house3d_lights_entity: 'not an entity' })).toThrow(ConfigError);

    const d = normalizeConfig({ house3d_lights_entity: 'light.living_room' });
    expect(liveEntityFilter(d)('light.living_room')).toBe(true);
    // Streamed for display only: not callable through /api/ha/service.
    expect(configuredEntities(d).has('light.living_room')).toBe(false);
    expect(publicConfig(runtimeFor(d)).house3d_lights_entity).toBe('light.living_room');
    expect(publicConfig(runtimeFor(normalizeConfig({}))).house3d_lights_entity).toBe('');
  });

  const load = (env: Record<string, string>) => loadConfig({ env, cwd: tmp, fileExists: () => false });

  it('demo mode enables the stand-in model unless HOUSE3D_DISABLE_DEMO=1', () => {
    expect(load({}).house3d).toEqual({ path: '', allowedRoots: ['/share', '/homeassistant', '/config'], demoModel: true });
    expect(load({ HOUSE3D_DISABLE_DEMO: '1' }).house3d.demoModel).toBe(false);
    expect(load({ HA_URL: 'http://homeassistant.local:8123', HA_TOKEN: 't' }).house3d.demoModel).toBe(false);
  });

  it('HOUSE3D_PATH and HOUSE3D_ALLOWED_ROOTS override', () => {
    const rc = load({ HOUSE3D_PATH: '/media/house.html', HOUSE3D_ALLOWED_ROOTS: '/media' });
    expect(rc.house3d.path).toBe('/media/house.html');
    expect(rc.house3d.allowedRoots).toEqual(['/media']);
  });

  it('/api/config exposes only the status, never the path', async () => {
    const p = path.join(share, 'skylight/house.html');
    const rc: RuntimeConfig = { ...runtimeFor(normalizeConfig({ house3d_path: p })), house3d: settings(p) };
    expect(publicConfig(rc).house3d).toEqual({ configured: true, available: true, demo: false });
    const res = await request(createApp({ config: rc, ha: mockHaWith([]), log: () => undefined })).get('/api/config');
    expect(res.body.house3d).toEqual({ configured: true, available: true, demo: false });
    expect(JSON.stringify(res.body)).not.toContain(share);
    expect(publicConfig(runtimeFor(normalizeConfig({}))).house3d).toEqual({ configured: false, available: false, demo: false });
  });

  it('resolveHouse3dSource: demo flag only applies when the demo file exists', () => {
    expect(resolveHouse3dSource(settings('', { demoModel: true }), fs, path.join(tmp, 'none.html'))).toMatchObject({
      available: false,
      demo: false,
    });
  });
});
