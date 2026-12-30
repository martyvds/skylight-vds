import { Empty } from '../components/Card';
import { CalendarWidget } from '../widgets/calendar';
import { climateCardConfigured, ClimateWidget } from '../widgets/climate';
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
    // Only when climate_card has a thermostat or sensors (no empty box otherwise).
    climate: climateCardConfigured(config),
    // Always shown: with no printers it is a small "No printers configured" card.
    printers: true,
  };
}

/** Right-column card classes (exported for the layout tests). */
export function rightColumnClasses(s: Pick<ReturnType<typeof dashboardSlots>, 'todos' | 'climate'>) {
  return {
    // Header + list buttons only: its content height.
    todos: 'shrink-0',
    // Content height; may shrink (scrolls inside) before Print Farm does.
    climate: 'min-h-0 flex-initial',
    // Fills the rest of the column (the whole column when it is alone).
    printers: s.todos || s.climate ? 'min-h-[120px] flex-auto' : 'min-h-0 flex-1',
  };
}

/**
 * Home view, designed natively for a 1280x720 CSS viewport (632 px of
 * content height under the header):
 *  [ weather   ][ calendar        ][ to-do (list buttons) ]
 *  [ security  ][                 ][ climate control      ]
 *  [           ][                 ][ print farm           ]
 * Weather, To-do and Climate size to their content; Security and Print
 * Farm take the rest of their column. Without a climate_card the Climate
 * card is not rendered at all. Scenes, lights and the `climate` list live
 * on the Controls tab.
 */
export function DashboardView({ config }: ViewProps) {
  const s = dashboardSlots(config);
  const left = s.weather || s.security;
  const right = s.todos || s.climate || s.printers;
  const rc = rightColumnClasses(s);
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
          {s.todos && <TodosWidget config={config} className={rc.todos} />}
          {s.climate && <ClimateWidget config={config} className={rc.climate} />}
          {s.printers && <PrintersWidget config={config} className={rc.printers} />}
        </div>
      )}
    </div>
  );
}
