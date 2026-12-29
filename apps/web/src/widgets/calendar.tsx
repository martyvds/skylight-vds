import { Card, Empty, Skeleton } from '../components/Card';
import { CalendarLegend } from '../components/CalendarLegend';
import { DropIcon, WeatherIcon } from '../components/Icons';
import { activeHidden, filterEvents, useCalendarFilter } from '../lib/calendarFilter';
import { demoCalendar, demoWeather } from '../lib/demo';
import { conditionLabel, dayHeading, formatTime, localDayKey, parseEventDate, round } from '../lib/format';
import type { CalendarData, CalendarEvent, DailyWeather, UiConfig, WeatherData } from '../lib/types';
import { useResource } from '../lib/useResource';

interface DayGroup {
  key: string;
  date: Date;
  events: CalendarEvent[];
}

function groupByDay(events: CalendarEvent[], now: Date): DayGroup[] {
  const groups = new Map<string, DayGroup>();
  const todayKey = localDayKey(now);
  for (const ev of events) {
    const start = parseEventDate(ev.start, ev.allDay);
    const end = parseEventDate(ev.end, ev.allDay);
    if (end.getTime() < now.getTime() && !ev.allDay) continue; // already finished
    // Multi-day events that started earlier show under today.
    const date = localDayKey(start) < todayKey ? now : start;
    const key = localDayKey(date);
    let g = groups.get(key);
    if (!g) {
      g = { key, date: new Date(date.getFullYear(), date.getMonth(), date.getDate()), events: [] };
      groups.set(key, g);
    }
    g.events.push(ev);
  }
  return [...groups.values()].sort((a, b) => a.date.getTime() - b.date.getTime());
}

export function CalendarWidget({ config, className }: { config: UiConfig; className?: string }) {
  const r = useResource<CalendarData>('api/calendar', {
    intervalMs: 5 * 60_000,
    entities: config.calendars.map((c) => c.entity_id),
    fallback: demoCalendar,
  });
  const filter = useCalendarFilter();
  const calendars = r.data?.calendars ?? config.calendars;
  const someHidden = activeHidden(filter.hidden, calendars).length > 0;
  const now = new Date();
  // Filter first, so any later limit only ever counts visible events.
  const groups = r.data ? groupByDay(filterEvents(r.data.events, filter.hidden), now) : [];

  return (
    <Card
      title={`Next ${config.calendarDays} days`}
      className={className}
      status={r.status}
      updatedAt={r.updatedAt}
    >
      {calendars.length > 0 && (
        <CalendarLegend
          calendars={calendars}
          hidden={filter.hidden}
          onToggle={filter.toggle}
          onShowAll={filter.showAll}
          align="start"
          className="-mx-0.5 -mt-2 mb-1 shrink-0"
        />
      )}
      {!r.data ? (
        <Skeleton lines={5} />
      ) : groups.length === 0 ? (
        <Empty>{someHidden ? 'Nothing scheduled in the shown calendars' : 'Nothing scheduled'}</Empty>
      ) : (
        <div className="scroll-y -mr-2 flex-1 pr-2">
          {groups.map((g) => (
            <div key={g.key} className="mb-3">
              <div className="mb-1.5 text-sm font-semibold text-white/85">
                {dayHeading(g.date, now)}
              </div>
              <ul className="flex flex-col gap-1.5">
                {g.events.map((ev) => (
                  <EventRow key={ev.id} ev={ev} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      {r.data && r.data.errors.length > 0 && (
        <div className="mt-2 text-xs text-amber-200/80">
          {r.data.errors.length} calendar{r.data.errors.length > 1 ? 's' : ''} failed to load
        </div>
      )}
    </Card>
  );
}

function EventRow({ ev }: { ev: CalendarEvent }) {
  const start = parseEventDate(ev.start, ev.allDay);
  return (
    <li className="glass-chip flex min-h-[52px] items-center gap-3 py-2 pl-2 pr-3">
      <span className="h-9 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: ev.color }} />
      <div className="w-[68px] shrink-0 text-xs font-medium tabular-nums text-white/70">
        {ev.allDay ? 'All day' : formatTime(start)}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[15px] font-medium text-white">{ev.summary}</div>
        <div className="truncate text-xs text-white/50">
          {ev.label}
          {ev.location ? ` · ${ev.location}` : ''}
        </div>
      </div>
    </li>
  );
}

/* ------------------------------------------------------------------ */
/* Week grid (Calendar view)                                           */
/* ------------------------------------------------------------------ */

function eventsOnDay(events: CalendarEvent[], dayStart: Date): CalendarEvent[] {
  const dayEnd = new Date(dayStart);
  dayEnd.setDate(dayEnd.getDate() + 1);
  return events.filter((ev) => {
    const s = parseEventDate(ev.start, ev.allDay);
    const e = parseEventDate(ev.end, ev.allDay);
    const end = e.getTime() > s.getTime() ? e : new Date(s.getTime() + 1);
    return s < dayEnd && end > dayStart;
  });
}

/**
 * Weather line of a day column header. Always the same height so columns
 * with and without a forecast (days beyond the forecast range) line up.
 */
function DayWeather({ w }: { w: DailyWeather | undefined }) {
  if (!w) {
    return (
      <div className="mt-1 flex h-7 items-center text-xs text-white/20" aria-hidden="true">
        —
      </div>
    );
  }
  const label = conditionLabel(w.condition ?? 'unknown');
  const pop = w.precipitation_probability;
  return (
    <div className="mt-1 flex h-7 items-center gap-1 overflow-hidden whitespace-nowrap" title={label}>
      <span className="shrink-0">
        <WeatherIcon condition={w.condition ?? 'unknown'} size={24} />
      </span>
      {w.high !== null ? (
        <span className="text-[15px] font-semibold tabular-nums text-white">{round(w.high)}°</span>
      ) : null}
      {w.low !== null ? (
        <span className="text-[13px] tabular-nums text-white/55">
          {w.high === null ? 'Lo ' : ''}
          {round(w.low)}°
        </span>
      ) : null}
      {pop !== null ? (
        <span className="ml-auto flex min-w-0 shrink items-center gap-0.5 text-[12px] tabular-nums text-sky-200/80">
          <DropIcon size={12} />
          {round(pop)}%
        </span>
      ) : null}
    </div>
  );
}

/** One column per day (up to 7), all-day events pinned on top, that day's weather in the header. */
export function CalendarWeekWidget({ config, className }: { config: UiConfig; className?: string }) {
  const r = useResource<CalendarData>('api/calendar', {
    intervalMs: 5 * 60_000,
    entities: config.calendars.map((c) => c.entity_id),
    fallback: demoCalendar,
  });
  const showWeather = config.widgets.weather;
  const weather = useResource<WeatherData>('api/weather', {
    intervalMs: 10 * 60_000,
    entities: config.weather ? [config.weather.entity_id] : [],
    fallback: demoWeather,
    enabled: showWeather,
  });
  const filter = useCalendarFilter();
  const calendars = r.data?.calendars ?? config.calendars;
  const events = r.data ? filterEvents(r.data.events, filter.hidden) : [];
  const byDate = new Map<string, DailyWeather>();
  for (const w of weather.data?.daily ?? []) byDate.set(w.date, w);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Array.from({ length: Math.min(7, Math.max(1, config.calendarDays)) }, (_, i) => {
    const d = new Date(today);
    d.setDate(d.getDate() + i);
    return d;
  });

  return (
    <Card
      title="This week"
      className={className}
      status={r.status}
      updatedAt={r.updatedAt}
      action={
        calendars.length > 0 ? (
          <CalendarLegend calendars={calendars} hidden={filter.hidden} onToggle={filter.toggle} onShowAll={filter.showAll} className="-my-2" />
        ) : undefined
      }
    >
      {!r.data ? (
        <Skeleton lines={5} />
      ) : (
        <div className="grid min-h-0 flex-1 grid-rows-1 gap-2" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}>
          {days.map((day, i) => {
            const evs = eventsOnDay(events, day);
            const allDay = evs.filter((e) => e.allDay);
            const timed = evs.filter((e) => !e.allDay);
            return (
              <div key={localDayKey(day)} className={`flex min-h-0 flex-col rounded-2xl p-2 ${i === 0 ? 'bg-accent/10' : 'bg-white/[0.03]'}`}>
                <div className="mb-2 px-1">
                  <div className={`text-sm font-semibold ${i === 0 ? 'text-white' : 'text-white/80'}`}>
                    {i === 0 ? 'Today' : day.toLocaleDateString(undefined, { weekday: 'short' })}
                  </div>
                  <div className="text-xs text-white/45">{day.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</div>
                  {showWeather && <DayWeather w={byDate.get(localDayKey(day))} />}
                </div>
                <div className="scroll-y flex min-h-0 flex-1 flex-col gap-1.5">
                  {allDay.map((ev) => (
                    <div
                      key={ev.id}
                      className="line-clamp-2 break-words rounded-lg px-2 py-1 text-[12px] font-medium leading-snug text-ink-950"
                      style={{ backgroundColor: ev.color }}
                      title={ev.summary}
                    >
                      {ev.summary}
                    </div>
                  ))}
                  {timed.map((ev) => {
                    const past = parseEventDate(ev.end, false).getTime() < now.getTime();
                    return (
                      <div
                        key={ev.id}
                        className={`glass-chip border-l-4 px-2 py-1.5 ${past ? 'opacity-45' : ''}`}
                        style={{ borderLeftColor: ev.color }}
                      >
                        <div className="text-[11px] font-medium tabular-nums text-white/60">
                          {formatTime(parseEventDate(ev.start, false))}
                        </div>
                        <div className="line-clamp-2 break-words text-[13px] font-medium leading-snug text-white">{ev.summary}</div>
                        <div className="truncate text-[11px] text-white/45">{ev.label}</div>
                      </div>
                    );
                  })}
                  {evs.length === 0 && <div className="px-1 text-xs text-white/30">Free</div>}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {r.data && r.data.errors.length > 0 && (
        <div className="mt-2 text-xs text-amber-200/80">
          {r.data.errors.length} calendar{r.data.errors.length > 1 ? 's' : ''} failed to load
        </div>
      )}
    </Card>
  );
}
