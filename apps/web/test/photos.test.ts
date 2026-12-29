import { describe, expect, it, vi } from 'vitest';
import { LazyLoader, swipeAction, SWIPE_MIN_PX, viewerReducer, type ObserverFactory } from '../src/lib/photos';

describe('photo viewer navigation', () => {
  const closed = { index: null, count: 5 };

  it('opens, wraps next/prev around, and closes', () => {
    let s = viewerReducer(closed, { type: 'open', index: 3 });
    expect(s.index).toBe(3);
    s = viewerReducer(s, { type: 'next' });
    expect(s.index).toBe(4);
    s = viewerReducer(s, { type: 'next' });
    expect(s.index).toBe(0);
    s = viewerReducer(s, { type: 'prev' });
    expect(s.index).toBe(4);
    s = viewerReducer(s, { type: 'close' });
    expect(s.index).toBeNull();
  });

  it('ignores invalid opens and navigation while closed', () => {
    expect(viewerReducer(closed, { type: 'open', index: 9 })).toBe(closed);
    expect(viewerReducer(closed, { type: 'open', index: -1 })).toBe(closed);
    expect(viewerReducer(closed, { type: 'next' })).toBe(closed);
    expect(viewerReducer(closed, { type: 'prev' })).toBe(closed);
    expect(viewerReducer({ index: null, count: 0 }, { type: 'open', index: 0 }).index).toBeNull();
  });

  it('album refresh: clamps the index, closes when the album empties', () => {
    const open = { index: 4, count: 5 };
    expect(viewerReducer(open, { type: 'count', count: 3 })).toEqual({ index: 2, count: 3 });
    expect(viewerReducer(open, { type: 'count', count: 0 })).toEqual({ index: null, count: 0 });
    expect(viewerReducer(closed, { type: 'count', count: 8 })).toEqual({ index: null, count: 8 });
  });
});

describe('swipe', () => {
  it('left = next, right = prev, needs distance and a horizontal gesture', () => {
    expect(swipeAction(-80, 10)).toBe('next');
    expect(swipeAction(80, -10)).toBe('prev');
    expect(swipeAction(-(SWIPE_MIN_PX - 1), 0)).toBeNull(); // a tap / small jitter
    expect(swipeAction(-80, 90)).toBeNull(); // mostly vertical
    expect(swipeAction(0, 0)).toBeNull();
  });
});

/** Mock IntersectionObserver: tests decide which elements intersect. */
function mockObserver() {
  let cb: Parameters<ObserverFactory>[0] = () => undefined;
  const observed = new Set<Element>();
  const factory: ObserverFactory = (c) => {
    cb = c;
    return {
      observe: (el) => void observed.add(el),
      unobserve: (el) => void observed.delete(el),
      disconnect: () => observed.clear(),
    };
  };
  return { factory, observed, fire: (entries: Array<{ target: Element; isIntersecting: boolean }>) => cb(entries) };
}

const el = (n: number) => ({ n }) as unknown as Element;

describe('lazy thumbnails', () => {
  it('loads only tiles near the viewport and unloads them again when scrolled away', () => {
    const io = mockObserver();
    const onChange = vi.fn();
    const l = new LazyLoader(io.factory, onChange);
    const els = Array.from({ length: 600 }, (_, i) => el(i));
    els.forEach((e, i) => l.track(`p${i}`, e));
    expect(io.observed.size).toBe(600);
    expect(l.isNear('p0')).toBe(false); // nothing loads before the observer says so

    io.fire(els.slice(0, 24).map((target) => ({ target, isIntersecting: true })));
    expect(onChange).toHaveBeenLastCalledWith(new Set(els.slice(0, 24).map((_, i) => `p${i}`)));
    expect(l.isNear('p23')).toBe(true);
    expect(l.isNear('p24')).toBe(false);

    // Scroll: first rows leave, next rows enter. Loaded set stays bounded.
    io.fire([
      ...els.slice(0, 12).map((target) => ({ target, isIntersecting: false })),
      ...els.slice(24, 36).map((target) => ({ target, isIntersecting: true })),
    ]);
    const near = onChange.mock.calls.at(-1)![0] as Set<string>;
    expect(near.size).toBe(24);
    expect(near.has('p0')).toBe(false);
    expect(near.has('p35')).toBe(true);
  });

  it('does not report unchanged entries, untracks unmounted tiles, disposes', () => {
    const io = mockObserver();
    const onChange = vi.fn();
    const l = new LazyLoader(io.factory, onChange);
    const a = el(1);
    l.track('a', a);
    io.fire([{ target: a, isIntersecting: false }]);
    expect(onChange).not.toHaveBeenCalled();
    io.fire([{ target: a, isIntersecting: true }]);
    expect(onChange).toHaveBeenCalledTimes(1);
    l.track('a', null); // unmounted
    expect(io.observed.has(a)).toBe(false);
    expect(l.isNear('a')).toBe(false);
    io.fire([{ target: el(99), isIntersecting: true }]); // unknown element
    expect(onChange).toHaveBeenCalledTimes(2);
    l.track('b', el(2));
    l.dispose();
    expect(io.observed.size).toBe(0);
  });
});
