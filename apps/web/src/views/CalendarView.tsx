import { Empty } from '../components/Card';
import { CalendarWeekWidget } from '../widgets/calendar';
import type { ViewProps } from './registry';

/** Calendar-focused view: the full-width week grid, with each day's weather in its column header. */
export function CalendarView({ config }: ViewProps) {
  if (!config.widgets.calendar) return <Empty>No calendars configured.</Empty>;
  return (
    <div className="flex h-full min-h-0">
      <CalendarWeekWidget config={config} className="min-w-0 flex-1" />
    </div>
  );
}
