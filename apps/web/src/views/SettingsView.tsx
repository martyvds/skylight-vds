import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Card, Skeleton } from '../components/Card';
import { api, ApiError } from '../lib/api';
import { useScreenSettings } from '../lib/screenSettings';
import type { EffectiveScreenSettings, SettingsData, SettingsPatch } from '../lib/types';
import { useResource } from '../lib/useResource';
import type { ViewProps } from './registry';

/** Slider / time edits are saved this long after the last change (or on release). */
const SAVE_DEBOUNCE_MS = 450;

/**
 * Settings tab (local-only). Per-screen settings stored by the BFF in
 * /data/settings.json: brightness, screensaver timing, dimming and the
 * nightly screen off / morning screen on schedule. Hardware controls are
 * only enabled when the screen has the matching services configured; the
 * browser only ever sees capability booleans, never the service strings.
 */
export function SettingsView({ config }: ViewProps) {
  const here = useScreenSettings();
  const [selected, setSelected] = useState(here.screen.id);
  const path = `api/settings?screen=${encodeURIComponent(selected)}`;
  const [statusEntity, setStatusEntity] = useState<string | null>(null);
  // Refetches when the read-only status entity changes on /ws.
  const r = useResource<SettingsData>(path, { intervalMs: 60_000, entities: statusEntity ? [statusEntity] : [] });
  const data = r.data && r.data.screen === selected ? r.data : null;
  const nextStatus = data?.status?.entity_id ?? null;
  if (nextStatus !== statusEntity) setStatusEntity(nextStatus);
  const screens = data?.screens ?? config.screens ?? [{ id: here.screen.id, label: here.label }];

  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<number | null>(null);
  const { mutate } = r;
  const refresh = useRef(r.refresh);
  refresh.current = r.refresh;

  // Debounced, merged PUTs. Pending edits belong to the screen they were made on.
  const pending = useRef<{ screen: string; patch: SettingsPatch } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const flush = useCallback(async () => {
    window.clearTimeout(timer.current);
    const p = pending.current;
    pending.current = null;
    if (!p || Object.keys(p.patch).length === 0) return;
    try {
      const res = await api.put<SettingsData>(`api/settings?screen=${encodeURIComponent(p.screen)}`, p.patch);
      if (selectedRef.current === p.screen) {
        // Keep edits made while this request was in flight.
        const now = pending.current as { screen: string; patch: SettingsPatch } | null;
        const later = now && now.screen === p.screen ? now.patch : null;
        mutate(() => (later ? withPatch(res, later) : res));
      }
      setError(res.applyError ?? null);
      setSaved(Date.now());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save');
      refresh.current();
    }
  }, [mutate]);
  const save = useCallback(
    (patch: SettingsPatch, now = false) => {
      const screen = selectedRef.current;
      if (pending.current && pending.current.screen !== screen) void flush();
      pending.current = { screen, patch: { ...(pending.current?.patch ?? {}), ...patch } };
      // Optimistic: show the new values right away.
      mutate((d) => withPatch(d, patch));
      window.clearTimeout(timer.current);
      if (now) void flush();
      else timer.current = window.setTimeout(() => void flush(), SAVE_DEBOUNCE_MS);
    },
    [mutate, flush],
  );
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => () => void flushRef.current(), []);

  const [testMsg, setTestMsg] = useState<string | null>(null);
  const runTest = async (action: 'brightness' | 'screen_cycle', brightness?: number) => {
    setTestMsg(null);
    try {
      await api.post(`api/settings/test?screen=${encodeURIComponent(selected)}`, { action, brightness });
      setTestMsg(action === 'brightness' ? 'Brightness applied' : 'Screen off for 10 s, then back on');
    } catch (err) {
      setTestMsg(err instanceof ApiError ? err.message : 'Test failed');
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="glass flex shrink-0 items-center gap-4 px-4 py-2">
        <div className="min-w-0 shrink-0 leading-tight">
          <div className="text-[18px] font-semibold text-white">This screen: {here.label}</div>
          {here.screen.fellBack ? (
            <div className="text-xs text-amber-200/90">
              Screen “{here.screen.requested}” is not configured; using Default.
            </div>
          ) : (
            <div className="text-xs text-white/50">Set with ?screen=&lt;id&gt; in the kiosk start URL</div>
          )}
        </div>
        <div className="scroll-x flex min-w-0 flex-1 items-center justify-end gap-2" role="radiogroup" aria-label="Screen to edit">
          {screens.map((s) => (
            <button
              key={s.id}
              type="button"
              role="radio"
              aria-checked={s.id === selected}
              onClick={() => {
                void flush();
                setSelected(s.id);
              }}
              className={`pill pressable ${s.id === selected ? 'pill-active' : ''}`}
            >
              {s.label}
              {s.id === here.screen.id && <span className="text-[12px] font-medium text-white/55">this screen</span>}
            </button>
          ))}
        </div>
        <SaveState error={error} saved={saved} />
      </div>
      {!data ? (
        <div className="glass p-4">
          <Skeleton lines={6} />
        </div>
      ) : (
        <SettingsCards data={data} save={save} flush={flush} runTest={runTest} testMsg={testMsg} />
      )}
    </div>
  );
}

/** Saved + effective values with a patch applied (null = back to the default). */
export function withPatch(d: SettingsData, patch: SettingsPatch): SettingsData {
  const e: EffectiveScreenSettings = { ...d.effective };
  for (const k of Object.keys(patch) as Array<keyof SettingsPatch>) {
    const v = patch[k];
    (e as unknown as Record<string, unknown>)[k] = v === null ? d.defaults[k] : v;
  }
  return { ...d, settings: { ...d.settings, ...patch }, effective: e };
}

function SaveState({ error, saved }: { error: string | null; saved: number | null }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!saved) return;
    const t = window.setTimeout(() => tick((x) => x + 1), 2500);
    return () => window.clearTimeout(t);
  }, [saved]);
  if (error) {
    return (
      <span className="shrink-0 rounded-full bg-rose-500/20 px-3 py-1 text-xs text-rose-100" role="alert">
        {error}
      </span>
    );
  }
  if (saved && Date.now() - saved < 2500) {
    return <span className="shrink-0 rounded-full bg-emerald-400/15 px-3 py-1 text-xs text-emerald-100">Saved</span>;
  }
  return null;
}

interface CardsProps {
  data: SettingsData;
  save: (patch: SettingsPatch, now?: boolean) => void;
  flush: () => Promise<void>;
  runTest: (action: 'brightness' | 'screen_cycle', brightness?: number) => Promise<void>;
  testMsg: string | null;
}

/** Brightness the slider shows: the saved value, else the effective default. */
export function shownBrightness(data: Pick<SettingsData, 'settings' | 'effective' | 'status'>): { value: number; fromDevice: boolean } {
  if (data.settings.brightness !== null) return { value: data.settings.brightness, fromDevice: false };
  return { value: data.effective.brightness, fromDevice: false };
}

function SettingsCards({ data, save, flush, runTest, testMsg }: CardsProps) {
  const { settings: s, effective: e, defaults: def, capabilities: caps } = data;
  const shown = shownBrightness(data);
  const hardware = caps.brightness || caps.screenOn || caps.screenOff;
  const release = () => void flush();
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {!hardware && (
        <div className="glass-chip shrink-0 px-4 py-3 text-sm text-amber-100" role="status">
          Not connected to this tablet yet. Brightness, dimming and the on/off schedule need services in the add-on's
          <code className="mx-1 text-amber-50">screens</code>option. Screensaver timing works without them.
        </div>
      )}
      <div className="grid min-h-0 flex-1 grid-cols-3 grid-rows-1 gap-3">
        <Card title="Brightness & dimming">
          <div className="scroll-y -mr-2 flex flex-1 flex-col gap-4 pr-2">
            <Field label="Screen brightness" value={`${shown.value}%${shown.fromDevice ? ' (tablet)' : ''}`}>
              <Range
                label="Screen brightness"
                value={shown.value}
                disabled={!caps.brightness}
                onChange={(v) => save({ brightness: v })}
                onRelease={release}
              />
            </Field>
            {caps.brightness && (
              <ActionButton onClick={() => void runTest('brightness', shown.value)}>Apply brightness</ActionButton>
            )}
            <Field
              label="Night dim level"
              value={e.dimLevel === null ? 'Off' : `${e.dimLevel}%`}
              reset={s.dimLevel !== null && caps.brightness ? () => save({ dimLevel: null }, true) : undefined}
              resetLabel="Turn off"
            >
              <Range
                label="Night dim level"
                value={e.dimLevel ?? 20}
                disabled={!caps.brightness}
                onChange={(v) => save({ dimLevel: v })}
                onRelease={release}
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <TimeField
                label="Dim from"
                value={e.dimStart}
                disabled={!caps.brightness}
                onChange={(v) => save({ dimStart: v })}
                reset={s.dimStart !== null ? () => save({ dimStart: null }, true) : undefined}
                hint={`Default ${def.dimStart}`}
              />
              <TimeField
                label="Dim until"
                value={e.dimEnd}
                disabled={!caps.brightness}
                onChange={(v) => save({ dimEnd: v })}
                reset={s.dimEnd !== null ? () => save({ dimEnd: null }, true) : undefined}
                hint={`Default ${def.dimEnd}`}
              />
            </div>
            <p className="text-xs leading-snug text-white/45">
              Setting a brightness turns off the tablet's auto-brightness. The Dim button in the rail still toggles the
              on-screen night dim.
            </p>
          </div>
        </Card>

        <Card title="Screensaver">
          <div className="scroll-y -mr-2 flex flex-1 flex-col gap-4 pr-2">
            <Stepper
              label="Photo interval"
              unit="s"
              value={e.screensaverIntervalSeconds}
              min={5}
              max={3600}
              steps={[5, 30]}
              onChange={(v) => save({ screensaverIntervalSeconds: v })}
              reset={
                s.screensaverIntervalSeconds !== null ? () => save({ screensaverIntervalSeconds: null }, true) : undefined
              }
              hint={`Default ${def.screensaverIntervalSeconds} s`}
            />
            <Stepper
              label="Start after idle"
              unit="min"
              value={e.screensaverIdleMinutes}
              min={0}
              max={1440}
              steps={[1, 15]}
              onChange={(v) => save({ screensaverIdleMinutes: v })}
              reset={s.screensaverIdleMinutes !== null ? () => save({ screensaverIdleMinutes: null }, true) : undefined}
              hint={`Default ${def.screensaverIdleMinutes} min · 0 = never`}
            />
            <p className="text-xs leading-snug text-white/45">
              Applies live to the screen being edited. Values set here override the add-on options.
            </p>
          </div>
        </Card>

        <Card title="Schedule & status">
          <div className="scroll-y -mr-2 flex flex-1 flex-col gap-4 pr-2">
            <ScheduleRow
              label="Screen off at night"
              enabled={s.screenOffEnabled}
              time={s.screenOffTime}
              disabled={!caps.screenOff}
              onToggle={(v) => save({ screenOffEnabled: v }, true)}
              onTime={(v) => save({ screenOffTime: v })}
            />
            <ScheduleRow
              label="Screen on in the morning"
              enabled={s.screenOnEnabled}
              time={s.screenOnTime}
              disabled={!caps.screenOn}
              onToggle={(v) => save({ screenOnEnabled: v }, true)}
              onTime={(v) => save({ screenOnTime: v })}
            />
            {caps.screenOff && caps.screenOn && (
              <ActionButton onClick={() => void runTest('screen_cycle', s.brightness ?? undefined)}>
                Screen off for 10s, then on
              </ActionButton>
            )}
            {testMsg && <div className="text-xs text-white/60">{testMsg}</div>}
            {caps.status && data.status && (
              <div className="glass-chip px-3 py-2 text-sm">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-white/45">Tablet status</div>
                <div className="mt-1 flex items-baseline justify-between gap-2 text-white/85">
                  <span className="truncate">
                    {typeof data.status.screenOn === 'boolean'
                      ? data.status.screenOn
                        ? 'Screen on'
                        : 'Screen off'
                      : (data.status.state ?? 'unknown')}
                    {data.status.screensaverActive ? ' · screensaver' : ''}
                  </span>
                  {(data.status.brightnessPct ?? data.status.brightness) != null && (
                    <span className="shrink-0 tabular-nums text-white/60">
                      {typeof data.status.brightnessPct === 'number'
                        ? `brightness ${data.status.brightnessPct}%`
                        : `brightness ${data.status.brightness}`}
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}

/* ------------------------------ controls ------------------------------ */

function Field({
  label,
  value,
  children,
  reset,
  resetLabel = 'Reset to default',
}: {
  label: string;
  value?: string;
  children: ReactNode;
  reset?: () => void;
  resetLabel?: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex min-h-[24px] items-center justify-between gap-2">
        <span className="text-sm font-medium text-white/80">{label}</span>
        {value !== undefined && <span className="text-sm font-semibold tabular-nums text-white">{value}</span>}
      </div>
      {children}
      {reset && <ResetButton onClick={reset}>{resetLabel}</ResetButton>}
    </div>
  );
}

function ResetButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="touch self-start rounded-xl px-2 text-xs font-medium text-indigo-200/90">
      {children}
    </button>
  );
}

function ActionButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="glass-chip pressable touch w-full px-4 text-sm font-semibold text-white/90">
      {children}
    </button>
  );
}

/** Native range; the value is saved debounced while dragging and right away on release. */
function Range({
  label,
  value,
  disabled,
  onChange,
  onRelease,
}: {
  label: string;
  value: number;
  disabled?: boolean;
  onChange: (v: number) => void;
  onRelease: () => void;
}) {
  return (
    <input
      type="range"
      className="range"
      min={0}
      max={100}
      step={1}
      value={value}
      disabled={disabled}
      aria-label={label}
      onChange={(ev) => onChange(Number(ev.target.value))}
      onPointerUp={onRelease}
      onTouchEnd={onRelease}
      onKeyUp={onRelease}
    />
  );
}

function TimeField({
  label,
  value,
  disabled,
  onChange,
  reset,
  hint,
}: {
  label: string;
  value: string;
  disabled?: boolean;
  onChange: (v: string) => void;
  reset?: () => void;
  hint?: string;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-sm font-medium text-white/80">{label}</span>
      <input
        type="time"
        className="time-input glass-chip h-12 w-full px-3 text-[16px] tabular-nums text-white disabled:opacity-40"
        value={value}
        disabled={disabled}
        onChange={(ev) => {
          if (/^\d{2}:\d{2}$/.test(ev.target.value)) onChange(ev.target.value);
        }}
      />
      {hint && <span className="text-[11px] text-white/40">{hint}</span>}
      {reset && !disabled && <ResetButton onClick={reset}>Reset to default</ResetButton>}
    </label>
  );
}

function Stepper({
  label,
  unit,
  value,
  min,
  max,
  steps,
  onChange,
  reset,
  hint,
}: {
  label: string;
  unit: string;
  value: number;
  min: number;
  max: number;
  /** Small and large step. */
  steps: [number, number];
  onChange: (v: number) => void;
  reset?: () => void;
  hint?: string;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n)));
  const commit = () => {
    const n = Number(draft);
    if (draft.trim() === '' || !Number.isFinite(n)) return setDraft(String(value));
    const c = clamp(n);
    setDraft(String(c));
    if (c !== value) onChange(c);
  };
  const btn = 'glass-chip pressable touch shrink-0 px-3 text-sm font-semibold text-white/85';
  return (
    <div className="flex flex-col gap-1">
      <span className="text-sm font-medium text-white/80">{label}</span>
      <div className="flex items-center gap-2">
        <button type="button" className={btn} aria-label={`${label} minus ${steps[1]}`} onClick={() => onChange(clamp(value - steps[1]))}>
          −{steps[1]}
        </button>
        <button type="button" className={btn} aria-label={`${label} minus ${steps[0]}`} onClick={() => onChange(clamp(value - steps[0]))}>
          −{steps[0]}
        </button>
        <div className="glass-chip flex h-12 min-w-0 flex-1 items-center justify-center gap-1 px-2">
          <input
            type="number"
            inputMode="numeric"
            min={min}
            max={max}
            className="w-full min-w-0 bg-transparent text-center text-[18px] font-semibold tabular-nums text-white outline-none"
            value={draft}
            aria-label={`${label} (${unit})`}
            onChange={(ev) => setDraft(ev.target.value)}
            onBlur={commit}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter') commit();
            }}
          />
          <span className="shrink-0 text-xs text-white/50">{unit}</span>
        </div>
        <button type="button" className={btn} aria-label={`${label} plus ${steps[0]}`} onClick={() => onChange(clamp(value + steps[0]))}>
          +{steps[0]}
        </button>
        <button type="button" className={btn} aria-label={`${label} plus ${steps[1]}`} onClick={() => onChange(clamp(value + steps[1]))}>
          +{steps[1]}
        </button>
      </div>
      {hint && <span className="text-[11px] text-white/40">{hint}</span>}
      {reset && <ResetButton onClick={reset}>Reset to default</ResetButton>}
    </div>
  );
}

function ScheduleRow({
  label,
  enabled,
  time,
  disabled,
  onToggle,
  onTime,
}: {
  label: string;
  enabled: boolean;
  time: string;
  disabled: boolean;
  onToggle: (v: boolean) => void;
  onTime: (v: string) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        disabled={disabled}
        onClick={() => onToggle(!enabled)}
        className="pressable touch flex w-full items-center justify-between gap-3 rounded-xl text-left disabled:opacity-40"
      >
        <span className="text-sm font-medium text-white/85">{label}</span>
        <span className={`relative h-7 w-12 shrink-0 rounded-full ${enabled ? 'bg-indigo-300/80' : 'bg-white/15'}`}>
          <span
            className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-transform ${enabled ? 'translate-x-6' : 'translate-x-1'}`}
          />
        </span>
      </button>
      <input
        type="time"
        aria-label={`${label} time`}
        className="time-input glass-chip h-12 w-full px-3 text-[16px] tabular-nums text-white disabled:opacity-40"
        value={time}
        disabled={disabled || !enabled}
        onChange={(ev) => {
          if (/^\d{2}:\d{2}$/.test(ev.target.value)) onTime(ev.target.value);
        }}
      />
    </div>
  );
}
