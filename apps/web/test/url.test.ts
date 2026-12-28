import { describe, expect, it } from 'vitest';
import { resolveAppUrl, wsUrl } from '../src/lib/url';

describe('resolveAppUrl (HA ingress safe)', () => {
  it('resolves at the server root', () => {
    expect(resolveAppUrl('api/weather', 'http://dash.local:8099/')).toBe('http://dash.local:8099/api/weather');
  });

  it('keeps the ingress prefix', () => {
    const base = 'http://homeassistant.local:8123/api/hassio_ingress/abc123/';
    expect(resolveAppUrl('/api/config', base)).toBe('http://homeassistant.local:8123/api/hassio_ingress/abc123/api/config');
  });

  it('ignores the document file name and query string', () => {
    expect(resolveAppUrl('api/todos', 'http://x/sub/index.html?perf=1')).toBe('http://x/sub/api/todos');
  });

  it('builds ws/wss URLs', () => {
    expect(wsUrl('ws', 'http://homeassistant.local:8123/api/hassio_ingress/abc/')).toBe(
      'ws://homeassistant.local:8123/api/hassio_ingress/abc/ws',
    );
    expect(wsUrl('ws', 'https://ha.example.com/')).toBe('wss://ha.example.com/ws');
  });
});
