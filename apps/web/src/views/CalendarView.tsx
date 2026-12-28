import { Empty } from '../components/Card';
import { CalendarWeekWidget } from '../widgets/calendar';
import { WeatherWidget } from '../widgets/weather';
import type { ViewProps } from './registry';

/** Calendar-focused view: the week grid, with weather alongside. */
export function CalendarView({ config }: ViewProps) {
  if (!config.widgets.calendar) return <Empty>No calendars configured.</Empty>;
  return (
    <div className="flex h-full min-h-0 gap-3">
      <CalendarWeekWidget config={config} className="min-w-0 flex-1" />
      {config.widgets.weather && (
        <div className="flex w-[300px] shrink-0 flex-col">
          <WeatherWidget config={config} className="shrink-0" />
        </div>
      )}
    </div>
  );
}
