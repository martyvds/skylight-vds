import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadNearbyThumbnails, startThumbnailFallback, swipeAction, SWIPE_MIN_PX, thumbnailLoading, nextThumbnailAttempt, THUMB_RETRY_DELAYS_MS, thumbnailUrl, viewerReducer } from '../src/lib/photos';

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

  it('next/prev step over photos that failed to load; close when all failed', () => {
    const open = { index: 1, count: 5 };
    const bad = new Set([2, 3]);
    const skip = (i: number) => bad.has(i);
    expect(viewerReducer(open, { type: 'next', skip }).index).toBe(4);
    expect(viewerReducer({ index: 4, count: 5 }, { type: 'prev', skip }).index).toBe(1);
    expect(viewerReducer({ index: 0, count: 5 }, { type: 'prev', skip }).index).toBe(4);
    expect(viewerReducer(open, { type: 'next', skip: () => true }).index).toBeNull();
    // Only the open photo is good: stays put.
    expect(viewerReducer(open, { type: 'next', skip: (i) => i !== 1 })).toBe(open);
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

describe('thumbnail loading and fallbacks', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function fixture(height = 600, count = 60) {
    const listeners = new Map<string, () => void>();
    const state = { scrollTop: 0 };
    const images = Array.from({ length: count }, (_, i) => {
      const row = Math.floor(i / 6);
      return {
        loading: thumbnailLoading(i, count) as string,
        getAttribute() {
          return this.loading;
        },
        setAttribute(_name: string, value: string) {
          this.loading = value;
        },
        getBoundingClientRect() {
          const top = row * 200 - state.scrollTop;
          return { top, bottom: top + 200, width: height ? 200 : 0, height: height ? 200 : 0 };
        },
      };
    });
    const container = {
      getBoundingClientRect: () => ({ top: 0, bottom: height, width: height ? 1200 : 0, height }),
      querySelectorAll: () => images,
      addEventListener: (k: string, f: () => void) => listeners.set(k, f),
      removeEventListener: (k: string) => listeners.delete(k),
    };
    return { images, state, listeners, el: container as unknown as HTMLElement };
  }

  function stubWindow(f: ReturnType<typeof fixture>) {
    vi.stubGlobal('IntersectionObserver', undefined);
    vi.stubGlobal('window', {
      addEventListener: (k: string, fn: () => void) => f.listeners.set('window:' + k, fn),
      removeEventListener: (k: string) => f.listeners.delete('window:' + k),
    });
  }

  it('loads a 16-photo album immediately and defers later tiles of a large album', () => {
    expect(Array.from({ length: 16 }, (_, i) => thumbnailLoading(i, 16)).every((x) => x === 'eager')).toBe(true);
    expect(thumbnailLoading(0, 500)).toBe('eager');
    expect(thumbnailLoading(23, 500)).toBe('eager');
    expect(thumbnailLoading(24, 500)).toBe('lazy');
  });

  it('retry schedule: thumbnail after 2 s, again after 6 s, then the full-size URL, then give up', () => {
    vi.stubGlobal('document', { baseURI: 'http://dash.local/app/' });
    expect(THUMB_RETRY_DELAYS_MS).toEqual([2000, 6000]);
    expect(thumbnailUrl('abc')).toBe('http://dash.local/app/api/screensaver/photo/abc?size=thumb');
    expect(nextThumbnailAttempt('abc', 1)).toEqual({ url: 'http://dash.local/app/api/screensaver/photo/abc?size=thumb&retry=1', delayMs: 2000 });
    expect(nextThumbnailAttempt('abc', 2)).toEqual({ url: 'http://dash.local/app/api/screensaver/photo/abc?size=thumb&retry=2', delayMs: 6000 });
    // Full size: same URL as the viewer (no size=thumb), loaded right away.
    expect(nextThumbnailAttempt('abc', 3)).toEqual({ url: 'http://dash.local/app/api/screensaver/photo/abc', delayMs: 0 });
    expect(nextThumbnailAttempt('abc', 4)).toBeNull();
    expect(nextThumbnailAttempt('abc', 9)).toBeNull();
    // Every attempt URL is distinct, so a failed response is never reused.
    const urls = [thumbnailUrl('abc'), ...[1, 2, 3].map((n) => nextThumbnailAttempt('abc', n)!.url)];
    expect(new Set(urls).size).toBe(4);
  });

  it('after 1.5 seconds promotes nearby thumbnails without any IntersectionObserver', () => {
    vi.useFakeTimers();
    const f = fixture();
    stubWindow(f);
    const stop = startThumbnailFallback(f.el);
    vi.advanceTimersByTime(1499);
    expect(f.images[24]!.loading).toBe('lazy');
    vi.advanceTimersByTime(1);
    expect(f.images[24]!.loading).toBe('eager');
    expect(f.images[59]!.loading).toBe('lazy');

    // Scrolling the grid container itself loads the newly visible tiles.
    f.state.scrollTop = 1400;
    f.listeners.get('scroll')!();
    vi.advanceTimersByTime(100);
    expect(f.images[59]!.loading).toBe('eager');
    stop();
    expect(f.listeners.size).toBe(0);
  });

  it('works as a timed fallback when an observer exists but never reports', () => {
    vi.useFakeTimers();
    const observe = vi.fn();
    const f = fixture();
    stubWindow(f);
    vi.stubGlobal('IntersectionObserver', class { observe = observe; });
    const stop = startThumbnailFallback(f.el);
    vi.advanceTimersByTime(1500);
    expect(f.images[30]!.loading).toBe('eager');
    expect(observe).not.toHaveBeenCalled();
    stop();
  });

  it('loads only the first screenful when the grid has no size yet', () => {
    const f = fixture(0);
    f.images[0]!.loading = 'lazy';
    loadNearbyThumbnails(f.el);
    expect(f.images[0]!.loading).toBe('eager');
    expect(f.images[50]!.loading).toBe('lazy');
  });

  it('cancels pending fallback work on unmount', () => {
    vi.useFakeTimers();
    const f = fixture();
    stubWindow(f);
    const stop = startThumbnailFallback(f.el);
    f.listeners.get('scroll')!();
    stop();
    vi.advanceTimersByTime(3000);
    expect(f.images[24]!.loading).toBe('lazy');
    expect(f.listeners.size).toBe(0);
  });
});
