import { useEffect, useState } from 'react';
import { Card, Empty, Skeleton } from '../components/Card';
import { PrinterIcon } from '../components/Icons';
import { demoPrinters } from '../lib/demo';
import {
  formatRemainingTime,
  normalizePrinterState,
  parseProgress,
  printerIsActive,
  printerTask,
  type PrinterTone,
} from '../lib/printers';
import type { PrinterConfig, PrintersData, PrinterStatus, UiConfig } from '../lib/types';
import { apiUrl } from '../lib/url';
import { useResource } from '../lib/useResource';

const ENTITY_KEYS = [
  'status_entity',
  'progress_entity',
  'remaining_entity',
  'task_entity',
  'online_entity',
  'error_entity',
  'image_entity',
] as const;

export function printerEntityIds(printers: PrinterConfig[]): string[] {
  const ids: string[] = [];
  for (const p of printers) for (const k of ENTITY_KEYS) if (p[k]) ids.push(p[k]!);
  return ids;
}

const CHIP: Record<PrinterTone, string> = {
  accent: 'bg-accent/20 text-indigo-100',
  sky: 'bg-sky-400/15 text-sky-100',
  emerald: 'bg-emerald-400/15 text-emerald-100',
  amber: 'bg-amber-400/15 text-amber-100',
  rose: 'bg-rose-500/20 text-rose-100',
  muted: 'bg-white/10 text-white/60',
};

const BAR: Record<PrinterTone, string> = {
  accent: 'bg-accent',
  sky: 'bg-sky-300',
  emerald: 'bg-emerald-300',
  amber: 'bg-amber-300',
  rose: 'bg-rose-400',
  muted: 'bg-white/40',
};

/** Thumbnail URL (relative, ingress-safe), or null. */
export function printerImageUrl(p: Pick<PrinterStatus, 'index' | 'image'>, resolve: (path: string) => string = apiUrl): string | null {
  if (!p.image) return null;
  return resolve(`api/printers/${p.index}/image?v=${encodeURIComponent(p.image)}`);
}

/** One status-only row: label + chip; progress, time left and job while a job is on the printer. */
export function PrinterRow({ p, now, resolve }: { p: PrinterStatus; now: number; resolve?: (path: string) => string }) {
  const state = normalizePrinterState(p);
  const active = printerIsActive(state.key);
  const progress = parseProgress(p.progress);
  // An error without a job (e.g. idle + error flag) stays a compact row.
  const showJob = active && (state.key !== 'error' || (progress !== null && progress > 0));
  const time = showJob ? formatRemainingTime(p.remaining, now) : null;
  const task = showJob ? printerTask(p.task) : null;
  const pct = progress ?? 0;
  const url = printerImageUrl(p, resolve);
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [url]);
  const thumb = url !== null && !broken;
  return (
    <li
      className="glass-chip flex min-w-0 items-center gap-2.5 px-3 py-2"
      data-printer={p.index}
      data-state={state.key}
      aria-label={`${p.label}: ${state.label}${showJob && progress !== null ? `, ${pct}%` : ''}${time ? `, ${time.left}` : ''}`}
    >
      {thumb && (
        <img
          src={url}
          alt=""
          width={40}
          height={40}
          className="h-10 w-10 shrink-0 rounded-lg bg-white/5 object-cover"
          onError={() => setBroken(true)}
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex min-h-[24px] min-w-0 items-center gap-2">
          {!thumb && <PrinterIcon size={18} className={state.tone === 'muted' ? 'shrink-0 text-white/40' : 'shrink-0 text-indigo-200'} />}
          <span className="min-w-0 flex-1 truncate text-[15px] font-medium text-white">{p.label}</span>
          {showJob && progress !== null && (
            <span className="shrink-0 text-[14px] font-semibold tabular-nums text-white/90">{pct}%</span>
          )}
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${CHIP[state.tone]}`}>
            {state.label}
          </span>
        </div>
        {showJob && (
          <>
            <div
              className="h-1.5 w-full overflow-hidden rounded-full bg-white/10"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
            >
              <div className={`h-full rounded-full ${BAR[state.tone]}`} style={{ width: `${pct}%` }} />
            </div>
            {(time || task) && (
              <div className="flex min-w-0 items-center gap-2 text-[12px] leading-4 text-white/55">
                <span className="min-w-0 flex-1 truncate" title={task ?? undefined}>
                  {task ?? ''}
                </span>
                {time && (
                  <span className="shrink-0 tabular-nums text-white/75">
                    {time.left} · {time.eta}
                  </span>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </li>
  );
}

/** Card body (exported for tests). */
export function PrintersBody({
  configured,
  data,
  now = Date.now(),
  resolve,
}: {
  configured: number;
  data: PrintersData | null;
  now?: number;
  resolve?: (path: string) => string;
}) {
  if (configured === 0) return <Empty>No printers configured</Empty>;
  if (!data) return <Skeleton lines={2} />;
  return (
    <ul className="scroll-y -mr-2 flex min-h-0 flex-col gap-1.5 pr-2">
      {data.printers.map((p) => (
        <PrinterRow key={p.index} p={p} now={now} resolve={resolve} />
      ))}
    </ul>
  );
}

/** Re-render every minute so the time left / ETA stay current between updates. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);
  return now;
}

/** Print Farm card (status only, no buttons). Live via /ws on every printer entity. */
export function PrintersWidget({ config, className }: { config: UiConfig; className?: string }) {
  const printers = config.printers ?? [];
  const r = useResource<PrintersData>('api/printers', {
    intervalMs: 60_000,
    entities: printerEntityIds(printers),
    fallback: demoPrinters,
    enabled: printers.length > 0,
  });
  const now = useMinuteClock();
  return (
    <Card title="Print Farm" className={className} status={printers.length > 0 ? r.status : undefined} updatedAt={r.updatedAt} dense>
      <PrintersBody configured={printers.length} data={r.data} now={now} />
    </Card>
  );
}
