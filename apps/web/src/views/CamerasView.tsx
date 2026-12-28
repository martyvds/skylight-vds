import { useState } from 'react';
import { CameraTile } from '../components/CameraTile';
import { Empty } from '../components/Card';
import type { ViewProps } from './registry';

/** Camera grid; tap a tile to enlarge it, tap again to go back. */
export function CamerasView({ config }: ViewProps) {
  const cams = config.cameras;
  const [focused, setFocused] = useState<string | null>(null);
  if (cams.length === 0) return <Empty>No cameras configured.</Empty>;
  const shown = focused ? cams.filter((c) => c.id === focused) : cams;
  const cols = shown.length === 1 ? 1 : shown.length <= 4 ? 2 : 3;
  const rows = Math.ceil(shown.length / cols);
  return (
    <div
      className="glass grid h-full min-h-0 gap-2 p-2"
      style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}
    >
      {shown.map((c) => (
        <button
          key={c.id}
          type="button"
          className="pressable min-h-0 text-left"
          onClick={() => setFocused((f) => (f === c.id ? null : c.id))}
          aria-label={focused ? `Back to all cameras` : `Enlarge ${c.label}`}
        >
          <CameraTile id={c.id} label={c.label} refreshSeconds={c.refreshSeconds} paused={false} className="h-full w-full" />
        </button>
      ))}
    </div>
  );
}
