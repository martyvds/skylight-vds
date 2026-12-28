import { Card, Empty, Skeleton } from '../components/Card';
import type { UiConfig } from '../lib/types';
import { ClimateSection, ErrorNote, LightsSection, ScenesSection, useControls } from './controls';

/** Compact controls card for the Home view: scenes, lights, climate summary. */
export function HaControlsWidget({ config, className }: { config: UiConfig; className?: string }) {
  const c = useControls(config);
  const d = c.r.data;
  return (
    <Card title="Home controls" className={className} status={c.r.status} updatedAt={c.r.updatedAt}>
      {!d ? (
        <Skeleton lines={3} />
      ) : d.scenes.length + d.lights.length + d.climate.length === 0 ? (
        <Empty>No controls configured</Empty>
      ) : (
        <div className="scroll-y -mr-2 flex flex-1 flex-col gap-3 pr-2">
          <ScenesSection c={c} />
          <LightsSection c={c} />
          <ClimateSection c={c} compact />
        </div>
      )}
      <ErrorNote error={c.error} />
    </Card>
  );
}
