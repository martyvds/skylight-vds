/**
 * Photos tab logic without React: viewer navigation, swipe detection and the
 * lazy thumbnail loader. See views/PhotosView.tsx and components/PhotoViewer.tsx.
 */

/* ------------------------------ viewer navigation ------------------------------ */

export interface ViewerState {
  /** Index of the open photo, or null when the viewer is closed. */
  index: number | null;
  count: number;
}

export type ViewerAction =
  | { type: 'open'; index: number }
  | { type: 'next' }
  | { type: 'prev' }
  | { type: 'close' }
  | { type: 'count'; count: number };

/** Next/prev wrap around; a shrinking album clamps the index (or closes when empty). */
export function viewerReducer(s: ViewerState, a: ViewerAction): ViewerState {
  switch (a.type) {
    case 'open':
      return s.count > 0 && a.index >= 0 && a.index < s.count ? { ...s, index: a.index } : s;
    case 'next':
      return s.index === null || s.count === 0 ? s : { ...s, index: (s.index + 1) % s.count };
    case 'prev':
      return s.index === null || s.count === 0 ? s : { ...s, index: (s.index - 1 + s.count) % s.count };
    case 'close':
      return s.index === null ? s : { ...s, index: null };
    case 'count': {
      const count = Math.max(0, a.count);
      if (s.index === null) return { index: null, count };
      return { count, index: count === 0 ? null : Math.min(s.index, count - 1) };
    }
  }
}

/* ------------------------------ swipe ------------------------------ */

export const SWIPE_MIN_PX = 50;

/**
 * Horizontal swipe → 'next' (finger moved left) / 'prev' (moved right).
 * Needs SWIPE_MIN_PX and a mostly horizontal movement.
 */
export function swipeAction(dx: number, dy: number): 'next' | 'prev' | null {
  if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 1.2) return null;
  return dx < 0 ? 'next' : 'prev';
}

/* ------------------------------ lazy loading ------------------------------ */

export interface ObserverLike {
  observe(el: Element): void;
  unobserve(el: Element): void;
  disconnect(): void;
}

export type ObserverFactory = (
  cb: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void,
) => ObserverLike;

/**
 * Tracks which thumbnails are near the viewport through one shared
 * IntersectionObserver (with a generous rootMargin). A tile only has an
 * <img src> while it is near the viewport; scrolled far away it drops it
 * again, so a 500+ photo album keeps only a screenful or two of decoded
 * thumbnails in memory.
 */
export class LazyLoader {
  private readonly observer: ObserverLike;
  private readonly ids = new Map<Element, string>();
  private readonly els = new Map<string, Element>();
  private readonly near = new Set<string>();

  constructor(
    factory: ObserverFactory,
    private readonly onChange: (near: ReadonlySet<string>) => void,
  ) {
    this.observer = factory((entries) => {
      let changed = false;
      for (const e of entries) {
        const id = this.ids.get(e.target);
        if (id === undefined) continue;
        if (e.isIntersecting && !this.near.has(id)) {
          this.near.add(id);
          changed = true;
        } else if (!e.isIntersecting && this.near.delete(id)) {
          changed = true;
        }
      }
      if (changed) this.onChange(new Set(this.near));
    });
  }

  /** Start (el) or stop (null) watching the tile for `id`. */
  track(id: string, el: Element | null): void {
    const prev = this.els.get(id);
    if (prev && prev !== el) {
      this.observer.unobserve(prev);
      this.ids.delete(prev);
      this.els.delete(id);
      if (this.near.delete(id)) this.onChange(new Set(this.near));
    }
    if (el && prev !== el) {
      this.ids.set(el, id);
      this.els.set(id, el);
      this.observer.observe(el);
    }
  }

  isNear(id: string): boolean {
    return this.near.has(id);
  }

  dispose(): void {
    this.observer.disconnect();
    this.ids.clear();
    this.els.clear();
    this.near.clear();
  }
}
