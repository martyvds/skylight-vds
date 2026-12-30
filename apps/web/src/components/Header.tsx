import { useEffect, useState, type ReactNode } from 'react';
import { useBffReachable } from '../lib/connectivity';
import { formatLongDate, formatTime } from '../lib/format';
import { useHelpers } from '../lib/helpers';
import { useLive } from '../lib/LiveContext';
import { usePackage } from '../lib/package';
import type { UiConfig } from '../lib/types';
import { NoteIcon, PackageIcon, UtensilsIcon } from './Icons';
import { Presence } from './Presence';

interface HeaderProps {
  title: string;
  demo: boolean;
  perfMode: boolean;
  /** For the presence avatars (config.persons). */
  config?: UiConfig;
}

export function useNow(stepMs = 10_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), stepMs);
    return () => window.clearInterval(t);
  }, [stepMs]);
  return now;
}

export function Header({ title, demo, perfMode, config }: HeaderProps) {
  const now = useNow();
  const { values } = useHelpers();
  // 76px: room for the stacked presence (avatar + name + place, 62px) with a
  // vertical margin, and for the chips' small label over the value.
  return (
    <header className="flex h-[76px] shrink-0 items-center gap-3 pl-2 pr-5">
      {/* Badges sit under the title so demo mode leaves the same room for presence and chips as production. */}
      <div className="flex min-w-0 shrink flex-col justify-center">
        <h1 className="min-w-[96px] max-w-[260px] truncate text-[22px] font-semibold leading-[28px] tracking-tight text-white">{title}</h1>
        {(demo || perfMode) && (
          <div className="mt-0.5 flex items-center gap-2 text-[12px] leading-[16px]">
            {demo && <span className="whitespace-nowrap rounded-full bg-accent/20 px-2 font-medium text-indigo-100">Demo data</span>}
            {perfMode && <span className="text-white/45">perf</span>}
          </div>
        )}
      </div>
      {config && <Presence config={config} />}
      <div className="flex min-w-0 flex-1 items-center justify-center gap-2">
        <PackagePill />
        {values.dinner_tonight && (
          <HeaderChip icon={<UtensilsIcon size={16} />} label="Dinner tonight" text={values.dinner_tonight} tone="amber" />
        )}
        {values.family_note && (
          <HeaderChip icon={<NoteIcon size={16} />} label="Note" text={values.family_note} tone="indigo" className="shrink-[3]" />
        )}
      </div>
      <div className="flex shrink-0 items-center gap-4">
        <ConnectionStatus />
        <div className="text-right leading-tight">
          <div className="text-[26px] font-semibold tabular-nums text-white">{formatTime(now)}</div>
          <div className="text-xs text-white/55">{formatLongDate(now)}</div>
        </div>
      </div>
    </header>
  );
}

/** Not interactive: small uppercase label ("Dinner tonight") over the value. */
export function HeaderChip({
  icon,
  label,
  text,
  tone,
  className = '',
}: {
  icon: ReactNode;
  label: string;
  text: string;
  tone: 'amber' | 'indigo';
  /** e.g. a flex-shrink weight; the note gives up space before dinner does. */
  className?: string;
}) {
  const iconCls = tone === 'amber' ? 'text-amber-200' : 'text-indigo-200';
  const labelCls = tone === 'amber' ? 'text-amber-100/75' : 'text-indigo-100/75';
  return (
    <div
      className={`glass-chip flex h-[52px] min-w-0 max-w-[65%] items-center gap-2 pl-2.5 pr-3 ${className}`}
      title={`${label}: ${text}`}
      aria-label={`${label}: ${text}`}
      data-chip={tone}
    >
      <span className={`shrink-0 ${iconCls}`}>{icon}</span>
      <span className="flex min-w-0 flex-col">
        <span className={`truncate text-[11px] font-semibold uppercase leading-[14px] tracking-wide ${labelCls}`}>{label}</span>
        <span className="truncate text-[15px] font-medium leading-[20px] text-white">{text}</span>
      </span>
    </div>
  );
}

/** Flashing red pill while a package detection is active; a tap dismisses it on every screen. */
export function PackagePill() {
  const { active, dismiss } = usePackage();
  if (!active) return null;
  return (
    <button
      type="button"
      onClick={dismiss}
      className="pkg-pill pressable flex h-[52px] min-w-[48px] shrink-0 items-center gap-2 rounded-[14px] pl-3 pr-4 text-[15px] font-semibold text-white"
      aria-label="Package detected. Tap to dismiss."
      title="Package detected (tap to dismiss)"
      data-chip="package"
    >
      <PackageIcon size={20} />
      <span className="whitespace-nowrap">Package detected</span>
    </button>
  );
}

function ConnectionStatus() {
  const { status } = useLive();
  const reachable = useBffReachable();
  let label: string;
  let dot: string;
  if (!reachable) {
    label = 'Offline · cached';
    dot = 'bg-amber-400';
  } else if (status === 'open') {
    label = 'Live';
    dot = 'bg-emerald-400';
  } else if (status === 'connecting') {
    label = 'Connecting…';
    dot = 'bg-sky-400';
  } else {
    label = 'Reconnecting…';
    dot = 'bg-amber-400';
  }
  return (
    <div className="glass-chip flex h-9 items-center gap-2 px-3 text-xs text-white/75" role="status" aria-live="polite">
      <span className={`h-2 w-2 rounded-full ${dot}`} />
      {label}
    </div>
  );
}
