import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { photoUrl } from '../lib/screensaver';
import { swipeAction } from '../lib/photos';
import type { ScreensaverPhoto } from '../lib/types';
import { ChevronLeftIcon, ChevronRightIcon, CloseIcon } from './Icons';
import { LetterboxedPhoto } from './Screensaver';

interface PhotoViewerProps {
  photos: ScreensaverPhoto[];
  index: number;
  onNext: () => void;
  onPrev: () => void;
  onClose: () => void;
  /** The open photo failed to load: the parent marks it bad and moves on. */
  onFailed: (id: string) => void;
}

/**
 * Full-screen photo viewer: swipe left/right or the arrow buttons for
 * next/prev, close button (and Escape). Same blur-fill letterbox as the
 * screensaver. Sits below the night-dim layer (z-30 < z-40) so it dims at
 * night, and below the screensaver (z-50), which still starts after the
 * idle timeout: every touch here counts as activity.
 */
export function PhotoViewer({ photos, index, onNext, onPrev, onClose, onFailed }: PhotoViewerProps) {
  const photo = photos[index];
  const start = useRef<{ x: number; y: number; id: number } | null>(null);

  // Keyboard: arrows and Escape.
  const handlers = useRef({ onNext, onPrev, onClose });
  handlers.current = { onNext, onPrev, onClose };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') handlers.current.onNext();
      else if (e.key === 'ArrowLeft') handlers.current.onPrev();
      else if (e.key === 'Escape') handlers.current.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Preload only the next photo.
  const nextId = photos.length > 1 ? photos[(index + 1) % photos.length]?.id : undefined;
  useEffect(() => {
    if (!nextId) return;
    const img = new Image();
    img.decoding = 'async';
    img.src = photoUrl(nextId);
    return () => {
      img.onload = null;
    };
  }, [nextId]);

  if (!photo) return null;
  // Portal: .glass (backdrop-filter) would otherwise become the containing
  // block of this position: fixed layer.
  return createPortal(
    <div
      className="fixed inset-0 z-30 select-none bg-black"
      style={{ touchAction: 'none' }}
      role="dialog"
      aria-label={`Photo ${index + 1} of ${photos.length}`}
      onPointerDown={(e) => {
        start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
      }}
      onPointerUp={(e) => {
        const s = start.current;
        start.current = null;
        if (!s || s.id !== e.pointerId) return;
        const a = swipeAction(e.clientX - s.x, e.clientY - s.y);
        if (a === 'next') onNext();
        else if (a === 'prev') onPrev();
      }}
      onPointerCancel={() => {
        start.current = null;
      }}
    >
      <LetterboxedPhoto key={photo.id} id={photo.id} label={`Photo ${index + 1}`} onError={() => onFailed(photo.id)} />
      <div className="pointer-events-none absolute left-6 top-5 rounded-full bg-black/40 px-3 py-1 text-sm tabular-nums text-white/80">
        {index + 1} / {photos.length}
      </div>
      <button
        type="button"
        onClick={onClose}
        onPointerDown={(e) => e.stopPropagation()}
        className="pressable absolute right-4 top-4 flex h-14 w-14 items-center justify-center rounded-full bg-black/45 text-white"
        aria-label="Close photo"
      >
        <CloseIcon size={28} />
      </button>
      {photos.length > 1 && (
        <>
          <div className="pointer-events-none absolute inset-y-0 left-4 flex items-center">
            <button
              type="button"
              onClick={onPrev}
              onPointerDown={(e) => e.stopPropagation()}
              className="pressable pointer-events-auto flex h-16 w-16 items-center justify-center rounded-full bg-black/45 text-white"
              aria-label="Previous photo"
            >
              <ChevronLeftIcon size={34} />
            </button>
          </div>
          <div className="pointer-events-none absolute inset-y-0 right-4 flex items-center">
            <button
              type="button"
              onClick={onNext}
              onPointerDown={(e) => e.stopPropagation()}
              className="pressable pointer-events-auto flex h-16 w-16 items-center justify-center rounded-full bg-black/45 text-white"
              aria-label="Next photo"
            >
              <ChevronRightIcon size={34} />
            </button>
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}
