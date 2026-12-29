import { Card, Empty, Skeleton } from '../components/Card';
import {
  ClimateSection,
  ErrorNote,
  FansSection,
  GarageLocksSection,
  LightsSection,
  MediaSection,
  ScenesSection,
  useControls,
} from '../widgets/controls';
import type { ViewProps } from './registry';

/** Controls view: scenes, climate | lights, fans | garage, locks, media. */
export function ControlsView({ config }: ViewProps) {
  const c = useControls(config);
  const d = c.r.data;
  if (!config.widgets.controls) return <Empty>No controls configured.</Empty>;
  if (!d) {
    return (
      <div className="glass p-4">
        <Skeleton lines={6} />
      </div>
    );
  }
  const hasScenesClimate = d.scenes.length + d.climate.length > 0;
  const hasLightsFans = d.lights.length + d.fans.length > 0;
  const hasDoorsMedia = d.covers.length + d.locks.length + d.media_players.length > 0;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="grid min-h-0 flex-1 grid-cols-3 grid-rows-1 gap-3">
        {hasScenesClimate && (
          <Card title="Scenes & climate" status={c.r.status} updatedAt={c.r.updatedAt}>
            <div className="scroll-y -mr-2 flex flex-1 flex-col gap-3 pr-2">
              <ScenesSection c={c} />
              <ClimateSection c={c} />
            </div>
          </Card>
        )}
        {hasLightsFans && (
          <Card title="Lights & fans">
            <div className="scroll-y -mr-2 flex flex-1 flex-col gap-3 pr-2">
              <LightsSection c={c} />
              <FansSection c={c} />
            </div>
          </Card>
        )}
        {hasDoorsMedia && (
          <Card title="Garage, locks & media">
            <div className="scroll-y -mr-2 flex flex-1 flex-col gap-3 pr-2">
              <GarageLocksSection c={c} locksControls={config.locksControls === true} />
              <MediaSection c={c} />
            </div>
          </Card>
        )}
      </div>
      <ErrorNote error={c.error} />
    </div>
  );
}
