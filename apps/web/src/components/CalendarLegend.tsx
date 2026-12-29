import type { CalendarInfo } from '../lib/types';

interface CalendarLegendProps {
  calendars: CalendarInfo[];
  /** Hidden entity ids. Ids not in `calendars` are ignored. */
  hidden: readonly string[];
  onToggle: (entityId: string) => void;
  onShowAll: () => void;
  /**
   * `end`: right-aligned in a card header (Calendar view); "Show all" goes on
   * the left so the chips don't move when it appears.
   * `start`: left-aligned wrapping row (Home card); "Show all" goes last.
   */
  align?: 'start' | 'end';
  /** Render the "Show all" chip while anything is hidden (default true). */
  showAllChip?: boolean;
  className?: string;
}

/**
 * Calendar legend whose chips toggle each calendar's visibility.
 * Each button is a >= 48x48px touch target around a smaller visual pill, so
 * six calendars plus "Show all" still fit one header row at 1280px.
 */
export function CalendarLegend({
  calendars,
  hidden,
  onToggle,
  onShowAll,
  align = 'end',
  showAllChip = true,
  className = '',
}: CalendarLegendProps) {
  const anyHidden = calendars.some((c) => hidden.includes(c.entity_id));
  const showAll = anyHidden && showAllChip ? (
    <button
      key="__show_all"
      type="button"
      onClick={onShowAll}
      className="pressable flex min-h-[48px] min-w-[48px] shrink-0 items-center justify-center px-0.5"
    >
      <span className="flex h-8 items-center whitespace-nowrap rounded-full bg-accent/25 px-3 text-[12px] font-semibold text-white">
        Show all
      </span>
    </button>
  ) : null;

  return (
    <div
      className={`flex min-w-0 flex-wrap items-center ${align === 'end' ? 'justify-end' : 'justify-start'} ${className}`}
      role="group"
      aria-label="Calendars"
    >
      {align === 'end' && showAll}
      {calendars.map((c) => {
        const off = hidden.includes(c.entity_id);
        return (
          <button
            key={c.entity_id}
            type="button"
            aria-pressed={!off}
            title={`${off ? 'Show' : 'Hide'} ${c.label}`}
            onClick={() => onToggle(c.entity_id)}
            className="pressable flex min-h-[48px] min-w-[48px] max-w-[168px] items-center justify-center px-0.5"
          >
            <span
              className={`flex h-8 min-w-0 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium ${
                off ? 'border-dashed border-white/30 bg-transparent text-white/40' : 'border-transparent bg-white/10 text-white/85'
              }`}
            >
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full border-2"
                style={{ borderColor: c.color, backgroundColor: off ? 'transparent' : c.color }}
              />
              <span className={`truncate ${off ? 'line-through' : ''}`}>{c.label}</span>
            </span>
          </button>
        );
      })}
      {align === 'start' && showAll}
    </div>
  );
}
