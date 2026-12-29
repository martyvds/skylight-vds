import { Empty } from '../components/Card';
import { CalendarWidget } from '../widgets/calendar';
import { HomeInfoWidget } from '../widgets/home-info';
import { PrintersWidget } from '../widgets/printers';
import { TodosWidget } from '../widgets/todos';
import { WeatherWidget } from '../widgets/weather';
import type { ViewProps } from './registry';

/** Which cards the Home view shows, per column (pure; exported for tests). */
export function dashboardSlots(config: ViewProps['config']) {
  const w = config.widgets;
  return {
    weather: w.weather,
    security: w.homeInfo,
    calendar: w.calendar,
    todos: w.todos,
    // Always shown: with no printers it is a small "No printers configured" card.
    printers: true,
  };
}

/**
 * Home view, designed natively for a 1280x720 CSS viewport (632 px of
 * content height under the header):
 *  [ weather   ][ calendar        ][ todos      ]
 *  [ security  ][                 ][ print farm ]
 * Weather and Print Farm size to their content; Security and To-dos take
 * the rest of their column. Scenes, lights and climate live on the
 * Controls tab.
 */
export function DashboardView({ config }: ViewProps) {
  const s = dashboardSlots(config);
  const left = s.weather || s.security;
  const right = s.todos || s.printers;
  if (!left && !s.calendar && !s.todos && (config.printers ?? []).length === 0) {
    return <Empty>No widgets configured. Edit your config to add entities.</Empty>;
  }
  return (
    <div className="grid h-full min-h-0 grid-cols-12 gap-3">
      {left && (
        <div className="col-span-3 flex min-h-0 flex-col gap-3">
          {s.weather && <WeatherWidget config={config} className="shrink-0" />}
          {s.security && <HomeInfoWidget config={config} className="min-h-0 flex-1" />}
        </div>
      )}
      {s.calendar && (
        <CalendarWidget config={config} className={left && right ? 'col-span-5' : left || right ? 'col-span-8' : 'col-span-12'} />
      )}
      {right && (
        <div className={`${s.calendar ? 'col-span-4' : 'col-span-9'} flex min-h-0 flex-col gap-3`}>
          {s.todos && <TodosWidget config={config} className="min-h-[220px] flex-1" />}
          {s.printers && (
            <PrintersWidget config={config} className={s.todos ? 'max-h-[50%] shrink-0' : 'min-h-0 flex-1'} />
          )}
        </div>
      )}
    </div>
  );
}
