import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LockAlertIcon, LockIcon, LockOffIcon } from '../components/Icons';
import { api } from '../lib/api';
import {
  CONFIRM_TIMEOUT_MS,
  LockController,
  type LockControllerState,
  type LockItemLike,
  type LockTone,
  type LockView,
} from '../lib/lockControl';

/* ------------------------------------------------------------------ */
/* Hook                                                                */
/* ------------------------------------------------------------------ */

export interface LockControls {
  controller: LockController;
  state: LockControllerState;
}

/**
 * Lock flow for one card/view. `items` are the latest lock states (from
 * /api/home-info or /api/controls, refetched on /ws changes); `refresh`
 * re-reads them shortly after a call in case live updates are down.
 */
export function useLockControls(items: LockItemLike[], controls: boolean, refresh?: () => void): LockControls {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const ref = useRef<LockController | null>(null);
  if (ref.current === null) {
    ref.current = new LockController(
      {
        call: async (service, entityId, confirm) => {
          await api.callService('lock', service, entityId, {}, { confirm });
          for (const ms of [1500, 5000, 12000]) window.setTimeout(() => refreshRef.current?.(), ms);
        },
      },
      controls,
    );
  }
  const c = ref.current;
  const [state, setState] = useState(c.state);
  useEffect(() => {
    setState(c.state);
    return c.subscribe(setState);
  }, [c]);
  useEffect(() => () => c.dispose(), [c]);
  useEffect(() => c.setControls(controls), [c, controls]);
  const key = items.map((i) => `${i.entity_id}=${i.state}`).join('|');
  useEffect(() => {
    for (const i of items) c.observe(i.entity_id, i.state, i.label);
    // keyed on the states only
  }, [key]);
  return { controller: c, state };
}

/* ------------------------------------------------------------------ */
/* Presentation                                                        */
/* ------------------------------------------------------------------ */

const TONE: Record<LockTone, { bg: string; icon: string; text: string }> = {
  locked: { bg: 'glass-chip', icon: 'text-emerald-300', text: 'text-emerald-100' },
  unlocked: { bg: 'bg-amber-400/15 border border-amber-300/30 rounded-xl', icon: 'text-amber-300', text: 'text-amber-100' },
  jammed: { bg: 'bg-rose-500/20 border border-rose-300/40 rounded-xl', icon: 'text-rose-300', text: 'text-rose-100' },
  unavailable: { bg: 'glass-chip opacity-60', icon: 'text-white/35', text: 'text-white/50' },
  pending: { bg: 'bg-sky-400/15 border border-sky-300/30 rounded-xl', icon: 'text-sky-200', text: 'text-sky-100' },
};

export function LockStateIcon({ view, size = 20 }: { view: LockView; size?: number }) {
  const cls = TONE[view.tone].icon;
  if (view.tone === 'jammed') return <LockAlertIcon size={size} className={cls} />;
  if (view.tone === 'unavailable') return <LockOffIcon size={size} className={cls} />;
  return <LockIcon size={size} open={view.open} className={cls} />;
}

/**
 * Compact lock tile for the Home card (next to the garage door tiles). The
 * whole tile is the button when lock controls are on.
 */
export function LockTile({
  item,
  view,
  onTap,
  layout = 'tile',
}: {
  item: LockItemLike;
  view: LockView;
  onTap?: () => void;
  /** tile: label over status (2-column grids); row: label left, status right (1-column lists). */
  layout?: 'tile' | 'row';
}) {
  const t = TONE[view.tone];
  const body = (
    <>
      <LockStateIcon view={view} />
      {layout === 'row' ? (
        <>
          <span className="min-w-0 flex-1 truncate text-[14px] text-white/80">{item.label}</span>
          <span className={`max-w-[50%] shrink-0 truncate text-[14px] font-semibold ${t.text}`}>{view.status}</span>
        </>
      ) : (
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-[12px] text-white/60">{item.label}</span>
          <span className={`block truncate text-[14px] font-semibold ${t.text}`}>{view.status}</span>
        </span>
      )}
      {view.action && (
        <span className="shrink-0 rounded-lg bg-white/10 px-2 py-1 text-[11px] font-semibold text-white/80">
          {view.action === 'lock' ? 'Lock' : 'Unlock'}
        </span>
      )}
    </>
  );
  // Touch-target height only when tappable; status-only tiles match the 44 px status tiles.
  const cls = `flex h-full ${onTap ? 'min-h-[48px]' : 'min-h-[44px]'} w-full min-w-0 items-center gap-2 rounded-xl px-2.5 py-1 text-left ${t.bg}`;
  return (
    <li className="min-w-0" data-lock={item.entity_id} data-tone={view.tone}>
      {onTap ? (
        <button
          type="button"
          className={`pressable ${cls}`}
          disabled={view.disabled}
          aria-label={`${item.label}: ${view.status}${view.hint ? `. ${view.hint}` : ''}`}
          onClick={onTap}
        >
          {body}
        </button>
      ) : (
        <div className={cls} title={`${item.label}: ${view.status}`}>
          {body}
        </div>
      )}
    </li>
  );
}

/** Full-width lock row for the Controls view, with an explicit Lock / Unlock button. */
export function LockRow({ item, view, onTap }: { item: LockItemLike; view: LockView; onTap?: () => void }) {
  const t = TONE[view.tone];
  return (
    <div className={`flex min-h-[56px] items-center gap-3 rounded-xl px-3 ${t.bg}`} data-lock={item.entity_id} data-tone={view.tone}>
      <LockStateIcon view={view} size={22} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[15px] text-white">{item.label}</div>
        <div className={`text-xs font-medium ${t.text}`}>{view.status}</div>
      </div>
      {onTap && (
        <button
          type="button"
          disabled={view.disabled}
          onClick={onTap}
          aria-label={view.action ? `${view.action === 'lock' ? 'Lock' : 'Unlock'} ${item.label}` : `${item.label}: ${view.status}`}
          className="pressable touch min-w-[96px] rounded-xl bg-white/15 px-3 text-xs font-semibold text-white disabled:opacity-40"
        >
          {view.action === 'lock' ? 'Lock' : view.action === 'unlock' ? 'Unlock' : view.tone === 'pending' ? 'Working…' : 'Unavailable'}
        </button>
      )}
    </div>
  );
}

/** Pure dialog markup (testable without a DOM). */
export function UnlockConfirmDialog({
  label,
  secondsLeft,
  onCancel,
  onConfirm,
}: {
  label: string;
  secondsLeft: number;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-[45] flex items-center justify-center bg-black/70"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="unlock-confirm-title"
        aria-describedby="unlock-confirm-desc"
        className="popover flex w-[460px] flex-col items-center gap-4 px-7 pb-6 pt-7 text-center"
      >
        <span className="flex h-16 w-16 items-center justify-center rounded-full bg-amber-400/15">
          <LockIcon size={34} open className="text-amber-300" />
        </span>
        <h2 id="unlock-confirm-title" className="text-[24px] font-semibold text-white">
          Unlock {label}?
        </h2>
        <p id="unlock-confirm-desc" className="text-[14px] text-white/60">
          The door can be opened once it is unlocked. Closes automatically in {secondsLeft}s.
        </p>
        <div className="mt-2 flex w-full gap-3">
          <button
            type="button"
            className="pressable glass-chip min-h-[64px] flex-1 rounded-2xl text-[18px] font-semibold text-white"
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            type="button"
            className="pressable min-h-[64px] flex-1 rounded-2xl bg-amber-500/85 text-[18px] font-semibold text-black"
            onClick={onConfirm}
          >
            Unlock
          </button>
        </div>
      </div>
    </div>
  );
}

/** The confirmation for a controller, portaled to <body> (cards' blur would trap `fixed`). */
export function UnlockConfirm({ locks }: { locks: LockControls }) {
  const { controller, state } = locks;
  const confirm = state.confirm;
  const [left, setLeft] = useState(Math.round(CONFIRM_TIMEOUT_MS / 1000));
  useEffect(() => {
    if (!confirm) return;
    const start = Date.now();
    setLeft(Math.round(CONFIRM_TIMEOUT_MS / 1000));
    const t = window.setInterval(() => {
      setLeft(Math.max(0, Math.ceil((CONFIRM_TIMEOUT_MS - (Date.now() - start)) / 1000)));
    }, 250);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') controller.cancel();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      window.clearInterval(t);
      document.removeEventListener('keydown', onKey);
    };
  }, [confirm, controller]);
  if (!confirm || typeof document === 'undefined') return null;
  return createPortal(
    <UnlockConfirmDialog
      label={confirm.label}
      secondsLeft={left}
      onCancel={() => controller.cancel()}
      onConfirm={() => controller.confirmUnlock()}
    />,
    document.body,
  );
}

export function LockError({ locks }: { locks: LockControls }) {
  const err = locks.state.error;
  if (!err) return null;
  return (
    <button
      type="button"
      role="alert"
      onClick={() => locks.controller.dismissError()}
      className="mt-2 min-h-[48px] w-full rounded-lg bg-rose-500/20 px-3 py-2 text-left text-xs text-rose-100"
    >
      {err}
    </button>
  );
}
