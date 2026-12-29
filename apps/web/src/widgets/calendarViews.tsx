import { DropIcon, PinIcon, WeatherIcon } from '../components/Icons';
import { useEffect, useRef, useState } from 'react';
import {
  addDays,
  cellOverflow,
  eventsOnDay,
  MONTH_CELL,
  monthCellRows,
  monthGrid,
  rowsForCellHeight,
  sameDay,
  sortDayEvents,
  startOfDay,
} from '../lib/calendarDates';
import { conditionLabel, formatTime, localDayKey, parseEventDate, round } from '../lib/format';
import type { CalendarEvent, DailyWeather } from '../lib/types';

export type WeatherByDate = ReadonlyMap<string, DailyWeather>;

interface BodyProps {
  /** Already filtered by the calendar filter. */
  events: CalendarEvent[];
  weather: WeatherByDate | null;
  now: Date;
  onOpenDay: (day: Date) => void;
}

/* ------------------------------------------------------------------ */
/* Shared bits                                                          */
/* ------------------------------------------------------------------ */

/**
 * Weather line of a week column header. Always the same height so columns
 * with and without a forecast (days beyond the forecast range) line up.
 */
export function DayWeather({ w }: { w: DailyWeather | undefined }) {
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
      {w.high !== null ? <span className="text-[15px] font-semibold tabular-nums text-white">{round(w.high)}°</span> : null}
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

/** "9:00 AM – 10:30 AM", or "Until 10:00 AM" / "From 9:00 PM" for events crossing midnight. */
export function timeRangeLabel(ev: Pick<CalendarEvent, 'start' | 'end' | 'allDay'>, day: Date): string {
  if (ev.allDay) return 'All day';
  const s = parseEventDate(ev.start, false);
  const e = parseEventDate(ev.end, false);
  const d0 = startOfDay(day);
  const d1 = addDays(d0, 1);
  const startsBefore = s < d0;
  const endsAfter = e > d1;
  if (startsBefore && endsAfter) return 'All day';
  if (startsBefore) return `Until ${formatTime(e)}`;
  if (endsAfter) return `From ${formatTime(s)}`;
  if (e.getTime() <= s.getTime()) return formatTime(s);
  return `${formatTime(s)} – ${formatTime(e)}`;
}

function isPast(ev: CalendarEvent, now: Date): boolean {
  return parseEventDate(ev.end, ev.allDay).getTime() <= now.getTime();
}

/* ------------------------------------------------------------------ */
/* Week                                                                 */
/* ------------------------------------------------------------------ */

/** Seven columns (Sun..Sat), all-day events pinned on top, that day's weather in the header. */
export function WeekBody({ days, events, weather, now, onOpenDay }: BodyProps & { days: Date[] }) {
  return (
    <div className="grid min-h-0 flex-1 grid-cols-7 grid-rows-1 gap-2">
      {days.map((day) => {
        const today = sameDay(day, now);
        const evs = sortDayEvents(eventsOnDay(events, day));
        const allDay = evs.filter((e) => e.allDay);
        const timed = evs.filter((e) => !e.allDay);
        return (
          <div
            key={localDayKey(day)}
            className={`flex min-h-0 flex-col rounded-2xl p-2 ${today ? 'bg-accent/10 ring-1 ring-accent/40' : 'bg-white/[0.03]'}`}
          >
            <button
              type="button"
              onClick={() => onOpenDay(day)}
              className="pressable mb-2 min-h-[48px] rounded-xl px-1 text-left"
              aria-label={`Open ${day.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}`}
            >
              <div className="flex items-baseline gap-1.5">
                <span className={`text-sm font-semibold ${today ? 'text-white' : 'text-white/80'}`}>
                  {day.toLocaleDateString(undefined, { weekday: 'short' })}
                </span>
                <span className={`text-xs ${today ? 'font-semibold text-accent' : 'text-white/45'}`}>
                  {today ? 'Today' : day.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                </span>
              </div>
              {weather && <DayWeather w={weather.get(localDayKey(day))} />}
            </button>
            <div className="scroll-y flex min-h-0 flex-1 flex-col gap-1.5">
              {allDay.map((ev) => (
                <div
                  key={ev.id}
                  className="line-clamp-2 shrink-0 break-words rounded-lg px-2 py-1 text-[12px] font-medium leading-snug text-ink-950"
                  style={{ backgroundColor: ev.color }}
                  title={ev.summary}
                >
                  {ev.summary}
                </div>
              ))}
              {timed.map((ev) => (
                <div
                  key={ev.id}
                  className={`glass-chip shrink-0 border-l-4 px-2 py-1.5 ${isPast(ev, now) ? 'opacity-45' : ''}`}
                  style={{ borderLeftColor: ev.color }}
                >
                  <div className="text-[11px] font-medium tabular-nums text-white/60">{timeRangeLabel(ev, day).split(' – ')[0]}</div>
                  <div className="line-clamp-2 break-words text-[13px] font-medium leading-snug text-white">{ev.summary}</div>
                  <div className="truncate text-[11px] text-white/45">{ev.label}</div>
                </div>
              ))}
              {evs.length === 0 && <div className="px-1 text-xs text-white/30">Free</div>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Day                                                                  */
/* ------------------------------------------------------------------ */

/** One day: weather header, all-day events, then a time-ordered detailed list. */
export function DayBody({ day, events, weather, now }: Omit<BodyProps, 'onOpenDay'> & { day: Date }) {
  const evs = sortDayEvents(eventsOnDay(events, day));
  const allDay = evs.filter((e) => e.allDay || timeRangeLabel(e, day) === 'All day');
  const timed = evs.filter((e) => !allDay.includes(e));
  const w = weather?.get(localDayKey(day));
  const today = sameDay(day, now);
  // Divider before the first event that hasn't started yet (today only).
  const nextIdx = today ? timed.findIndex((e) => parseEventDate(e.start, false) > now) : -1;
  return (
    <div className="flex min-h-0 flex-1 gap-4">
      <aside className="flex w-[240px] shrink-0 flex-col gap-3 rounded-2xl bg-white/[0.03] p-4">
        <div>
          <div className="text-[15px] font-semibold text-white/60">{today ? 'Today' : day.toLocaleDateString(undefined, { weekday: 'long' })}</div>
          <div className="text-[40px] font-semibold leading-tight tabular-nums text-white">{day.getDate()}</div>
          <div className="text-sm text-white/50">{day.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</div>
        </div>
        {weather &&
          (w ? (
            <div className="flex flex-col gap-1" title={conditionLabel(w.condition ?? 'unknown')}>
              <div className="flex items-center gap-2">
                <WeatherIcon condition={w.condition ?? 'unknown'} size={52} />
                <div className="leading-tight">
                  {w.high !== null && <div className="text-[26px] font-semibold tabular-nums text-white">{round(w.high)}°</div>}
                  {w.low !== null && <div className="text-[15px] tabular-nums text-white/55">Low {round(w.low)}°</div>}
                </div>
              </div>
              <div className="text-sm text-white/70">{conditionLabel(w.condition ?? 'unknown')}</div>
              {w.precipitation_probability !== null && (
                <div className="flex items-center gap-1 text-sm tabular-nums text-sky-200/85">
                  <DropIcon size={14} />
                  {round(w.precipitation_probability)}% precipitation
                </div>
              )}
            </div>
          ) : (
            <div className="text-sm text-white/30">No forecast for this day</div>
          ))}
        <div className="mt-auto text-sm text-white/45">
          {evs.length === 0 ? 'Nothing scheduled' : `${evs.length} event${evs.length === 1 ? '' : 's'}`}
        </div>
      </aside>
      <div className="scroll-y flex min-h-0 flex-1 flex-col gap-2 pr-1">
        {allDay.length > 0 && (
          <div className="flex shrink-0 flex-wrap gap-2 pb-1">
            {allDay.map((ev) => (
              <div key={ev.id} className="flex min-h-[44px] max-w-full items-center gap-2 rounded-xl px-3 py-1.5 text-ink-950" style={{ backgroundColor: ev.color }}>
                <span className="text-[11px] font-semibold uppercase tracking-wide opacity-70">All day</span>
                <span className="truncate text-[15px] font-semibold">{ev.summary}</span>
                <span className="truncate text-[12px] opacity-70">{ev.label}</span>
              </div>
            ))}
          </div>
        )}
        {timed.map((ev, i) => (
          <div key={ev.id} className="shrink-0">
            {i === nextIdx && <NowLine now={now} />}
            <DayEventRow ev={ev} day={day} past={isPast(ev, now)} />
          </div>
        ))}
        {today && timed.length > 0 && nextIdx === -1 && <NowLine now={now} />}
        {evs.length === 0 && <div className="flex flex-1 items-center justify-center text-white/40">Free all day</div>}
      </div>
    </div>
  );
}

function NowLine({ now }: { now: Date }) {
  return (
    <div className="my-1 flex items-center gap-2" aria-label="Now">
      <span className="text-[11px] font-semibold tabular-nums text-rose-300">{formatTime(now)}</span>
      <span className="h-px flex-1 bg-rose-300/60" />
    </div>
  );
}

function DayEventRow({ ev, day, past }: { ev: CalendarEvent; day: Date; past: boolean }) {
  return (
    <div className={`glass-chip flex gap-3 py-2.5 pl-2 pr-4 ${past ? 'opacity-50' : ''}`}>
      <span className="w-1.5 shrink-0 rounded-full" style={{ backgroundColor: ev.color }} />
      <div className="w-[168px] shrink-0 pt-0.5 text-[14px] font-medium tabular-nums text-white/75">{timeRangeLabel(ev, day)}</div>
      <div className="min-w-0 flex-1">
        <div className="text-[17px] font-semibold leading-snug text-white">{ev.summary}</div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[13px] text-white/55">
          <span className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: ev.color }} />
            {ev.label}
          </span>
          {ev.location && (
            <span className="flex min-w-0 items-center gap-1">
              <PinIcon size={13} />
              <span className="truncate">{ev.location}</span>
            </span>
          )}
        </div>
        {ev.description && <div className="mt-1 line-clamp-3 whitespace-pre-line break-words text-[13px] leading-snug text-white/65">{ev.description}</div>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Month                                                                */
/* ------------------------------------------------------------------ */

const WEEKDAY_SAMPLE = Array.from({ length: 7 }, (_, i) => new Date(2023, 0, 1 + i)); // Jan 1 2023 = Sunday

/** Month grid with compact chips and "+N more"; tap a day to open it. */
export function MonthBody({ anchor, events, weather, now, onOpenDay }: BodyProps & { anchor: Date }) {
  const weeks = monthGrid(anchor);
  const gridRef = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<number | null>(null);
  const n = weeks.length;
  useEffect(() => {
    const el = gridRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const cell = el.firstElementChild as HTMLElement | null;
      if (cell && cell.offsetHeight > 0) setMeasured(rowsForCellHeight(cell.offsetHeight));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [n]);
  const rows = measured ?? monthCellRows(n);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid shrink-0 grid-cols-7 gap-1.5 pb-1">
        {WEEKDAY_SAMPLE.map((d) => (
          <div key={d.getDay()} className="px-2 text-[12px] font-semibold uppercase tracking-wider text-white/45">
            {d.toLocaleDateString(undefined, { weekday: 'short' })}
          </div>
        ))}
      </div>
      <div ref={gridRef} className="grid min-h-0 flex-1 grid-cols-7 gap-1.5" style={{ gridTemplateRows: `repeat(${n}, minmax(0, 1fr))` }}>
        {weeks.map((week) =>
          week.map((day) => (
            <MonthCell
              key={localDayKey(day)}
              day={day}
              inMonth={day.getMonth() === anchor.getMonth()}
              today={sameDay(day, now)}
              events={sortDayEvents(eventsOnDay(events, day))}
              weather={weather?.get(localDayKey(day))}
              rows={rows}
              onOpen={() => onOpenDay(day)}
            />
          )),
        )}
      </div>
    </div>
  );
}

export function MonthCell({
  day,
  inMonth,
  today,
  events,
  weather,
  rows,
  onOpen,
}: {
  day: Date;
  inMonth: boolean;
  today: boolean;
  events: CalendarEvent[];
  weather: DailyWeather | undefined;
  rows: number;
  onOpen: () => void;
}) {
  const { visible, more } = cellOverflow(events, rows);
  const label = day.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`${label}, ${events.length} event${events.length === 1 ? '' : 's'}`}
      className={`pressable flex min-h-[48px] min-w-0 flex-col overflow-hidden rounded-xl p-1.5 text-left ${
        today ? 'bg-accent/15 ring-1 ring-accent/50' : 'bg-white/[0.04]'
      } ${inMonth ? '' : 'opacity-40'}`}
    >
      <div className="flex shrink-0 items-center gap-1" style={{ height: MONTH_CELL.header }}>
        <span
          className={`flex h-5 min-w-[22px] items-center justify-center rounded-full px-1 text-[12px] font-semibold tabular-nums ${
            today ? 'bg-accent text-ink-950' : 'text-white/85'
          }`}
        >
          {day.getDate()}
        </span>
        {weather && (
          <span className="ml-auto flex min-w-0 items-center gap-0.5 overflow-hidden whitespace-nowrap text-[11px] tabular-nums" title={conditionLabel(weather.condition ?? 'unknown')}>
            <WeatherIcon condition={weather.condition ?? 'unknown'} size={15} />
            {weather.high !== null && <span className="font-semibold text-white/90">{round(weather.high)}°</span>}
            {weather.low !== null && <span className="text-white/50">{round(weather.low)}°</span>}
          </span>
        )}
      </div>
      <div className="flex min-h-0 flex-col" style={{ gap: MONTH_CELL.gap }}>
        {visible.map((ev) =>
          ev.allDay ? (
            <div key={ev.id} className="h-4 shrink-0 truncate rounded px-1.5 text-[11px] font-semibold leading-4 text-ink-950" style={{ backgroundColor: ev.color }}>
              {ev.summary}
            </div>
          ) : (
            <div key={ev.id} className="flex h-4 shrink-0 items-center gap-1 overflow-hidden whitespace-nowrap text-[11px] leading-4 text-white/85">
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: ev.color }} />
              <span className="shrink-0 tabular-nums text-white/50">{shortTime(parseEventDate(ev.start, false))}</span>
              <span className="truncate">{ev.summary}</span>
            </div>
          ),
        )}
        {more > 0 && <div className="h-4 shrink-0 px-1 text-[11px] font-semibold leading-4 text-accent">+{more} more</div>}
      </div>
    </button>
  );
}

/** Compact time for month chips: "9a", "3:30p" (en) or the locale's short time. */
function shortTime(d: Date): string {
  const t = formatTime(d);
  const m = /^(\d{1,2})(?::(\d{2}))?\s*([AP])M$/i.exec(t.replace(/\u202f/g, ' '));
  if (!m) return t;
  return `${m[1]}${m[2] && m[2] !== '00' ? `:${m[2]}` : ''}${m[3]!.toLowerCase()}`;
}
