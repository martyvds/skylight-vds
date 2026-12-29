import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { startIdleTimer } from '../src/lib/calendarPrefs';
import {
  House3dBridge,
  house3dLightsFromState,
  house3dPlaceholderText,
  house3dShouldPause,
  HOUSE3D_MODEL_URL,
  parseHouse3dMessage,
  watchVisibility,
} from '../src/lib/house3d';
import { LiveClient } from '../src/lib/live';
import type { HaState, House3dStatus } from '../src/lib/types';
import { FloorplanBody } from '../src/views/FloorplanView';

const noop = () => undefined;
const render = (status: House3dStatus | null, error: string | null = null) =>
  renderToStaticMarkup(<FloorplanBody status={status} error={error} onError={noop} />);

describe('FloorplanView', () => {
  it('unconfigured: placeholder with setup steps, no iframe', () => {
    const html = render({ configured: false, available: false, demo: false, reason: 'not-configured' });
    expect(html).toContain('No house model configured');
    expect(html).toContain('house3d_path');
    expect(html).toContain('/share/skylight/house.html');
    expect(html).toContain('/homeassistant/www/house.html');
    expect(html).toContain('glass');
    expect(html).not.toContain('<iframe');
  });

  it('configured but missing: file-not-found message', () => {
    const html = render({ configured: true, available: false, demo: false, reason: 'not-found' });
    expect(html).toContain('House model file not found');
    expect(html).toContain('does not exist');
    expect(html).not.toContain('<iframe');
  });

  it('available: a same-origin iframe with a relative URL filling the area', () => {
    const html = render({ configured: true, available: true, demo: false });
    expect(html).toMatch(/<iframe[^>]*src="api\/house3d\/model"/);
    expect(html).toContain('title="3D floor plan"');
    expect(html).toContain('h-full w-full');
    expect(html).toContain('rounded-3xl');
    expect(HOUSE3D_MODEL_URL.startsWith('/')).toBe(false);
  });

  it('demo model renders the iframe too', () => {
    expect(render({ configured: false, available: true, demo: true })).toContain('<iframe');
  });

  it('WebGL2 error from the model: friendly fallback card instead of the iframe', () => {
    const html = render({ configured: true, available: true, demo: false }, 'webgl2-unavailable');
    expect(html).toContain('3D not supported on this device');
    expect(html).not.toContain('<iframe');
  });

  it('loading state while the status is unknown', () => {
    expect(render(null)).toContain('Loading');
  });

  it('placeholder text per reason', () => {
    expect(house3dPlaceholderText({ configured: true, reason: 'outside-allowed-roots' }).detail).toContain('/share');
    expect(house3dPlaceholderText({ configured: true, reason: 'invalid-path' }).detail).toContain('.html');
    expect(house3dPlaceholderText({ configured: true }).title).toBe('House model file not found');
  });
});

function setup() {
  const frame = { postMessage: vi.fn() };
  const onActivity = vi.fn();
  const onError = vi.fn();
  let current: typeof frame | null = frame;
  const bridge = new House3dBridge({ getFrame: () => current, onActivity, onError, targetOrigin: 'http://dash.local' });
  const sent = () => frame.postMessage.mock.calls.map((c) => (c[0] as { type: string }).type);
  return { frame, bridge, onActivity, onError, sent, detach: () => (current = null) };
}

describe('house3d bridge (dashboard side)', () => {
  it('pauses while the screensaver is active or the page is hidden', () => {
    expect(house3dShouldPause(false, false)).toBe(false);
    expect(house3dShouldPause(true, false)).toBe(true);
    expect(house3dShouldPause(false, true)).toBe(true);
  });

  it('sends pause/resume on changes only, to the same origin', () => {
    const { bridge, frame, sent } = setup();
    bridge.setPaused(false);
    bridge.setPaused(true); // screensaver came up
    bridge.setPaused(true);
    bridge.setPaused(false); // dismissed
    expect(sent()).toEqual(['house3d:resume', 'house3d:pause', 'house3d:resume']);
    expect(frame.postMessage).toHaveBeenCalledWith({ type: 'house3d:pause' }, 'http://dash.local');
  });

  it('re-sends the current state right after house3d:ready (e.g. paused before the model loaded)', () => {
    const { bridge, frame, sent } = setup();
    bridge.setPaused(true);
    expect(bridge.handleMessage({ source: frame, data: { type: 'house3d:ready' } })).toBe(true);
    expect(sent()).toEqual(['house3d:pause', 'house3d:pause']);
  });

  it('forwards activity to the screensaver and errors to the view', () => {
    const { bridge, frame, onActivity, onError } = setup();
    bridge.handleMessage({ source: frame, data: { type: 'house3d:activity' } });
    bridge.handleMessage({ source: frame, data: { type: 'house3d:error', reason: 'webgl2-unavailable' } });
    expect(onActivity).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith('webgl2-unavailable');
  });

  it('ignores messages from other windows and unknown messages', () => {
    const { bridge, frame, onActivity } = setup();
    expect(bridge.handleMessage({ source: {}, data: { type: 'house3d:activity' } })).toBe(false);
    expect(bridge.handleMessage({ source: null, data: { type: 'house3d:activity' } })).toBe(false);
    expect(bridge.handleMessage({ source: frame, data: 'house3d:activity' })).toBe(false);
    expect(bridge.handleMessage({ source: frame, data: { type: 'other' } })).toBe(false);
    expect(onActivity).not.toHaveBeenCalled();
    expect(parseHouse3dMessage({ type: 'house3d:state', paused: true })).toEqual({ type: 'house3d:state', paused: true });
  });

  it('no frame (unmounted): nothing is sent, the next ready re-syncs', () => {
    const { bridge, frame, detach } = setup();
    detach();
    bridge.setPaused(true);
    expect(frame.postMessage).not.toHaveBeenCalled();
  });

  it('watchVisibility reports document.hidden changes', () => {
    const target = new EventTarget();
    const doc = Object.assign(target, { hidden: false });
    const cb = vi.fn();
    const stop = watchVisibility(doc, cb);
    doc.hidden = true;
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(cb).toHaveBeenLastCalledWith(true);
    stop();
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('visibility + screensaver drive the bridge end to end', () => {
    const { bridge, sent } = setup();
    const doc = Object.assign(new EventTarget(), { hidden: false });
    let screensaver = false;
    const update = () => bridge.setPaused(house3dShouldPause(screensaver, doc.hidden));
    watchVisibility(doc, update);
    update();
    doc.hidden = true;
    doc.dispatchEvent(new Event('visibilitychange'));
    doc.hidden = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    screensaver = true;
    update();
    expect(sent()).toEqual(['house3d:resume', 'house3d:pause', 'house3d:resume', 'house3d:pause']);
  });
});

describe('house3d lights bridge (dashboard side)', () => {
  const lightsSent = (frame: { postMessage: ReturnType<typeof vi.fn> }) =>
    frame.postMessage.mock.calls.map((c) => c[0] as { type: string; on?: boolean }).filter((m) => m.type === 'lights');

  it('maps the entity state: on / off, anything else = leave the model alone', () => {
    expect(house3dLightsFromState('on')).toBe(true);
    expect(house3dLightsFromState('off')).toBe(false);
    for (const v of ['unavailable', 'unknown', '', null, undefined]) expect(house3dLightsFromState(v)).toBeNull();
  });

  it('posts { type: "lights", on } on changes only, to the same origin', () => {
    const { bridge, frame } = setup();
    bridge.setLights(true);
    bridge.setLights(true);
    bridge.setLights(false);
    expect(lightsSent(frame)).toEqual([
      { type: 'lights', on: true },
      { type: 'lights', on: false },
    ]);
    expect(frame.postMessage).toHaveBeenCalledWith({ type: 'lights', on: false }, 'http://dash.local');
  });

  it('null (no entity / unavailable) sends nothing', () => {
    const { bridge, frame } = setup();
    bridge.setLights(null);
    bridge.handleMessage({ source: frame, data: { type: 'house3d:ready' } });
    expect(lightsSent(frame)).toEqual([]);
  });

  it('re-sends the lights state right after house3d:ready (model (re)loaded)', () => {
    const { bridge, frame } = setup();
    bridge.setLights(true);
    bridge.handleMessage({ source: frame, data: { type: 'house3d:ready' } });
    expect(lightsSent(frame)).toEqual([
      { type: 'lights', on: true },
      { type: 'lights', on: true },
    ]);
  });

  it('set before the iframe exists: sent on the first ready', () => {
    const frame = { postMessage: vi.fn() };
    let current: typeof frame | null = null;
    const bridge = new House3dBridge({ getFrame: () => current, onActivity: noop, onError: noop, targetOrigin: 'http://dash.local' });
    bridge.setLights(false);
    expect(frame.postMessage).not.toHaveBeenCalled();
    current = frame;
    bridge.handleMessage({ source: frame, data: { type: 'house3d:ready' } });
    expect(lightsSent(frame)).toEqual([{ type: 'lights', on: false }]);
  });

  it('live entity state flows from /ws into the bridge', () => {
    const live = new LiveClient('ws://test.local/ws');
    const st = (state: string): HaState => ({ entity_id: 'light.living_room', state, attributes: {} });
    const { bridge, frame } = setup();
    const push = () => bridge.setLights(house3dLightsFromState(live.getState('light.living_room')?.state));
    live.onState(push);
    live.onSnapshot(push);
    live.handleMessage({ type: 'snapshot', demo: true, haConnected: true, states: { 'light.living_room': st('on') } });
    live.handleMessage({ type: 'state', entityId: 'light.living_room', state: st('off') });
    live.handleMessage({ type: 'state', entityId: 'light.living_room', state: st('unavailable') });
    live.handleMessage({ type: 'state', entityId: 'light.living_room', state: st('on') });
    expect(lightsSent(frame).map((m) => m.on)).toEqual([true, false, true]);
    live.handleMessage({ type: 'state', entityId: 'light.living_room', state: null });
    expect(live.getState('light.living_room')).toBeNull();
  });

  it('FloorplanBody accepts the lights state without changing the markup', () => {
    const status = { configured: true, available: true, demo: false };
    const a = renderToStaticMarkup(<FloorplanBody status={status} error={null} onError={noop} lights={true} />);
    expect(a).toBe(render(status));
  });
});

describe('screensaver noteActivity (idle timer poke)', () => {
  it('poke() restarts the idle countdown like a touch would', () => {
    let fire: (() => void) | null = null;
    let armed = 0;
    const onIdle = vi.fn();
    const t = startIdleTimer({
      timeoutMs: 1000,
      onIdle,
      target: new EventTarget(),
      setTimer: (fn) => {
        fire = fn;
        return ++armed;
      },
      clearTimer: () => (fire = null),
    });
    expect(armed).toBe(1);
    t.poke(); // house3d:activity from the iframe
    expect(armed).toBe(2);
    fire!();
    expect(onIdle).toHaveBeenCalledTimes(1);
    t();
    t.poke(); // disposed: no-op
    expect(armed).toBe(2);
  });
});
