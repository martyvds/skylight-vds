/**
 * Resolve an app-relative path (e.g. "api/weather") against the document
 * base so that everything keeps working under the HA ingress prefix
 * (/api/hassio_ingress/<token>/). Never use absolute "/api/..." URLs.
 */
export function resolveAppUrl(path: string, baseHref: string): string {
  const rel = path.replace(/^\/+/, '');
  // Drop the document file name / query: resolve against the directory.
  return new URL(rel, new URL('.', baseHref)).toString();
}

export function apiUrl(path: string): string {
  return resolveAppUrl(path, document.baseURI);
}

export function wsUrl(path: string, baseHref: string = document.baseURI): string {
  const u = new URL(resolveAppUrl(path, baseHref));
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.hash = '';
  return u.toString();
}

/** Read a boolean override from the query string: ?perf=1 / ?perf=0. */
export function queryFlag(name: string, search: string = window.location.search): boolean | undefined {
  const v = new URLSearchParams(search).get(name);
  if (v === null) return undefined;
  return v === '' || v === '1' || v === 'true' || v === 'yes' || v === 'on';
}
