import { useRef, type ReactNode } from 'react';
import { CALENDAR_MODES, MODE_LABELS, type CalendarMode } from '../lib/calendarDates';
import { useDismiss } from '../lib/dismiss';
import type { CalendarInfo } from '../lib/types';
import { CalendarLegend } from './CalendarLegend';
import { CheckIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, EyeSlashIcon } from './Icons';

export type ToolbarPopover = 'view' | 'filter' | null;

interface ToolbarProps {
  mode: CalendarMode;
  onMode: (m: CalendarMode) => void;
  label: string;
  onPrev: () => void;
  onToday: () => void;
  onNext: () => void;
  /** Today is already in the shown period. */
  atToday: boolean;
  open: ToolbarPopover;
  onOpen: (p: ToolbarPopover) => void;
  calendars: CalendarInfo[];
  hidden: readonly string[];
  onToggle: (id: string) => void;
  onShowAll: () => void;
  /** Right-aligned extras (status badge). */
  right?: ReactNode;
}

const UNIT: Record<CalendarMode, string> = { day: 'day', week: 'week', month: 'month' };

/** Hidden calendars that still exist (unknown ids don't count). */
export function hiddenCount(calendars: readonly CalendarInfo[], hidden: readonly string[]): number {
  return calendars.filter((c) => hidden.includes(c.entity_id)).length;
}

/**
 * One row across the top of the Calendar view, like the Skylight app:
 * [Week ▾] [Filter] [<] [Today] [>]  range label  ·  legend.
 */
export function CalendarToolbar(p: ToolbarProps) {
  const toggle = (which: Exclude<ToolbarPopover, null>) => p.onOpen(p.open === which ? null : which);
  return (
    <div className="relative z-20 flex h-14 shrink-0 items-center gap-2 px-1">
      <ViewPicker mode={p.mode} open={p.open === 'view'} onToggle={() => toggle('view')} onClose={() => p.onOpen(null)} onMode={p.onMode} />
      <FilterMenu
        open={p.open === 'filter'}
        onToggle={() => toggle('filter')}
        onClose={() => p.onOpen(null)}
        calendars={p.calendars}
        hidden={p.hidden}
        onToggleCalendar={p.onToggle}
        onShowAll={p.onShowAll}
      />
      <div className="ml-1 flex items-center gap-1.5">
        <button type="button" className="pill pressable px-0" onClick={p.onPrev} aria-label={`Previous ${UNIT[p.mode]}`}>
          <ChevronLeftIcon size={22} />
        </button>
        <button type="button" className={`pill pressable ${p.atToday ? '' : 'pill-active'}`} onClick={p.onToday}>
          Today
        </button>
        <button type="button" className="pill pressable px-0" onClick={p.onNext} aria-label={`Next ${UNIT[p.mode]}`}>
          <ChevronRightIcon size={22} />
        </button>
      </div>
      <h2 className="ml-3 min-w-0 truncate text-[22px] font-semibold tracking-tight text-white" aria-live="polite">
        {p.label}
      </h2>
      <div className="ml-auto flex min-w-0 shrink items-center gap-3">
        <CompactLegend calendars={p.calendars} hidden={p.hidden} />
        {p.right}
      </div>
    </div>
  );
}

function ViewPicker({
  mode,
  open,
  onToggle,
  onClose,
  onMode,
}: {
  mode: CalendarMode;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onMode: (m: CalendarMode) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, ref, onClose);
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        className={`pill pressable min-w-[112px] ${open ? 'pill-active' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={onToggle}
      >
        {MODE_LABELS[mode]}
        <ChevronDownIcon size={18} />
      </button>
      {open && (
        <div role="menu" aria-label="Calendar view" className="popover absolute left-0 top-full mt-2 flex w-48 flex-col p-1.5">
          {CALENDAR_MODES.map((m) => (
            <button
              key={m}
              type="button"
              role="menuitemradio"
              aria-checked={m === mode}
              onClick={() => {
                onMode(m);
                onClose();
              }}
              className={`pressable flex min-h-[52px] items-center justify-between rounded-xl px-4 text-[16px] font-medium ${
                m === mode ? 'bg-accent/20 text-white' : 'text-white/80'
              }`}
            >
              {MODE_LABELS[m]}
              {m === mode && <CheckIcon size={18} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

interface FilterProps {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  calendars: CalendarInfo[];
  hidden: readonly string[];
  onToggleCalendar: (id: string) => void;
  onShowAll: () => void;
}

/** "Filter" pill (eye-slash, with a hidden-count badge) plus its popover. */
export function FilterMenu(p: FilterProps) {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(p.open, ref, p.onClose);
  const count = hiddenCount(p.calendars, p.hidden);
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        className={`pill pressable ${p.open || count > 0 ? 'pill-active' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={p.open}
        aria-label={count > 0 ? `Filter, ${count} hidden` : 'Filter'}
        onClick={p.onToggle}
      >
        <EyeSlashIcon size={20} />
        Filter
        {count > 0 && (
          <span className="flex h-6 min-w-[24px] items-center justify-center rounded-full bg-accent px-1.5 text-[13px] font-bold tabular-nums text-ink-950">
            {count}
          </span>
        )}
      </button>
      {p.open && <FilterPanel {...p} />}
    </div>
  );
}

/** Popover body: toggle chips per calendar and "Show all". */
export function FilterPanel({ calendars, hidden, onToggleCalendar, onShowAll }: Pick<FilterProps, 'calendars' | 'hidden' | 'onToggleCalendar' | 'onShowAll'>) {
  const count = hiddenCount(calendars, hidden);
  return (
    <div role="dialog" aria-label="Filter calendars" className="popover absolute left-0 top-full mt-2 w-[440px] p-3">
      <div className="mb-1 flex items-center justify-between gap-2 pl-1">
        <div className="text-[13px] font-semibold uppercase tracking-wider text-white/55">
          {count > 0 ? `${count} of ${calendars.length} hidden` : 'Calendars'}
        </div>
        <button
          type="button"
          onClick={onShowAll}
          disabled={count === 0}
          className="pill pressable h-12 px-4 text-[14px] disabled:opacity-40"
        >
          Show all
        </button>
      </div>
      {calendars.length === 0 ? (
        <div className="px-1 py-3 text-sm text-white/45">No calendars</div>
      ) : (
        <CalendarLegend
          calendars={calendars}
          hidden={hidden}
          onToggle={onToggleCalendar}
          onShowAll={onShowAll}
          align="start"
          showAllChip={false}
          className="-mx-0.5"
        />
      )}
      <div className="mt-1 px-1 text-[12px] text-white/40">Tap a calendar to hide or show it. Saved on this screen.</div>
    </div>
  );
}

/** Read-only color key of the visible calendars. */
function CompactLegend({ calendars, hidden }: { calendars: CalendarInfo[]; hidden: readonly string[] }) {
  const shown = calendars.filter((c) => !hidden.includes(c.entity_id));
  if (shown.length === 0) return null;
  return (
    <div className="flex min-w-0 items-center gap-3 overflow-hidden text-[12px] text-white/60" aria-label="Shown calendars">
      {shown.map((c) => (
        <span key={c.entity_id} className="flex min-w-0 shrink-0 items-center gap-1.5 whitespace-nowrap">
          <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: c.color }} />
          {c.label}
        </span>
      ))}
    </div>
  );
}
