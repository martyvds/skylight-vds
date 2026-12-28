import { useEffect, useState } from 'react';
import { apiUrl } from '../lib/url';
import { CameraIcon } from './Icons';

/**
 * Periodic snapshot (not a stream): cheap for the Mali GPU and HA alike.
 * The next frame is preloaded off-screen and swapped in to avoid flicker.
 */
export function CameraTile({
  id,
  label,
  refreshSeconds,
  paused,
  className = '',
}: {
  id: string;
  label: string;
  refreshSeconds: number;
  paused: boolean;
  className?: string;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (paused) return;
    let cancelled = false;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      const next = apiUrl(`api/cameras/${encodeURIComponent(id)}?t=${Date.now()}`);
      const img = new Image();
      img.onload = () => {
        if (cancelled) return;
        setSrc(next);
        setFailed(false);
      };
      img.onerror = () => {
        if (!cancelled) setFailed(true);
      };
      img.src = next;
    };
    load();
    const t = window.setInterval(load, Math.max(5, refreshSeconds) * 1000);
    return () => {
      cancelled = true;
      window.clearInterval(t);
    };
  }, [id, refreshSeconds, paused]);

  return (
    <div className={`relative min-h-0 overflow-hidden rounded-xl bg-black/30 ${className}`}>
      {src && !failed ? (
        <img src={src} alt={label} className="h-full w-full object-cover" draggable={false} />
      ) : (
        <div className="flex h-full items-center justify-center text-white/30">
          <CameraIcon size={28} />
        </div>
      )}
      <span className="absolute bottom-1.5 left-1.5 rounded-md bg-black/55 px-1.5 py-0.5 text-xs text-white/85">
        {label}
        {failed ? ' · unavailable' : ''}
      </span>
    </div>
  );
}
