import { Card, Empty, Skeleton } from '../components/Card';
import { CalendarLegend } from '../components/CalendarLegend';
import { activeHidden, filterEvents, useCalendarFilter } from '../lib/calendarFilter';
import { demoCalendar } from '../lib/demo';
import { dayHeading, formatTime, localDayKey, parseEventDate } from '../lib/format';
import type { CalendarData, CalendarEvent, UiConfig } from '../lib/types';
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
