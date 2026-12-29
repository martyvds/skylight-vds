import { describe, expect, it } from 'vitest';
import type { ViewId } from '../src/lib/types';
import { ECHO_WINDOW_MS, ViewSync } from '../src/lib/viewSync';

/**
 * Drives ViewSync the way App.tsx does: `observe` for every helper value the
 * UI sees (cache, optimistic update, refetch after a /ws event), `tap` for a
 * tab press (which, like HelpersProvider.selectActiveView, optimistically
 * shows the written option before HA answers).
 */
function harness(initialView: ViewId, enabled = true) {
  let t = 1_000_000;
  const sync = new ViewSync({ enabled, initialView, now: () => t });
  const state = { view: initialView, writes: [] as string[] };
  const apply = (r: { switchTo: ViewId | null; write: string | null }) => {
    if (r.switchTo) state.view = r.switchTo;
    if (r.write) {
      state.writes.push(r.write);
      // optimistic local helper update, as selectActiveView does
      apply(sync.observe(r.write, true));
    }
  };
  return {
    state,
    observe(value: string | null, live = true) {
      apply(sync.observe(value, live));
    },
    tap(v: ViewId) {
      state.view = v;
      const option = sync.select(v);
      if (option) {
        state.writes.push(option);
        apply(sync.observe(option, true));
      }
    },
    advance(ms: number) {
      t += ms;
    },
  };
}

describe('ViewSync: initial load (regression)', () => {
  it('?view=calendar is not overridden when the helper first loads as Home', () => {
    const h = harness('calendar');
    h.observe(null, false); // HelpersProvider before the first fetch
    h.observe('Home'); // first fetch resolves
    expect(h.state.view).toBe('calendar');
    expect(h.state.writes).toEqual(['Calendar']); // URL choice is written to HA
    h.observe('Calendar'); // the echo of that write
    expect(h.state.view).toBe('calendar');
  });

  it('a remembered view survives a stale cached helper value and the first live value', () => {
    const h = harness('chores');
    h.observe('Cameras', false); // stale localStorage cache
    h.observe('Home'); // first live fetch
    expect(h.state.view).toBe('chores');
    expect(h.state.writes).toEqual(['Chores']);
  });

  it('does not write when the helper already matches the initial view', () => {
    const h = harness('calendar');
    h.observe('Calendar');
    expect(h.state.view).toBe('calendar');
    expect(h.state.writes).toEqual([]);
  });

  it('a local-only view (3D) is kept and nothing is written', () => {
    const h = harness('floorplan');
    h.observe('Home');
    expect(h.state.view).toBe('floorplan');
    expect(h.state.writes).toEqual([]);
  });

  it('a tab tapped before the helper loads is kept and written once it loads', () => {
    const h = harness('home');
    h.observe(null, false);
    h.tap('cameras');
    expect(h.state.writes).toEqual([]);
    h.observe('Home');
    expect(h.state.view).toBe('cameras');
    expect(h.state.writes).toEqual(['Cameras']);
  });

  it('a tapped tab is not undone by the helper loading (Home)', () => {
    const h = harness('home');
    h.observe(null, false);
    h.tap('calendar');
    h.observe('Home');
    expect(h.state.view).toBe('calendar');
  });
});

describe('ViewSync: helper unavailable at load (regression)', () => {
  it('?view=calendar is kept while the helper is unavailable and when it appears as Home', () => {
    const h = harness('calendar');
    h.observe(null, false);
    h.observe(null); // first live fetch: helper unknown / unavailable
    expect(h.state.writes).toEqual([]);
    h.advance(ECHO_WINDOW_MS * 4);
    h.observe('Home'); // HA finished starting
    expect(h.state.view).toBe('calendar');
    expect(h.state.writes).toEqual(['Calendar']);
    h.observe('Calendar');
    h.advance(ECHO_WINDOW_MS * 4);
    h.observe('Cameras'); // later external change still switches
    expect(h.state.view).toBe('cameras');
  });

  it('a remembered view is kept when the helper appears late', () => {
    const h = harness('chores');
    h.observe('Cameras', false); // stale cache
    h.observe(null);
    h.advance(ECHO_WINDOW_MS * 2);
    h.observe('Home');
    expect(h.state.view).toBe('chores');
    expect(h.state.writes).toEqual(['Chores']);
  });

  it('taps while unavailable are kept and only the latest is written once it appears', () => {
    const h = harness('home');
    h.observe(null);
    h.tap('calendar');
    h.tap('controls');
    expect(h.state.writes).toEqual([]);
    h.advance(ECHO_WINDOW_MS * 2);
    h.observe('Home');
    expect(h.state.view).toBe('controls');
    expect(h.state.writes).toEqual(['Controls']);
  });

  it('a local-only view (3D) tapped while unavailable is kept and nothing is written', () => {
    const h = harness('home');
    h.observe(null);
    h.tap('floorplan');
    h.observe('Calendar');
    expect(h.state.view).toBe('floorplan');
    expect(h.state.writes).toEqual([]);
  });

  it('does not write when the late value already matches the local view', () => {
    const h = harness('calendar');
    h.observe(null);
    h.observe('Calendar');
    expect(h.state.writes).toEqual([]);
    expect(h.state.view).toBe('calendar');
  });

  it('keeps the view when the baseline write fails and rolls back', () => {
    const h = harness('calendar');
    h.observe(null);
    h.observe('Home');
    expect(h.state.writes).toEqual(['Calendar']);
    h.observe('Home'); // rollback
    h.advance(ECHO_WINDOW_MS * 4);
    h.observe('Home');
    expect(h.state.view).toBe('calendar');
  });
});

describe('ViewSync: helper temporarily unavailable after load', () => {
  it('returning with its previous value does not switch', () => {
    const h = harness('home');
    h.observe('Home');
    h.tap('calendar');
    h.observe('Calendar');
    h.advance(ECHO_WINDOW_MS + 1);
    h.observe(null);
    h.advance(60_000);
    h.observe('Calendar');
    expect(h.state.view).toBe('calendar');
    expect(h.state.writes).toEqual(['Calendar']);
  });

  it('a tap while unavailable is kept and written when the previous value returns', () => {
    const h = harness('home');
    h.observe('Home');
    h.observe(null);
    h.tap('chores');
    expect(h.state.writes).toEqual([]);
    h.advance(60_000);
    h.observe('Home');
    expect(h.state.view).toBe('chores');
    expect(h.state.writes).toEqual(['Chores']);
  });

  it('returning with the pre-write value of an in-flight write does not switch', () => {
    const h = harness('home');
    h.observe('Home');
    h.tap('calendar');
    h.observe(null); // HA went away before the echo
    h.advance(60_000);
    h.observe('Home'); // our write was lost
    expect(h.state.view).toBe('calendar');
    expect(h.state.writes).toEqual(['Calendar', 'Calendar']); // written again
  });
});

describe('ViewSync: echo suppression', () => {
  it('ignores the optimistic value, a stale poll and the echo of our own write', () => {
    const h = harness('home');
    h.observe('Home');
    h.tap('calendar');
    expect(h.state.writes).toEqual(['Calendar']);
    h.observe('Home'); // a poll that raced the write
    expect(h.state.view).toBe('calendar');
    h.observe('Calendar'); // echo
    expect(h.state.view).toBe('calendar');
  });

  it('handles rapid consecutive taps with echoes arriving in order', () => {
    const h = harness('home');
    h.observe('Home');
    h.tap('calendar');
    h.advance(300);
    h.tap('chores');
    h.advance(300);
    h.tap('cameras');
    expect(h.state.writes).toEqual(['Calendar', 'Chores', 'Cameras']);
    for (const echo of ['Calendar', 'Chores', 'Cameras']) {
      h.advance(200);
      h.observe(echo);
      expect(h.state.view).toBe('cameras');
    }
  });

  it('handles rapid taps with echoes out of order and a stale value in between', () => {
    const h = harness('home');
    h.observe('Home');
    h.tap('calendar');
    h.tap('chores');
    h.observe('Chores');
    h.observe('Home');
    h.observe('Calendar');
    expect(h.state.view).toBe('chores');
  });

  it('keeps the tapped view when the write fails and the helper rolls back', () => {
    const h = harness('home');
    h.observe('Home');
    h.tap('controls');
    h.observe('Home'); // rollback in selectActiveView
    expect(h.state.view).toBe('controls');
    h.advance(ECHO_WINDOW_MS * 4);
    h.observe('Home'); // later refetch still says Home: no change
    expect(h.state.view).toBe('controls');
  });

  it('writes again when tapping back to the pre-write option while a write is in flight', () => {
    const h = harness('home');
    h.observe('Home');
    h.tap('calendar');
    h.observe('Home'); // stale poll, ignored
    h.tap('home');
    expect(h.state.writes).toEqual(['Calendar', 'Home']);
    expect(h.state.view).toBe('home');
  });

  it('does not write when tapping the tab the helper already shows', () => {
    const h = harness('floorplan');
    h.observe('Calendar');
    h.tap('calendar');
    expect(h.state.writes).toEqual([]);
  });
});

describe('ViewSync: external HA changes still switch the view', () => {
  it('switches on a change after load', () => {
    const h = harness('calendar');
    h.observe('Calendar');
    h.observe('Cameras');
    expect(h.state.view).toBe('cameras');
    h.observe('Home');
    expect(h.state.view).toBe('home');
    expect(h.state.writes).toEqual([]);
  });

  it('switches from the local-only 3D view', () => {
    const h = harness('home');
    h.observe('Home');
    h.tap('floorplan');
    h.observe('Chores');
    expect(h.state.view).toBe('chores');
  });

  it('switches on an unrelated external change inside the echo window', () => {
    const h = harness('home');
    h.observe('Home');
    h.tap('calendar');
    h.observe('Controls');
    expect(h.state.view).toBe('controls');
  });

  it('switches back to the pre-write value once the echo window has passed', () => {
    const h = harness('home');
    h.observe('Home');
    h.tap('calendar');
    h.observe('Calendar');
    h.advance(ECHO_WINDOW_MS + 1);
    h.observe('Home'); // e.g. an HA "go home" automation
    expect(h.state.view).toBe('home');
  });

  it('switches on a change after the helper was unknown at load', () => {
    const h = harness('home');
    h.observe(null);
    h.observe('Home'); // first real value: baseline
    h.observe('Chores');
    expect(h.state.view).toBe('chores');
  });

  it('switches when the helper returns from unavailable with a different value', () => {
    const h = harness('calendar');
    h.observe('Calendar');
    h.observe(null);
    h.observe('Cameras'); // e.g. an automation set it while HA restarted
    expect(h.state.view).toBe('cameras');
    expect(h.state.writes).toEqual([]);
  });

  it('ignores options that map to no view', () => {
    const h = harness('home');
    h.observe('Home');
    h.observe('Basement');
    expect(h.state.view).toBe('home');
  });

  it('a repeated value is not a change', () => {
    const h = harness('home');
    h.observe('Home');
    h.tap('calendar');
    h.advance(ECHO_WINDOW_MS + 1);
    h.observe('Calendar');
    h.observe('Calendar');
    expect(h.state.view).toBe('calendar');
  });
});

describe('ViewSync: missing helper', () => {
  it('never writes or switches', () => {
    const h = harness('calendar', false);
    h.observe('Home');
    h.observe('Cameras');
    h.tap('chores');
    expect(h.state.view).toBe('chores');
    expect(h.state.writes).toEqual([]);
  });
});

describe('ViewSync: the Photos tab is local-only like 3D', () => {
  it('starting on Photos keeps it and writes nothing', () => {
    const h = harness('photos');
    h.observe('Home');
    expect(h.state.view).toBe('photos');
    expect(h.state.writes).toEqual([]);
  });

  it('tapping Photos writes nothing (the input_select has no Photos option)', () => {
    const h = harness('home');
    h.observe('Home');
    h.tap('photos');
    expect(h.state.writes).toEqual([]);
    expect(h.state.view).toBe('photos');
    h.observe('Home'); // stale poll of the old value: not a change
    expect(h.state.view).toBe('photos');
  });

  it('an external helper change still switches away from Photos', () => {
    const h = harness('home');
    h.observe('Home');
    h.tap('photos');
    h.observe('Calendar');
    expect(h.state.view).toBe('calendar');
  });

  it('Photos tapped while the helper is unavailable stays local when it returns', () => {
    const h = harness('home');
    h.observe('Home');
    h.observe(null);
    h.tap('photos');
    h.observe('Home');
    expect(h.state.view).toBe('photos');
    expect(h.state.writes).toEqual([]);
  });
});
