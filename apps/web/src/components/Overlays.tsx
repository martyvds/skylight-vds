import { useEffect } from 'react';

/**
 * Night dim: a static, non-interactive dark layer over the whole dashboard
 * (no filters or blur, cheap for the GPU). Text stays readable at 55%.
 */
export function NightDimOverlay({ on }: { on: boolean }) {
  useEffect(() => {
    document.documentElement.classList.toggle('night-dim', on);
  }, [on]);
  if (!on) return null;
  return <div className="pointer-events-none fixed inset-0 z-40 bg-black/55" aria-hidden="true" />;
}

// The kiosk screensaver (helper kiosk_screensaver, idle, Play slideshow) lives
// in components/Screensaver.tsx.
