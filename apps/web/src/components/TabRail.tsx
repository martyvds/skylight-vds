import type { ViewId } from '../lib/types';
import { VIEWS } from '../views/registry';
import { MoonIcon } from './Icons';

interface TabRailProps {
  value: ViewId;
  onChange: (v: ViewId) => void;
  /** null = night_dim helper not configured (button hidden). */
  nightDim: boolean | null | undefined;
  nightDimConfigured: boolean;
  onToggleNightDim: () => void;
}

/**
 * Compact vertical tab bar. Six labeled tabs don't fit next to the clock in a
 * 1280px header, so they live in a 84px rail on the left, each >= 48px tall.
 */
export function TabRail({ value, onChange, nightDim, nightDimConfigured, onToggleNightDim }: TabRailProps) {
  return (
    <nav className="flex w-[84px] shrink-0 flex-col items-center gap-1.5 py-3 pl-3" aria-label="Views">
      <div className="glass-chip flex w-full flex-col gap-1 p-1" role="tablist" aria-orientation="vertical">
        {VIEWS.map((v) => {
          const active = v.id === value;
          return (
            <button
              key={v.id}
              type="button"
              role="tab"
              aria-selected={active}
              aria-label={v.label}
              onClick={() => onChange(v.id)}
              className={`pressable flex min-h-[64px] w-full flex-col items-center justify-center gap-1 rounded-[10px] text-[11px] font-medium ${
                active ? 'bg-white/15 text-white' : 'text-white/55'
              }`}
            >
              {v.icon(22)}
              <span>{v.label}</span>
            </button>
          );
        })}
      </div>
      <div className="flex-1" />
      {nightDimConfigured && (
        <button
          type="button"
          role="switch"
          aria-checked={nightDim === true}
          aria-label="Night dim"
          onClick={onToggleNightDim}
          className={`pressable flex min-h-[64px] w-full flex-col items-center justify-center gap-1 rounded-[14px] text-[11px] font-medium ${
            nightDim ? 'bg-indigo-400/25 text-indigo-100' : 'glass-chip text-white/55'
          }`}
        >
          <MoonIcon size={22} />
          <span>{nightDim ? 'Dim on' : 'Dim'}</span>
        </button>
      )}
    </nav>
  );
}
