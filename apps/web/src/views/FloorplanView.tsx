import { CubeIcon } from '../components/Icons';
import type { ViewProps } from './registry';

/**
 * v2 placeholder. The 3D floor plan will render configured entities
 * (lights, doors, climate zones) on a low-poly model of the home.
 * See docs/architecture.md ("v2: 3D floor plan").
 */
export function FloorplanView({ config }: ViewProps) {
  const count = [
    config.lights,
    config.fans,
    config.climate,
    config.covers,
    config.locks,
    config.safety_sensors,
    config.telemetry_sensors,
    config.homeInfo,
    config.cameras,
  ].reduce((n, l) => n + l.length, 0);
  return (
    <div className="flex h-full items-center justify-center">
      <div className="glass flex max-w-[520px] flex-col items-center gap-4 px-10 py-12 text-center">
        <div className="flex h-20 w-20 items-center justify-center rounded-3xl bg-accent/15 text-indigo-200">
          <CubeIcon size={44} />
        </div>
        <h2 className="text-2xl font-semibold text-white">3D floor plan is coming soon</h2>
        <p className="text-[15px] leading-relaxed text-white/60">
          A live, touchable model of the home is planned for v2. Rooms will light up as lights turn on, doors will show
          when they're open, and tapping a room will bring up its controls.
        </p>
        <p className="text-xs text-white/40">{count} entities are already mapped and ready.</p>
      </div>
    </div>
  );
}
