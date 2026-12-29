import { memo, useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { Skeleton } from '../components/Card';
import { PhotoIcon, PlayIcon } from '../components/Icons';
import { PhotoViewer } from '../components/PhotoViewer';
import { useScreensaver } from '../components/Screensaver';
import { LazyLoader, viewerReducer } from '../lib/photos';
import { photoUrl } from '../lib/screensaver';
import type { ScreensaverData } from '../lib/types';
import type { ViewProps } from './registry';

/** Thumbnails stay loaded this far outside the visible area. */
const LAZY_MARGIN = '480px 0px';

/**
 * Lazy thumbnails: one shared IntersectionObserver (viewport root; the
 * scrolling grid clips its tiles, which IntersectionObserver accounts for).
 * Returns the ids near the viewport and a stable ref callback per id.
 */
function useLazyThumbs() {
  const [near, setNear] = useState<ReadonlySet<string>>(() => new Set());
  const loader = useRef<LazyLoader | null>(null);
  const refs = useRef(new Map<string, (el: Element | null) => void>());
  const get = useCallback(() => {
    if (loader.current === null && typeof IntersectionObserver !== 'undefined') {
      loader.current = new LazyLoader((cb) => new IntersectionObserver(cb, { rootMargin: LAZY_MARGIN }), setNear);
    }
    return loader.current;
  }, []);
  useEffect(
    () => () => {
      loader.current?.dispose();
      loader.current = null;
    },
    [],
  );
  const refFor = useCallback(
    (id: string) => {
      let fn = refs.current.get(id);
      if (!fn) {
        fn = (el: Element | null) => get()?.track(id, el);
        refs.current.set(id, fn);
      }
      return fn;
    },
    [get],
  );
  const noObserver = typeof IntersectionObserver === 'undefined';
  return { near, refFor, noObserver };
}

const Tile = memo(function Tile({
  id,
  index,
  near,
  tileRef,
  onOpen,
}: {
  id: string;
  index: number;
  near: boolean;
  tileRef: (el: Element | null) => void;
  onOpen: (index: number) => void;
}) {
  return (
    <button
      ref={tileRef}
      type="button"
      onClick={() => onOpen(index)}
      className="pressable relative aspect-square min-h-[48px] overflow-hidden rounded-xl bg-white/5"
      aria-label={`Open photo ${index + 1}`}
    >
      {near && (
        <img
          src={photoUrl(id, 'thumb')}
          alt=""
          decoding="async"
          draggable={false}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
    </button>
  );
});

function emptyMessage(data: ScreensaverData): { title: string; hint: string } {
  if (data.source === 'none') {
    return {
      title: 'No photo album connected',
      hint: 'Set screensaver_album_url to a public iCloud shared album link in the add-on options.',
    };
  }
  if (data.error) {
    return { title: 'The photo album can’t be reached right now', hint: 'It will be retried automatically.' };
  }
  return { title: 'This album has no photos yet', hint: 'New photos show up within about 30 minutes.' };
}

/**
 * Photos tab: thumbnail grid of the screensaver album (lazy-loaded), a
 * full-screen viewer and "Play slideshow". Local-only view (no
 * active_view option), like the 3D tab.
 */
export function PhotosView(_props: ViewProps) {
  const { data, play } = useScreensaver();
  const photos = data?.photos ?? [];
  const [viewer, dispatch] = useReducer(viewerReducer, { index: null, count: photos.length });
  const { near, refFor, noObserver } = useLazyThumbs();

  useEffect(() => dispatch({ type: 'count', count: photos.length }), [photos.length]);
  const open = useCallback((index: number) => dispatch({ type: 'open', index }), []);

  if (!data) {
    return (
      <div className="glass h-full p-4">
        <Skeleton lines={4} />
      </div>
    );
  }

  if (photos.length === 0) {
    const m = emptyMessage(data);
    return (
      <div className="glass flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <PhotoIcon size={48} className="text-white/35" />
        <p className="text-lg text-white/75">{m.title}</p>
        <p className="max-w-md text-sm text-white/45">{m.hint}</p>
      </div>
    );
  }

  return (
    <section className="glass flex h-full min-h-0 flex-col p-3">
      <header className="mb-2 flex min-h-[48px] items-center gap-3 px-1">
        <h2 className="card-title">Photos</h2>
        <span className="text-sm text-white/50">
          {photos.length} photo{photos.length === 1 ? '' : 's'}
          {data.demo && data.source === 'demo' ? ' · demo' : ''}
        </span>
        <div className="flex-1" />
        <button
          type="button"
          onClick={play}
          className="pressable glass-chip flex min-h-[48px] items-center gap-2 px-4 text-sm font-medium text-white"
        >
          <PlayIcon size={18} />
          Play slideshow
        </button>
      </header>
      <div className="scroll-y min-h-0 flex-1">
        <div className="grid grid-cols-6 gap-2 pb-1">
          {photos.map((p, i) => (
            <Tile key={p.id} id={p.id} index={i} near={noObserver || near.has(p.id)} tileRef={refFor(p.id)} onOpen={open} />
          ))}
        </div>
      </div>
      {viewer.index !== null && (
        <PhotoViewer
          photos={photos}
          index={viewer.index}
          onNext={() => dispatch({ type: 'next' })}
          onPrev={() => dispatch({ type: 'prev' })}
          onClose={() => dispatch({ type: 'close' })}
        />
      )}
    </section>
  );
}
