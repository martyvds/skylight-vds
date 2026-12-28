import { useEffect, useState, type ReactNode } from 'react';
import { useBffReachable } from '../lib/connectivity';
import { formatLongDate, formatTime } from '../lib/format';
import { useHelpers } from '../lib/helpers';
import { useLive } from '../lib/LiveContext';
import { NoteIcon, UtensilsIcon } from './Icons';

interface HeaderProps {
  title: string;
  demo: boolean;
  perfMode: boolean;
}

export function useNow(stepMs = 10_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), stepMs);
    return () => window.clearInterval(t);
  }, [stepMs]);
  return now;
}

export function Header({ title, demo, perfMode }: HeaderProps) {
  const now = useNow();
  const { values } = useHelpers();
  return (
    <header className="flex h-[64px] shrink-0 items-center gap-4 pl-2 pr-5">
      <div className="flex shrink-0 items-baseline gap-3">
        <h1 className="max-w-[260px] truncate text-[22px] font-semibold tracking-tight text-white">{title}</h1>
        {demo && (
          <span className="rounded-full bg-accent/20 px-2.5 py-0.5 text-xs font-medium text-indigo-100">Demo data</span>
        )}
        {perfMode && <span className="text-xs text-white/35">perf</span>}
      </div>
      <div className="flex min-w-0 flex-1 items-center justify-center gap-2">
        {values.dinner_tonight && (
          <HeaderChip icon={<UtensilsIcon size={16} />} label="Dinner tonight" text={values.dinner_tonight} tone="amber" />
        )}
        {values.family_note && (
          <HeaderChip icon={<NoteIcon size={16} />} label="Note" text={values.family_note} tone="indigo" />
        )}
      </div>
      <div className="flex shrink-0 items-center gap-5">
        <ConnectionStatus />
        <div className="text-right leading-tight">
          <div className="text-[26px] font-semibold tabular-nums text-white">{formatTime(now)}</div>
          <div className="text-xs text-white/55">{formatLongDate(now)}</div>
        </div>
      </div>
    </header>
  );
}

function HeaderChip({ icon, label, text, tone }: { icon: ReactNode; label: string; text: string; tone: 'amber' | 'indigo' }) {
  const iconCls = tone === 'amber' ? 'text-amber-200' : 'text-indigo-200';
  return (
    <div className="glass-chip flex h-10 min-w-0 max-w-[48%] items-center gap-2 px-3" title={`${label}: ${text}`}>
      <span className={`shrink-0 ${iconCls}`}>{icon}</span>
      <span className="shrink-0 text-[11px] font-semibold uppercase tracking-wider text-white/45">{label}</span>
      <span className="truncate text-[15px] font-medium text-white">{text}</span>
    </div>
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
