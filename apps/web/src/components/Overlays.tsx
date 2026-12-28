import { useEffect, useState } from 'react';
import { formatLongDate, formatTime } from '../lib/format';
import { useHelpers } from '../lib/helpers';
import { useNow } from './Header';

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

/**
 * Kiosk screensaver, driven by the kiosk_screensaver helper. A dim clock that
 * drifts a little every minute (burn-in), dismissed locally with a tap. It
 * comes back the next time the helper turns on.
 */
export function Screensaver() {
  const { values } = useHelpers();
  const active = values.kiosk_screensaver === true;
  const [dismissed, setDismissed] = useState(false);
  const now = useNow(15_000);

  useEffect(() => {
    if (!active) setDismissed(false);
  }, [active]);

  if (!active || dismissed) return null;
  const m = now.getMinutes();
  const dx = ((m * 37) % 81) - 40;
  const dy = ((m * 23) % 61) - 30;
  return (
    <button
      type="button"
      className="fixed inset-0 z-50 flex cursor-default flex-col items-center justify-center bg-black text-center"
      onClick={() => setDismissed(true)}
      aria-label="Dismiss screensaver"
    >
      <div style={{ transform: `translate(${dx}px, ${dy}px)` }}>
        <div className="text-[132px] font-extralight leading-none tabular-nums text-white/75">{formatTime(now)}</div>
        <div className="mt-4 text-2xl text-white/45">{formatLongDate(now)}</div>
        {values.dinner_tonight && (
          <div className="mt-8 text-lg text-amber-100/50">Dinner tonight · {values.dinner_tonight}</div>
        )}
        {values.family_note && <div className="mt-2 text-lg text-white/40">{values.family_note}</div>}
        <div className="mt-12 text-sm text-white/25">Tap anywhere to dismiss</div>
      </div>
    </button>
  );
}
