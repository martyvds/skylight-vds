import { memo, useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { Skeleton } from '../components/Card';
import { PhotoIcon, PlayIcon } from '../components/Icons';
import { PhotoViewer } from '../components/PhotoViewer';
import { useScreensaver } from '../components/Screensaver';
import {
  nextThumbnailAttempt,
  startThumbnailFallback,
  thumbnailLoading,
  thumbnailUrl,
  viewerReducer,
} from '../lib/photos';
import { badPhotos } from '../lib/screensaver';
import type { ScreensaverData } from '../lib/types';
import type { ViewProps } from './registry';

const Tile = memo(function Tile({
  id,
  index,
  loading,
  onOpen,
}: {
  id: string;
  index: number;
  loading: 'eager' | 'lazy';
  onOpen: (index: number) => void;
}) {
  // Failed loads so far; the retry schedule lives in nextThumbnailAttempt.
  const [failures, setFailures] = useState(0);
  const [src, setSrc] = useState(() => thumbnailUrl(id));
  const [hidden, setHidden] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
    },
    [],
  );
  const onError = useCallback(() => {
    if (timer.current !== null) return;
    const n = failures + 1;
    const next = nextThumbnailAttempt(id, n);
    setFailures(n);
    if (!next) {
      setHidden(true); // leave the tile background, never the broken-image icon
      return;
    }
    timer.current = setTimeout(() => {
      timer.current = null;
      setSrc(next.url);
    }, next.delayMs);
  }, [id, failures]);
  return (
    <button
      type="button"
      onClick={() => onOpen(index)}
      className="pressable relative aspect-square min-h-[48px] overflow-hidden rounded-xl bg-white/5"
      aria-label={"Open photo " + (index + 1)}
    >
      {!hidden && (
        <img
          src={src}
          alt=""
          loading={failures > 0 ? 'eager' : loading}
          decoding="async"
          draggable={false}
          onError={onError}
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
  const gridScroll = useRef<HTMLDivElement | null>(null);

  useEffect(() => dispatch({ type: 'count', count: photos.length }), [photos.length]);
  const hasPhotos = photos.length > 0;
  useEffect(() => {
    const container = gridScroll.current;
    if (!container || !hasPhotos) return;
    return startThumbnailFallback(container);
  }, [hasPhotos, photos.length]);

  const open = useCallback((index: number) => dispatch({ type: 'open', index }), []);
  const skip = (i: number) => {
    const p = photos[i];
    return !p || badPhotos.has(p.id);
  };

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
      <div ref={gridScroll} className="scroll-y min-h-0 flex-1">
        <div className="grid grid-cols-6 gap-2 pb-1">
          {photos.map((p, i) => (
            <Tile key={p.id} id={p.id} index={i} loading={thumbnailLoading(i, photos.length)} onOpen={open} />
          ))}
        </div>
      </div>
      {viewer.index !== null && (
        <PhotoViewer
          photos={photos}
          index={viewer.index}
          onNext={() => dispatch({ type: 'next', skip })}
          onPrev={() => dispatch({ type: 'prev', skip })}
          onFailed={(id) => {
            badPhotos.mark(id);
            dispatch({ type: 'next', skip });
          }}
          onClose={() => dispatch({ type: 'close' })}
        />
      )}
    </section>
  );
}
