/**
 * Photos tab logic without React: viewer navigation, swipe detection and the
 * thumbnail loader. See views/PhotosView.tsx and components/PhotoViewer.tsx.
 */
import { photoUrl } from './screensaver';

/* ------------------------------ viewer navigation ------------------------------ */

export interface ViewerState {
  /** Index of the open photo, or null when the viewer is closed. */
  index: number | null;
  count: number;
}

/** `skip(i)` true = photo i failed to load this session; next/prev step over it. */
export type ViewerAction =
  | { type: 'open'; index: number }
  | { type: 'next'; skip?: (index: number) => boolean }
  | { type: 'prev'; skip?: (index: number) => boolean }
  | { type: 'close' }
  | { type: 'count'; count: number };

function step(s: ViewerState, dir: 1 | -1, skip?: (index: number) => boolean): ViewerState {
  if (s.index === null || s.count === 0) return s;
  let i = s.index;
  for (let n = 0; n < s.count; n++) {
    i = (i + dir + s.count) % s.count;
    if (!skip || !skip(i)) return i === s.index ? s : { ...s, index: i };
  }
  // Every photo failed: close rather than show a broken image.
  return { ...s, index: null };
}

/**
 * Next/prev wrap around (stepping over skipped photos; closes when all are
 * skipped); a shrinking album clamps the index (or closes when empty).
 */
export function viewerReducer(s: ViewerState, a: ViewerAction): ViewerState {
  switch (a.type) {
    case 'open':
      return s.count > 0 && a.index >= 0 && a.index < s.count ? { ...s, index: a.index } : s;
    case 'next':
      return step(s, 1, a.skip);
    case 'prev':
      return step(s, -1, a.skip);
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

/* ------------------------------ thumbnails ------------------------------ */

/** Albums this small load every thumbnail immediately, with no lazy-loading gate. */
export const EAGER_THUMB_COUNT = 24;
export const THUMB_FALLBACK_MS = 1500;
/** A failed thumbnail is retried after 2 s, then 6 s, then the full-size image is tried once. */
export const THUMB_RETRY_DELAYS_MS = [2_000, 6_000];
const THUMB_MARGIN = 480;

export function thumbnailLoading(index: number, count: number): 'eager' | 'lazy' {
  return count <= EAGER_THUMB_COUNT || index < EAGER_THUMB_COUNT ? 'eager' : 'lazy';
}

export interface ThumbnailAttempt {
  url: string;
  /** Wait this long before loading `url`. */
  delayMs: number;
}

/** URL of the first thumbnail load. */
export function thumbnailUrl(id: string): string {
  return photoUrl(id, 'thumb');
}

/**
 * What to load after `failures` failed loads of a tile's image (bounded):
 * 1 → the thumbnail again after 2 s, 2 → again after 6 s (distinct URLs so
 * a failed response is never reused), 3 → the full-size image, 4+ → null:
 * give up and hide the <img> so no broken-image icon shows.
 */
export function nextThumbnailAttempt(id: string, failures: number): ThumbnailAttempt | null {
  const delay = THUMB_RETRY_DELAYS_MS[failures - 1];
  if (delay !== undefined) return { url: `${thumbnailUrl(id)}&retry=${failures}`, delayMs: delay };
  if (failures === THUMB_RETRY_DELAYS_MS.length + 1) return { url: photoUrl(id), delayMs: 0 };
  return null;
}

/** Promote nearby lazy images to eager using plain layout measurements. */
export function loadNearbyThumbnails(container: HTMLElement): void {
  const box = container.getBoundingClientRect();
  const images = Array.from(container.querySelectorAll('img'));
  images.forEach((img, i) => {
    if (img.getAttribute('loading') !== 'lazy') return;
    const r = img.getBoundingClientRect();
    const unmeasured = box.height <= 0 || box.width <= 0 || r.width <= 0 || r.height <= 0;
    const nearby = unmeasured
      ? i < EAGER_THUMB_COUNT
      : r.bottom >= box.top - THUMB_MARGIN && r.top <= box.bottom + THUMB_MARGIN;
    if (nearby) img.setAttribute('loading', 'eager');
  });
}

/**
 * Independent fallback for native lazy loading: after a short delay, and on
 * every scroll of the actual grid container, promote nearby images to eager.
 * Does not use IntersectionObserver.
 */
export function startThumbnailFallback(container: HTMLElement): () => void {
  let pending: ReturnType<typeof setTimeout> | null = null;
  const check = () => {
    pending = null;
    loadNearbyThumbnails(container);
  };
  const initial = setTimeout(check, THUMB_FALLBACK_MS);
  const schedule = () => {
    if (pending === null) pending = setTimeout(check, 100);
  };
  container.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  return () => {
    clearTimeout(initial);
    if (pending !== null) clearTimeout(pending);
    container.removeEventListener('scroll', schedule);
    window.removeEventListener('resize', schedule);
  };
}
