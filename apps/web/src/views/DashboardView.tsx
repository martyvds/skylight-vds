import { Empty } from '../components/Card';
import { CalendarWidget } from '../widgets/calendar';
import { HaControlsWidget } from '../widgets/ha-controls';
import { HomeInfoWidget } from '../widgets/home-info';
import { TodosWidget } from '../widgets/todos';
import { WeatherWidget } from '../widgets/weather';
import type { ViewProps } from './registry';

/**
 * v1 card layout, designed natively for a 1280x720 CSS viewport:
 *  [ weather   ][ calendar        ][ todos      ]
 *  [ controls  ][                 ][ home info  ]
 */
export function DashboardView({ config }: ViewProps) {
  const w = config.widgets;
  const left = w.weather || w.controls;
  const right = w.todos || w.homeInfo;
  if (!left && !right && !w.calendar) {
    return <Empty>No widgets configured. Edit your config to add entities.</Empty>;
  }
  return (
    <div className="grid h-full min-h-0 grid-cols-12 gap-3">
      {left && (
        <div className="col-span-3 flex min-h-0 flex-col gap-3">
          {w.weather && <WeatherWidget config={config} className="shrink-0" />}
          {w.controls && <HaControlsWidget config={config} className="flex-1" />}
        </div>
      )}
      {w.calendar && <CalendarWidget config={config} className={left && right ? 'col-span-5' : left || right ? 'col-span-8' : 'col-span-12'} />}
      {right && (
        <div className={`${w.calendar ? 'col-span-4' : 'col-span-9'} flex min-h-0 flex-col gap-3`}>
          {w.todos && <TodosWidget config={config} className="min-h-[220px] flex-1" />}
          {w.homeInfo && <HomeInfoWidget config={config} className={w.todos ? 'max-h-[58%] shrink-0' : 'min-h-0 flex-1'} />}
        </div>
      )}
    </div>
  );
}
