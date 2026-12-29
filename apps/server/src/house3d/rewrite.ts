/**
 * Rewrites a user-supplied 3D house HTML model so it runs offline on the
 * kiosk tablets (Chrome 95 / WebView 109):
 *
 * - CDN Three.js in import maps (and inline module scripts) → the vendored
 *   copy at `./vendor/three/...` (relative to /api/house3d/model, so it
 *   resolves to /api/house3d/vendor/three/... directly and under HA ingress).
 * - Google Fonts links/imports removed; the requested families are aliased to
 *   local system fonts.
 * - CSS `light-dark(a, b)` (Chrome 123+) → `a` plus prefers-color-scheme /
 *   `:root[data-theme]` overrides.
 * - Relative src/href and CSS url() → `assets/...` (served from the model's folder).
 * - A head script with guarded polyfills, a WebGL2 check and the parent
 *   bridge (pause/resume of requestAnimationFrame, activity forwarding,
 *   label tap highlight, `lights` → the model's Lights toggle), plus
 *   touch-action CSS.
 *
 * Pure string processing (no DOM): models are small, hand-written pages.
 */

export const VENDOR_THREE_MAIN = './vendor/three/build/three.module.js';
export const VENDOR_THREE_CORE = './vendor/three/build/three.core.js';
export const VENDOR_THREE_JSM = './vendor/three/examples/jsm/';

const CDN_THREE_RE =
  /^(?:https?:)?\/\/(?:cdn\.jsdelivr\.net\/npm\/|unpkg\.com\/|esm\.sh\/|cdn\.skypack\.dev\/|ga\.jspm\.io\/npm:)three(?:@[^/?#]*)?(\/[^?#]*)?(?:[?#].*)?$/i;

/**
 * Map a CDN Three.js URL to the vendored copy; null when the URL isn't a
 * recognized Three.js CDN URL (left unchanged).
 */
export function mapThreeCdnUrl(url: string): string | null {
  const m = CDN_THREE_RE.exec(url.trim());
  if (!m) return null;
  const sub = m[1] ?? '';
  if (sub === '' || sub === '/' || sub === '/+esm' || /^\/build\/three(?:\.module)?(?:\.min)?\.js$/.test(sub)) {
    return VENDOR_THREE_MAIN;
  }
  if (/^\/build\/three\.core(?:\.min)?\.js$/.test(sub)) return VENDOR_THREE_CORE;
  if (sub === '/addons' || sub === '/addons/+esm') return VENDOR_THREE_JSM + 'Addons.js';
  const jsm = /^\/(?:examples\/jsm|addons)\/(.*)$/.exec(sub);
  if (jsm) {
    const rest = (jsm[1] ?? '').replace(/\/\+esm$/, '');
    if (rest.split('/').some((s) => s === '..')) return null;
    return VENDOR_THREE_JSM + rest;
  }
  return null;
}

/* ------------------------------ import maps ------------------------------ */

const SCRIPT_RE = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const TYPE_ATTR_RE = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

function scriptType(attrs: string): string {
  const m = TYPE_ATTR_RE.exec(attrs);
  return (m ? (m[1] ?? m[2] ?? m[3] ?? '') : '').trim().toLowerCase();
}

function mapSpecifiers(map: unknown): void {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return;
  const rec = map as Record<string, unknown>;
  for (const [k, v] of Object.entries(rec)) {
    if (typeof v !== 'string') continue;
    const mapped = mapThreeCdnUrl(v);
    if (mapped === null) continue;
    // A prefix key ("three/addons/") needs a prefix target.
    if (k.endsWith('/') && !mapped.endsWith('/')) continue;
    rec[k] = mapped;
  }
}

/** Rewrite one import map JSON text; unparsable maps are returned unchanged. */
export function rewriteImportMapJson(text: string): string {
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    return text;
  }
  if (!obj || typeof obj !== 'object') return text;
  const o = obj as { imports?: unknown; scopes?: unknown };
  mapSpecifiers(o.imports);
  if (o.scopes && typeof o.scopes === 'object') {
    for (const scope of Object.values(o.scopes as Record<string, unknown>)) mapSpecifiers(scope);
  }
  return `\n${JSON.stringify(obj, null, 2)}\n`;
}

const QUOTED_CDN_RE =
  /(['"`])((?:https?:)?\/\/(?:cdn\.jsdelivr\.net\/npm\/|unpkg\.com\/|esm\.sh\/|cdn\.skypack\.dev\/|ga\.jspm\.io\/npm:)three\b[^'"`\s]*)\1/gi;

function rewriteScripts(html: string): string {
  return html.replace(SCRIPT_RE, (whole, attrs: string, body: string) => {
    const type = scriptType(attrs);
    if (type === 'importmap') return `<script${attrs}>${rewriteImportMapJson(body)}</script>`;
    if (type === 'module') {
      const next = body.replace(QUOTED_CDN_RE, (q, quote: string, url: string) => {
        const mapped = mapThreeCdnUrl(url);
        return mapped ? `${quote}${mapped}${quote}` : q;
      });
      return next === body ? whole : `<script${attrs}>${next}</script>`;
    }
    return whole;
  });
}

/* --------------------------------- fonts --------------------------------- */

const GOOGLE_FONTS_RE = /fonts\.(?:googleapis|gstatic)\.com/i;
const LINK_RE = /<link\b[^>]*>/gi;
const CSS_FONT_IMPORT_RE = /@import\s+(?:url\(\s*)?(['"]?)([^'")]*fonts\.(?:googleapis|gstatic)\.com[^'")]*)\1\s*\)?[^;]*;?/gi;
const FAMILY_NAME_RE = /^[A-Za-z0-9 ]{1,60}$/;

function familiesFromUrl(href: string, out: Set<string>): void {
  const q = href.replace(/&amp;/gi, '&').split('?')[1];
  if (!q) return;
  for (const fam of new URLSearchParams(q).getAll('family')) {
    for (const part of fam.split('|')) {
      const name = part.split(':')[0]!.trim();
      if (FAMILY_NAME_RE.test(name)) out.add(name);
    }
  }
}

function hrefOf(tag: string): string {
  const m = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : '';
}

/** Remove Google Fonts <link>s (stylesheet + preconnect); returns the requested families. */
export function stripGoogleFonts(html: string): { html: string; families: string[] } {
  const families = new Set<string>();
  const out = html.replace(LINK_RE, (tag) => {
    if (!GOOGLE_FONTS_RE.test(tag)) return tag;
    familiesFromUrl(hrefOf(tag), families);
    return '';
  });
  return { html: out, families: [...families] };
}

function stripCssFontImports(css: string, families: Set<string>): string {
  return css.replace(CSS_FONT_IMPORT_RE, (_m, _q, url: string) => {
    familiesFromUrl(url, families);
    return '';
  });
}

const SYSTEM_SANS = `system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Helvetica Neue", Arial, sans-serif`;
const LOCAL_SANS = ['Roboto', 'Noto Sans', 'Segoe UI', 'Helvetica Neue', 'Arial'];

function fontFallbackCss(families: string[]): string {
  const faces = families.map((f) => {
    const src = [f, ...LOCAL_SANS.filter((l) => l !== f)].map((l) => `local("${l}")`).join(', ');
    return `@font-face{font-family:"${f}";src:${src};font-weight:100 900;font-style:normal;font-display:swap}`;
  });
  return [`:root{--house3d-sans:${SYSTEM_SANS}}`, ...faces].join('\n');
}

/* ------------------------------ light-dark() ------------------------------ */

/** Index of the `)` matching the `(` at `open`, or -1. Skips quoted strings. */
function matchParen(s: string, open: number): number {
  let depth = 0;
  let quote = '';
  for (let i = open; i < s.length; i++) {
    const ch = s[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Split on `sep` at paren depth 0, outside strings. */
function splitTop(s: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (ch === sep && depth === 0) {
      parts.push(s.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(s.slice(start));
  return parts;
}

/** Replace every `light-dark(a, b)` in `value` with `a` (which = 0) or `b` (which = 1). */
export function pickLightDark(value: string, which: 0 | 1): string {
  const re = /(^|[^\w-])light-dark\(/gi;
  let out = '';
  let pos = 0;
  let m: RegExpExecArray | null;
  re.lastIndex = 0;
  while ((m = re.exec(value))) {
    const start = m.index + m[1]!.length;
    const open = start + 'light-dark'.length;
    const close = matchParen(value, open);
    if (close < 0) break;
    const args = splitTop(value.slice(open + 1, close), ',');
    if (args.length !== 2) {
      re.lastIndex = close + 1;
      continue;
    }
    out += value.slice(pos, start) + pickLightDark(args[which]!.trim(), which);
    pos = close + 1;
    re.lastIndex = pos;
  }
  return out + value.slice(pos);
}

const HAS_LD_RE = /(^|[^\w-])light-dark\(/i;

interface LdOverride {
  wrap: string[];
  selector: string;
  light: string[];
  dark: string[];
}

function themed(selector: string, theme: 'light' | 'dark'): string {
  const attr = `[data-theme="${theme}"]`;
  return splitTop(selector, ',')
    .map((raw) => {
      const p = raw.trim();
      if (/^:root(?![\w-])/i.test(p)) return `:root${attr}${p.slice(5)}`;
      if (/^html(?![\w-])/i.test(p)) return `html${attr}${p.slice(4)}`;
      return `:root${attr} ${p}`;
    })
    .join(', ');
}

/** Find the `}` closing the block whose `{` is at `open` (strings skipped). */
function matchBrace(s: string, open: number): number {
  let depth = 0;
  let quote = '';
  for (let i = open; i < s.length; i++) {
    const ch = s[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Next `{` or `;` outside strings/parens from `from`, or -1. */
function nextStop(s: string, from: number): number {
  let depth = 0;
  let quote = '';
  for (let i = from; i < s.length; i++) {
    const ch = s[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (depth === 0 && (ch === '{' || ch === ';')) return i;
  }
  return -1;
}

const GROUPING_AT_RE = /^@(?:media|supports|layer|document)\b/i;

function walkCss(css: string, wrap: string[], overrides: LdOverride[]): string {
  let out = '';
  let pos = 0;
  while (pos < css.length) {
    const stop = nextStop(css, pos);
    if (stop < 0) {
      out += css.slice(pos);
      break;
    }
    if (css[stop] === ';') {
      out += css.slice(pos, stop + 1);
      pos = stop + 1;
      continue;
    }
    const close = matchBrace(css, stop);
    if (close < 0) {
      out += css.slice(pos);
      break;
    }
    const prelude = css.slice(pos, stop);
    const block = css.slice(stop + 1, close);
    const head = prelude.trim();
    if (GROUPING_AT_RE.test(head)) {
      out += `${prelude}{${walkCss(block, [...wrap, head], overrides)}}`;
    } else if (head.startsWith('@')) {
      // @keyframes, @font-face, @page …: no selector to theme, use the light value.
      out += `${prelude}{${HAS_LD_RE.test(block) ? pickLightDark(block, 0) : block}}`;
    } else if (HAS_LD_RE.test(block)) {
      const light: string[] = [];
      const dark: string[] = [];
      const decls = splitTop(block, ';').map((d) => {
        if (!HAS_LD_RE.test(d)) return d;
        const l = pickLightDark(d, 0);
        light.push(l.trim());
        dark.push(pickLightDark(d, 1).trim());
        return l;
      });
      overrides.push({ wrap, selector: head, light, dark });
      out += `${prelude}{${decls.join(';')}}`;
    } else {
      out += `${prelude}{${block}}`;
    }
    pos = close + 1;
  }
  return out;
}

function wrapIn(wrap: string[], inner: string): string {
  return wrap.reduceRight((acc, w) => `${w}{${acc}}`, inner);
}

/**
 * Chrome < 123 drops declarations using `light-dark()`. Replace them with the
 * light value and append overrides: dark for `prefers-color-scheme: dark`,
 * then `:root[data-theme="dark"]` / `:root[data-theme="light"]` (higher
 * specificity, so an explicit theme toggle wins over the media query).
 */
export function rewriteLightDark(css: string): string {
  if (!HAS_LD_RE.test(css)) return css;
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const overrides: LdOverride[] = [];
  const body = walkCss(clean, [], overrides);
  if (!overrides.length) return body;
  const media = overrides.map((o) => wrapIn(o.wrap, `${o.selector}{${o.dark.join(';')}}`)).join('\n');
  const dark = overrides.map((o) => wrapIn(o.wrap, `${themed(o.selector, 'dark')}{${o.dark.join(';')}}`)).join('\n');
  const light = overrides.map((o) => wrapIn(o.wrap, `${themed(o.selector, 'light')}{${o.light.join(';')}}`)).join('\n');
  return `${body}\n/* house3d: light-dark fallbacks for Chrome < 123 */\n@media (prefers-color-scheme: dark){\n${media}\n}\n${dark}\n${light}\n`;
}

/* ---------------------------- relative assets ---------------------------- */

/** Relative URL of a sibling file → `assets/<path>`; null = leave alone. */
export function assetUrl(u: string): string | null {
  const v = u.trim();
  if (!v || /^(?:[a-z][a-z0-9+.-]*:|\/|#|\?)/i.test(v)) return null;
  if (/^(?:\.\/)?(?:vendor|assets)\//.test(v)) return null;
  return 'assets/' + v.replace(/^(?:\.\/)+/, '');
}

const ASSET_TAG_RE = /<(img|source|video|audio|script|link|track)\b([^>]*)>/gi;
const URL_ATTR_RE = /(\s)(src|href|poster)(\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi;

function rewriteAssetAttrs(html: string): string {
  return html.replace(ASSET_TAG_RE, (_t, tag: string, attrs: string) => {
    const next = attrs.replace(URL_ATTR_RE, (m, sp: string, name: string, eq: string, dq?: string, sq?: string) => {
      const mapped = assetUrl(dq ?? sq ?? '');
      if (mapped === null) return m;
      const q = dq !== undefined ? '"' : "'";
      return `${sp}${name}${eq}${q}${mapped}${q}`;
    });
    return `<${tag}${next}>`;
  });
}

function rewriteCssUrls(css: string): string {
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (m, q: string, u: string) => {
    const mapped = assetUrl(u);
    return mapped === null ? m : `url(${q}${mapped}${q})`;
  });
}

/* ------------------------------- injection ------------------------------- */

/**
 * Head script (classic, runs before any module script). Plain ES2017 so it
 * parses everywhere. Exported for tests (run against a fake window).
 */
export const HOUSE3D_BRIDGE_SCRIPT = String.raw`(function () {
  'use strict';
  var W = window, D = document;
  var parentWin = W.parent && W.parent !== W ? W.parent : null;
  var origin = location.origin && location.origin !== 'null' ? location.origin : '*';
  function post(msg) {
    if (!parentWin) return;
    try { parentWin.postMessage(msg, origin); } catch (e) { /* ignore */ }
  }

  /* ---- guarded polyfills (Chrome 95) ---- */
  function def(obj, name, fn) {
    if (obj && !(name in obj)) Object.defineProperty(obj, name, { value: fn, writable: true, configurable: true, enumerable: false });
  }
  function idx(n, len) { n = Math.trunc(Number(n)) || 0; return n < 0 ? n + len : n; }
  function at(n) { var i = idx(n, this.length); return i < 0 || i >= this.length ? undefined : this[i]; }
  def(Array.prototype, 'at', at);
  def(String.prototype, 'at', function (n) { var s = String(this); var i = idx(n, s.length); return i < 0 || i >= s.length ? undefined : s.charAt(i); });
  if (typeof Int8Array !== 'undefined') def(Object.getPrototypeOf(Int8Array.prototype), 'at', at);
  def(Array.prototype, 'findLast', function (fn, thisArg) { for (var i = this.length - 1; i >= 0; i--) if (fn.call(thisArg, this[i], i, this)) return this[i]; return undefined; });
  def(Array.prototype, 'findLastIndex', function (fn, thisArg) { for (var i = this.length - 1; i >= 0; i--) if (fn.call(thisArg, this[i], i, this)) return i; return -1; });
  def(Object, 'hasOwn', function (o, k) { if (o == null) throw new TypeError('Cannot convert undefined or null to object'); return Object.prototype.hasOwnProperty.call(Object(o), k); });
  if (typeof W.structuredClone !== 'function') {
    W.structuredClone = function (value) {
      var seen = new Map();
      function fail() { throw new DOMException('The object could not be cloned.', 'DataCloneError'); }
      function c(v) {
        if (typeof v === 'function' || typeof v === 'symbol') fail();
        if (v === null || typeof v !== 'object') return v;
        if (seen.has(v)) return seen.get(v);
        var out, i;
        if (v instanceof Date) out = new Date(v.getTime());
        else if (v instanceof RegExp) out = new RegExp(v.source, v.flags);
        else if (v instanceof ArrayBuffer) out = v.slice(0);
        else if (typeof DataView !== 'undefined' && v instanceof DataView) out = new DataView(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
        else if (ArrayBuffer.isView(v)) out = new v.constructor(v);
        else if (v instanceof Map) { out = new Map(); seen.set(v, out); v.forEach(function (val, k) { out.set(c(k), c(val)); }); return out; }
        else if (v instanceof Set) { out = new Set(); seen.set(v, out); v.forEach(function (val) { out.add(c(val)); }); return out; }
        else if (Array.isArray(v)) { out = new Array(v.length); seen.set(v, out); for (i = 0; i < v.length; i++) out[i] = c(v[i]); return out; }
        else { out = {}; seen.set(v, out); var ks = Object.keys(v); for (i = 0; i < ks.length; i++) out[ks[i]] = c(v[ks[i]]); return out; }
        seen.set(v, out);
        return out;
      }
      return c(value);
    };
  }

  /* ---- WebGL2 check ---- */
  var gl2 = false;
  try {
    var probe = D.createElement('canvas');
    var ctx = probe.getContext && probe.getContext('webgl2');
    gl2 = !!ctx;
    var lose = ctx && ctx.getExtension && ctx.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
  } catch (e) { gl2 = false; }
  function onDom(fn) { if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', fn); else fn(); }
  if (!gl2) {
    post({ type: 'house3d:error', reason: 'webgl2-unavailable' });
    onDom(function () {
      var load = D.getElementById('load');
      if (load) load.style.display = 'none';
      if (!D.getElementById('house3d-unsupported') && D.body) {
        var m = D.createElement('div');
        m.id = 'house3d-unsupported';
        m.setAttribute('role', 'alert');
        m.textContent = '3D view is not supported on this device (WebGL2 unavailable)';
        D.body.appendChild(m);
      }
      post({ type: 'house3d:error', reason: 'webgl2-unavailable' });
    });
  }

  /* ---- pause / resume: requestAnimationFrame gate ---- */
  var extPaused = false, lastState = null;
  function isPaused() { return extPaused || !!D.hidden || !gl2; }
  var nRaf = W.requestAnimationFrame ? W.requestAnimationFrame.bind(W) : null;
  var nCaf = W.cancelAnimationFrame ? W.cancelAnimationFrame.bind(W) : null;
  var seq = 0, pending = {};
  function schedule(id) {
    var e = pending[id];
    e.n = nRaf(function (t) {
      if (pending[id] !== e) return;
      delete pending[id];
      e.cb(t);
    });
  }
  function apply() {
    var p = isPaused();
    if (nRaf) {
      for (var id in pending) {
        var e = pending[id];
        if (p && e.n !== null) { nCaf(e.n); e.n = null; }
        else if (!p && e.n === null) schedule(id);
      }
    }
    if (p !== lastState) { lastState = p; post({ type: 'house3d:state', paused: p }); }
  }
  if (nRaf && nCaf) {
    W.requestAnimationFrame = function (cb) {
      var id = ++seq;
      pending[id] = { cb: cb, n: null };
      if (!isPaused()) schedule(id);
      return id;
    };
    W.cancelAnimationFrame = function (id) {
      var e = pending[id];
      if (!e) return;
      if (e.n !== null) nCaf(e.n);
      delete pending[id];
    };
  }
  /* ---- lights: mirror an HA entity onto the model's Lights toggle ---- */
  // The model owns the toggle (#lit or [data-lights-toggle], state in
  // aria-pressed); we click it until it matches. Before the DOM is ready the
  // wanted state is kept and applied on DOMContentLoaded / load.
  var wantLights = null;
  function lightsButton() {
    return (D.getElementById && D.getElementById('lit')) || (D.querySelector && D.querySelector('[data-lights-toggle]')) || null;
  }
  function applyLights() {
    if (wantLights === null) return;
    var btn = lightsButton();
    if (!btn) return;
    var want = String(wantLights);
    for (var i = 0; i < 4; i++) {
      var cur = btn.getAttribute('aria-pressed') === 'true' ? 'true' : 'false';
      if (cur === want) return;
      try { btn.click(); } catch (e) { return; }
    }
  }
  function setLights(on) {
    wantLights = Boolean(on);
    applyLights();
  }

  W.addEventListener('message', function (ev) {
    if (parentWin && ev.source !== parentWin) return;
    var d = ev.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'house3d:pause') { extPaused = true; apply(); }
    else if (d.type === 'house3d:resume') { extPaused = false; apply(); }
    else if (d.type === 'lights' || d.type === 'house3d:lights') setLights(d.on);
  });
  D.addEventListener('visibilitychange', apply);

  /* ---- activity forwarding (resets the dashboard screensaver timer) ---- */
  var lastAct = 0, lastMove = 0;
  function activity(ev) {
    var now = Date.now();
    if (ev.type === 'pointermove') { if (now - lastMove < 1000) return; lastMove = now; }
    else if (now - lastAct < 250) return;
    lastAct = now;
    post({ type: 'house3d:activity' });
  }
  var opts = { capture: true, passive: true };
  ['pointerdown', 'pointermove', 'touchstart', 'wheel', 'keydown'].forEach(function (t) { W.addEventListener(t, activity, opts); });

  /* ---- tap a room label (.lbl): brief highlight ring, drags are ignored ---- */
  var down = null, hl = null, hlTimer = 0;
  function findLabel(ev) {
    var t = ev.target;
    var hit = t && t.closest ? t.closest('.lbl') : null;
    if (hit) return hit;
    var ls = D.querySelectorAll ? D.querySelectorAll('.lbl') : [];
    for (var i = ls.length - 1; i >= 0; i--) {
      var r = ls[i].getBoundingClientRect();
      if (r.width > 0 && ev.clientX >= r.left - 6 && ev.clientX <= r.right + 6 && ev.clientY >= r.top - 6 && ev.clientY <= r.bottom + 6) return ls[i];
    }
    return null;
  }
  function unhighlight() {
    if (!hl) return;
    hl.classList.remove('house3d-lbl-active');
    hl.removeAttribute('aria-current');
    hl = null;
  }
  W.addEventListener('pointerdown', function (ev) { down = { x: ev.clientX, y: ev.clientY, t: Date.now() }; }, opts);
  W.addEventListener('pointerup', function (ev) {
    var d0 = down;
    down = null;
    if (!d0 || Math.abs(ev.clientX - d0.x) > 10 || Math.abs(ev.clientY - d0.y) > 10 || Date.now() - d0.t > 600) return;
    var lbl = findLabel(ev);
    if (!lbl) return;
    unhighlight();
    hl = lbl;
    lbl.classList.add('house3d-lbl-active');
    lbl.setAttribute('aria-current', 'true');
    clearTimeout(hlTimer);
    hlTimer = setTimeout(unhighlight, 1500);
  }, opts);

  function ready() { applyLights(); post({ type: 'house3d:ready', webgl2: gl2 }); }
  D.addEventListener('DOMContentLoaded', ready);
  W.addEventListener('load', ready);
  apply();
})();`;

const BRIDGE_CSS = [
  // Orbit/zoom gestures go to OrbitControls, not page scroll/zoom. Taps (click)
  // still reach buttons: touch-action only affects panning and zooming.
  'html, body, #c, canvas { touch-action: none; }',
  'html, body { overscroll-behavior: none; -webkit-tap-highlight-color: transparent; }',
  '.lbl.house3d-lbl-active { outline: 3px solid #7c9cff !important; outline-offset: 3px !important; box-shadow: 0 0 0 6px rgba(124, 156, 255, 0.35) !important; }',
  '#house3d-unsupported { position: fixed; inset: 0; z-index: 2147483647; display: flex; align-items: center; justify-content: center; padding: 32px; text-align: center; background: #0b1020; color: rgba(255, 255, 255, 0.85); font: 600 20px/1.4 var(--house3d-sans, sans-serif); }',
].join('\n');

/** The <script> + <style> inserted at the top of <head>. */
export function house3dHeadInjection(families: string[] = []): string {
  return (
    `<script data-house3d="bridge">${HOUSE3D_BRIDGE_SCRIPT}</script>\n` +
    `<style data-house3d="compat">\n${fontFallbackCss(families)}\n${BRIDGE_CSS}\n</style>\n`
  );
}

function injectHead(html: string, snippet: string): string {
  const head = /<head\b[^>]*>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + '\n' + snippet + html.slice(head.index + head[0].length);
  const root = /<html\b[^>]*>/i.exec(html);
  if (root) {
    const at = root.index + root[0].length;
    return html.slice(0, at) + `\n<head>\n${snippet}</head>` + html.slice(at);
  }
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  const at = doctype ? doctype[0].length : 0;
  return html.slice(0, at) + `\n<head>\n${snippet}</head>\n` + html.slice(at);
}

const STYLE_RE = /<style\b([^>]*)>([\s\S]*?)<\/style\s*>/gi;

/** Full rewrite pipeline for GET /api/house3d/model. */
export function rewriteHouse3dHtml(html: string): string {
  let out = rewriteScripts(html);
  const fonts = stripGoogleFonts(out);
  out = fonts.html;
  const families = new Set(fonts.families);
  out = out.replace(STYLE_RE, (_m, attrs: string, css: string) => {
    const next = rewriteCssUrls(rewriteLightDark(stripCssFontImports(css, families)));
    return `<style${attrs}>${next}</style>`;
  });
  out = rewriteAssetAttrs(out);
  return injectHead(out, house3dHeadInjection([...families]));
}
