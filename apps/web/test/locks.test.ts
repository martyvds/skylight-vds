import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  CONFIRM_TIMEOUT_MS,
  ERROR_SHOW_MS,
  LockController,
  lockView,
  PENDING_TIMEOUT_MS,
  type LockCall,
} from '../src/lib/lockControl';
import { LockRow, LockTile, UnlockConfirmDialog } from '../src/widgets/locks';

const lock = (state: string, entity_id = 'lock.front_door', label = 'Front Door') => ({ entity_id, label, state });

/** Manual timers so the flow is deterministic. */
function clock() {
  let now = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimer: (fn: () => void, ms: number) => {
      const id = ++seq;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimer: (t: unknown) => void timers.delete(t as number),
    advance(ms: number) {
      now += ms;
      for (const [id, t] of [...timers.entries()].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at <= now && timers.has(id)) {
          timers.delete(id);
          t.fn();
        }
      }
    },
  };
}

function setup(controls = true, call: LockCall = vi.fn(async () => undefined)) {
  const c = clock();
  const ctl = new LockController({ call, now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer }, controls);
  return { ctl, call: call as ReturnType<typeof vi.fn>, clock: c };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('lockView (tile states)', () => {
  it.each([
    ['locked', 'locked', 'Locked', 'unlock', false],
    ['unlocked', 'unlocked', 'Unlocked', 'lock', false],
    ['open', 'unlocked', 'Open', 'lock', false],
    ['jammed', 'jammed', 'Jammed', null, true],
    ['unavailable', 'unavailable', 'Unavailable', null, true],
    ['unknown', 'unavailable', 'Unavailable', null, true],
    ['locking', 'pending', 'Locking…', null, true],
    ['unlocking', 'pending', 'Unlocking…', null, true],
  ])('%s → %s / %s', (state, tone, status, action, disabled) => {
    expect(lockView(lock(state), true)).toMatchObject({ tone, status, action, disabled });
  });

  it('with controls off nothing is tappable, but states still show', () => {
    expect(lockView(lock('locked'), false)).toMatchObject({ status: 'Locked', action: null, disabled: true });
    expect(lockView(lock('unlocked'), false)).toMatchObject({ status: 'Unlocked', action: null, disabled: true });
  });

  it('pending overrides the HA state', () => {
    expect(lockView(lock('locked'), true, { service: 'unlock', since: 0 })).toMatchObject({ tone: 'pending', status: 'Unlocking…', disabled: true });
  });
});

describe('lock tiles (markup)', () => {
  const tile = (state: string, controls = true) =>
    renderToStaticMarkup(createElement(LockTile, { item: lock(state), view: lockView(lock(state), controls), onTap: controls ? () => undefined : undefined }));

  it('locked: green, tappable with an Unlock hint', () => {
    const html = tile('locked');
    expect(html).toContain('data-tone="locked"');
    expect(html).toContain('text-emerald-300');
    expect(html).toContain('<button');
    expect(html).not.toContain('disabled');
    expect(html).toContain('>Unlock<');
    expect(html).toContain('min-h-[48px]');
  });

  it('unlocked: amber, Lock action', () => {
    const html = tile('unlocked');
    expect(html).toContain('data-tone="unlocked"');
    expect(html).toContain('text-amber-300');
    expect(html).toContain('>Lock<');
  });

  it('jammed: rose, disabled', () => {
    const html = tile('jammed');
    expect(html).toContain('data-tone="jammed"');
    expect(html).toContain('text-rose-300');
    expect(html).toContain('disabled=""');
    expect(html).toContain('>Jammed<');
  });

  it('unavailable: dimmed, disabled, "Unavailable"', () => {
    const html = tile('unavailable');
    expect(html).toContain('data-tone="unavailable"');
    expect(html).toContain('opacity-60');
    expect(html).toContain('disabled=""');
    expect(html).toContain('>Unavailable<');
    expect(html).not.toMatch(/>(Lock|Unlock)</);
  });

  it('locks_controls off: no button at all', () => {
    const html = tile('locked', false);
    expect(html).not.toContain('<button');
    expect(html).toContain('>Locked<');
  });

  it('controls row: button disabled for unknown / jammed / unavailable, "Working…" while pending', () => {
    for (const s of ['unknown', 'jammed', 'unavailable']) {
      const html = renderToStaticMarkup(createElement(LockRow, { item: lock(s), view: lockView(lock(s), true), onTap: () => undefined }));
      expect(html, s).toContain('disabled=""');
    }
    const pending = renderToStaticMarkup(
      createElement(LockRow, { item: lock('locked'), view: lockView(lock('locked'), true, { service: 'unlock', since: 0 }), onTap: () => undefined }),
    );
    expect(pending).toContain('Working…');
    expect(pending).toContain('Unlocking…');
  });

  it('unlock confirmation dialog: title, large Cancel and Unlock buttons, countdown', () => {
    const html = renderToStaticMarkup(
      createElement(UnlockConfirmDialog, { label: 'Front Door', secondsLeft: 10, onCancel: () => undefined, onConfirm: () => undefined }),
    );
    expect(html).toContain('role="alertdialog"');
    expect(html).toContain('>Unlock Front Door?<');
    expect(html.match(/min-h-\[64px\]/g)).toHaveLength(2);
    expect(html).toContain('>Cancel<');
    expect(html).toContain('>Unlock<');
    expect(html).toContain('in 10s.');
  });
});

describe('LockController flow', () => {
  it('locking is a single tap (no confirmation, no confirm flag)', async () => {
    const { ctl, call } = setup();
    ctl.tap(lock('unlocked'));
    expect(ctl.state.confirm).toBeNull();
    expect(call).toHaveBeenCalledWith('lock', 'lock.front_door', false);
    expect(ctl.view(lock('unlocked'))).toMatchObject({ tone: 'pending', status: 'Locking…', disabled: true });
    ctl.observe('lock.front_door', 'locking');
    expect(ctl.state.pending['lock.front_door']).toBeDefined();
    ctl.observe('lock.front_door', 'locked');
    expect(ctl.state.pending).toEqual({});
    await flush();
    expect(ctl.state.error).toBeNull();
  });

  it('unlocking asks first; Unlock calls lock.unlock with confirm', () => {
    const { ctl, call } = setup();
    ctl.tap(lock('locked'));
    expect(ctl.state.confirm).toEqual({ entity_id: 'lock.front_door', label: 'Front Door' });
    expect(call).not.toHaveBeenCalled();
    ctl.confirmUnlock();
    expect(ctl.state.confirm).toBeNull();
    expect(call).toHaveBeenCalledWith('unlock', 'lock.front_door', true);
    expect(ctl.view(lock('locked')).status).toBe('Unlocking…');
    ctl.observe('lock.front_door', 'unlocked');
    expect(ctl.view(lock('unlocked')).status).toBe('Unlocked');
  });

  it('Cancel closes the confirmation without calling HA', () => {
    const { ctl, call } = setup();
    ctl.tap(lock('locked'));
    ctl.cancel();
    expect(ctl.state.confirm).toBeNull();
    ctl.confirmUnlock(); // stale confirm press does nothing
    expect(call).not.toHaveBeenCalled();
  });

  it('the confirmation auto-cancels after ~10 s', () => {
    const { ctl, call, clock } = setup();
    ctl.tap(lock('locked'));
    clock.advance(CONFIRM_TIMEOUT_MS - 1);
    expect(ctl.state.confirm).not.toBeNull();
    clock.advance(1);
    expect(ctl.state.confirm).toBeNull();
    expect(call).not.toHaveBeenCalled();
    expect(CONFIRM_TIMEOUT_MS).toBe(10_000);
  });

  it('disabled states ignore taps', () => {
    const { ctl, call } = setup();
    for (const s of ['unavailable', 'unknown', 'jammed', 'locking', 'unlocking']) ctl.tap(lock(s));
    expect(call).not.toHaveBeenCalled();
    expect(ctl.state.confirm).toBeNull();
  });

  it('locks_controls off ignores taps entirely', () => {
    const { ctl, call } = setup(false);
    ctl.tap(lock('locked'));
    ctl.tap(lock('unlocked'));
    expect(call).not.toHaveBeenCalled();
    expect(ctl.state.confirm).toBeNull();
  });

  it('turning controls off while the confirmation is open cancels it', () => {
    const { ctl, call } = setup();
    ctl.tap(lock('locked'));
    ctl.setControls(false);
    expect(ctl.state.confirm).toBeNull();
    ctl.confirmUnlock();
    expect(call).not.toHaveBeenCalled();
  });

  it('no new state within the timeout → error message, buttons re-enabled', () => {
    const { ctl, clock } = setup();
    ctl.tap(lock('unlocked'));
    clock.advance(PENDING_TIMEOUT_MS);
    expect(ctl.state.pending).toEqual({});
    expect(ctl.state.error).toMatch(/Front Door did not respond/);
    expect(ctl.view(lock('unlocked')).disabled).toBe(false);
    clock.advance(ERROR_SHOW_MS);
    expect(ctl.state.error).toBeNull();
  });

  it('a failed call clears pending and shows the error', async () => {
    const { ctl } = setup(true, vi.fn(async () => Promise.reject(new Error('lock.unlock requires confirm: true'))));
    ctl.tap(lock('locked'));
    ctl.confirmUnlock();
    await flush();
    expect(ctl.state.pending).toEqual({});
    expect(ctl.state.error).toBe('Could not unlock Front Door: lock.unlock requires confirm: true');
  });

  it('jammed or unavailable while pending ends with an error', () => {
    const { ctl } = setup();
    ctl.tap(lock('unlocked'));
    ctl.observe('lock.front_door', 'jammed', 'Front Door');
    expect(ctl.state.error).toBe('Front Door is jammed');
    ctl.tap(lock('unlocked', 'lock.back_door', 'Back Door'));
    ctl.observe('lock.back_door', 'unavailable', 'Back Door');
    expect(ctl.state.error).toBe('Back Door is unavailable');
    expect(ctl.state.pending).toEqual({});
  });

  it('notifies subscribers', () => {
    const { ctl } = setup();
    const seen: unknown[] = [];
    const off = ctl.subscribe((s) => seen.push(s.confirm));
    ctl.tap(lock('locked'));
    ctl.cancel();
    off();
    ctl.tap(lock('locked'));
    expect(seen).toEqual([{ entity_id: 'lock.front_door', label: 'Front Door' }, null]);
  });
});
