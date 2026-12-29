import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CubeIcon } from '../components/Icons';
import { useScreensaver } from '../components/Screensaver';
import {
  House3dBridge,
  house3dLightsFromState,
  house3dPlaceholderText,
  house3dShouldPause,
  HOUSE3D_MODEL_URL,
  HOUSE3D_STATUS_URL,
  watchVisibility,
} from '../lib/house3d';
import { useEntityState } from '../lib/LiveContext';
import type { House3dStatus } from '../lib/types';
import { useResource } from '../lib/useResource';
import type { ViewProps } from './registry';

/**
 * 3D tab: the user's house model (add-on option house3d_path), served and
 * rewritten for offline use by the BFF (/api/house3d/model), in a
 * same-origin iframe. Switching tabs unmounts the iframe, which releases its
 * WebGL context and GPU memory. Rendering pauses while the screensaver is up
 * or the page is hidden; touches in the model reset the screensaver timer.
 * With house3d_lights_entity set, its on/off state drives the model's
 * Lights toggle.
 */
export function FloorplanView({ config }: ViewProps) {
  const r = useResource<House3dStatus>(HOUSE3D_STATUS_URL, { intervalMs: 5 * 60_000 });
  const status: House3dStatus | null = r.data ?? (config.house3d ? { ...config.house3d } : null);
  const [error, setError] = useState<string | null>(null);
  const lights = house3dLightsFromState(useEntityState(config.house3d_lights_entity || null));
  return <FloorplanBody status={status} error={error} onError={setError} lights={lights} />;
}

/** Presentational switch (exported for tests). */
export function FloorplanBody({
  status,
  error,
  onError,
  lights = null,
}: {
  status: House3dStatus | null;
  error: string | null;
  onError: (reason: string) => void;
  /** Wanted state of the model's Lights toggle (null = leave it alone). */
  lights?: boolean | null;
}) {
  if (!status) return <div className="flex h-full items-center justify-center text-white/40">Loading…</div>;
  if (error) return <House3dUnsupported />;
  if (!status.available) return <House3dPlaceholder status={status} />;
  return <House3dFrame onError={onError} lights={lights} />;
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center">
      <div className="glass flex max-w-[560px] flex-col items-center gap-4 px-10 py-12 text-center">
        <div className="flex h-20 w-20 items-center justify-center rounded-3xl bg-accent/15 text-indigo-200">
          <CubeIcon size={44} />
        </div>
        <h2 className="text-2xl font-semibold text-white">{title}</h2>
        {children}
      </div>
    </div>
  );
}

export function House3dPlaceholder({ status }: { status: Pick<House3dStatus, 'configured' | 'reason'> }) {
  const t = house3dPlaceholderText(status);
  return (
    <Card title={t.title}>
      <p className="text-[15px] leading-relaxed text-white/60">{t.detail}</p>
      <p className="text-[15px] leading-relaxed text-white/60">
        Set <code className="rounded bg-white/10 px-1.5 py-0.5 text-white/80">house3d_path</code> in the add-on
        options, for example{' '}
        <code className="rounded bg-white/10 px-1.5 py-0.5 text-white/80">/share/skylight/house.html</code> or{' '}
        <code className="rounded bg-white/10 px-1.5 py-0.5 text-white/80">/homeassistant/www/house.html</code>.
      </p>
    </Card>
  );
}

export function House3dUnsupported() {
  return (
    <Card title="3D not supported on this device">
      <p className="text-[15px] leading-relaxed text-white/60">
        This tablet's browser can't run the 3D view (WebGL2 is unavailable). The rest of the dashboard works as usual.
      </p>
    </Card>
  );
}

function usePageHidden(): boolean {
  const [hidden, setHidden] = useState(() => typeof document !== 'undefined' && document.hidden);
  useEffect(() => {
    setHidden(document.hidden);
    return watchVisibility(document, setHidden);
  }, []);
  return hidden;
}

function House3dFrame({ onError, lights }: { onError: (reason: string) => void; lights: boolean | null }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const { active, noteActivity } = useScreensaver();
  const hidden = usePageHidden();
  const handlers = useRef({ noteActivity, onError });
  handlers.current = { noteActivity, onError };

  const bridge = useRef<House3dBridge | null>(null);
  if (bridge.current === null) {
    bridge.current = new House3dBridge({
      getFrame: () => frame.current?.contentWindow ?? null,
      onActivity: () => handlers.current.noteActivity(),
      onError: (reason) => handlers.current.onError(reason),
      targetOrigin: typeof window !== 'undefined' ? window.location.origin : '*',
    });
  }

  useEffect(() => {
    const b = bridge.current!;
    const onMessage = (e: MessageEvent) => {
      b.handleMessage(e);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const paused = house3dShouldPause(active, hidden);
  useEffect(() => {
    bridge.current!.setPaused(paused);
  }, [paused]);

  useEffect(() => {
    bridge.current!.setLights(lights);
  }, [lights]);

  // No .glass here: blur behind a full-size WebGL iframe would cost GPU for nothing.
  return (
    <div className="h-full w-full overflow-hidden rounded-3xl border border-white/10 bg-black/30">
      <iframe
        ref={frame}
        src={HOUSE3D_MODEL_URL}
        title="3D floor plan"
        className="block h-full w-full border-0"
        allow="fullscreen"
      />
    </div>
  );
}
