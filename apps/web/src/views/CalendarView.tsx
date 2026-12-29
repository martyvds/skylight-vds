import { useCallback, useEffect, useMemo, useState } from 'react';
import { Empty, Skeleton, StaleBadge } from '../components/Card';
import { CalendarToolbar, type ToolbarPopover } from '../components/CalendarToolbar';
import { useNow } from '../components/Header';
import { isCurrentPeriod, rangeLabel, startOfDay, stepAnchor, viewRange, weekDays, type CalendarMode } from '../lib/calendarDates';
import { useCalendarRange } from '../lib/calendarData';
import { filterEvents, useCalendarFilter } from '../lib/calendarFilter';
import { idleTimeoutMs, loadCalendarMode, saveCalendarMode, startIdleTimer } from '../lib/calendarPrefs';
import { demoWeather } from '../lib/demo';
import type { DailyWeather, WeatherData } from '../lib/types';
import { useResource } from '../lib/useResource';
import { DayBody, MonthBody, WeekBody } from '../widgets/calendarViews';
import type { ViewProps } from './registry';

/**
 * Calendar tab: Skylight-style toolbar ([Week ▾] [Filter] [<] [Today] [>])
 * over a Day, Week (Sunday-first) or Month body. The picked mode is saved on
 * the device; after `calendar_idle_reset_minutes` without input the date
 * returns to today, the picked mode is restored and popovers close.
 */
export function CalendarView({ config }: ViewProps) {
  if (!config.widgets.calendar) return <Empty>No calendars configured.</Empty>;
  return <CalendarScreen config={config} />;
}

function CalendarScreen({ config }: ViewProps) {
  /** Mode picked in the view menu (persisted). */
  const [chosen, setChosen] = useState<CalendarMode>(() => loadCalendarMode());
  /** Mode on screen: `chosen`, or Day after tapping a day in Week/Month. */
  const [mode, setMode] = useState<CalendarMode>(chosen);
  /** Shown date; null follows today (also across midnight). */
  const [anchor, setAnchor] = useState<Date | null>(null);
  const [open, setOpen] = useState<ToolbarPopover>(null);

  const now = useNow(60_000);
  const today = startOfDay(now);
  const shown = anchor ?? today;
  const { start, end } = viewRange(mode, shown);

  const r = useCalendarRange(config, start, end);
  const showWeather = config.widgets.weather;
  const weather = useResource<WeatherData>('api/weather', {
    intervalMs: 10 * 60_000,
    entities: config.weather ? [config.weather.entity_id] : [],
    fallback: demoWeather,
    enabled: showWeather,
  });
  const byDate = useMemo(() => {
    if (!showWeather) return null;
    const m = new Map<string, DailyWeather>();
    for (const w of weather.data?.daily ?? []) m.set(w.date, w);
    return m;
  }, [showWeather, weather.data]);

  const filter = useCalendarFilter();
  const calendars = r.data?.calendars ?? config.calendars;
  const events = r.data ? filterEvents(r.data.events, filter.hidden) : [];

  const pickMode = (m: CalendarMode) => {
    setChosen(m);
    setMode(m);
    saveCalendarMode(m);
  };

  const resetIdle = useCallback(() => {
    setAnchor(null);
    setMode(loadCalendarMode());
    setOpen(null);
  }, []);
  const timeoutMs = idleTimeoutMs(config.calendarIdleResetMinutes);
  useEffect(() => startIdleTimer({ timeoutMs, onIdle: resetIdle }), [timeoutMs, resetIdle]);

  const openDay = (day: Date) => {
    setMode('day');
    setAnchor(startOfDay(day));
  };
  const body = { events, weather: byDate, now, onOpenDay: openDay };

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <CalendarToolbar
        mode={mode}
        onMode={pickMode}
        label={rangeLabel(mode, shown, now)}
        onPrev={() => setAnchor(stepAnchor(mode, shown, -1))}
        onNext={() => setAnchor(stepAnchor(mode, shown, 1))}
        onToday={() => setAnchor(null)}
        atToday={isCurrentPeriod(mode, shown, today)}
        open={open}
        onOpen={setOpen}
        calendars={calendars}
        hidden={filter.hidden}
        onToggle={filter.toggle}
        onShowAll={filter.showAll}
        right={<StaleBadge status={r.status} updatedAt={r.updatedAt} />}
      />
      <section className="glass flex min-h-0 flex-1 flex-col p-3">
        {!r.data ? (
          <Skeleton lines={6} />
        ) : mode === 'day' ? (
          <DayBody day={shown} {...body} />
        ) : mode === 'week' ? (
          <WeekBody days={weekDays(shown)} {...body} />
        ) : (
          <MonthBody anchor={shown} {...body} />
        )}
        {r.data && r.data.errors.length > 0 && (
          <div className="mt-2 shrink-0 text-xs text-amber-200/80">
            {r.data.errors.length} calendar{r.data.errors.length > 1 ? 's' : ''} failed to load
          </div>
        )}
      </section>
    </div>
  );
}
