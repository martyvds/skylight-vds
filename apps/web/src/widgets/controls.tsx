import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  BulbIcon,
  FanIcon,
  GarageIcon,
  LockIcon,
  MinusIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  SparkIcon,
  SpeakerIcon,
  ThermoIcon,
} from '../components/Icons';
import { api } from '../lib/api';
import { demoControls } from '../lib/demo';
import { round } from '../lib/format';
import type { ClimateInfo, ControlsData, HomeInfoItem, UiConfig } from '../lib/types';
import { useResource, type Resource } from '../lib/useResource';

/* ------------------------------------------------------------------ */
/* Data + actions                                                      */
/* ------------------------------------------------------------------ */

export interface ControlsApi {
  r: Resource<ControlsData>;
  error: string | null;
  flash: string | null;
  activateScene: (entity_id: string) => Promise<void>;
  toggleLight: (entity_id: string, wasOn: boolean) => Promise<void>;
  allLights: (on: boolean) => Promise<void>;
  toggleFan: (entity_id: string, wasOn: boolean) => Promise<void>;
  call: (domain: string, service: string, entity_id: string, data?: Record<string, unknown>, failMsg?: string) => Promise<void>;
  setTemperature: (c: ClimateInfo, delta: number) => Promise<void>;
}

export function controlEntities(config: UiConfig): string[] {
  return [
    ...config.scenes,
    ...config.lights,
    ...config.fans,
    ...config.media_players,
    ...config.climate,
    ...config.covers,
    ...config.locks,
    ...config.obstruction_sensors,
  ].map((e) => e.entity_id);
}

export function useControls(config: UiConfig): ControlsApi {
  const r = useResource<ControlsData>('api/controls', {
    intervalMs: 60_000,
    entities: controlEntities(config),
    fallback: demoControls,
  });
  const [flash, setFlash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const errTimer = useRef<number | undefined>(undefined);

  function fail(msg: string) {
    setError(msg);
    window.clearTimeout(errTimer.current);
    errTimer.current = window.setTimeout(() => setError(null), 4000);
  }

  async function call(domain: string, service: string, entity_id: string, data: Record<string, unknown> = {}, failMsg = 'Device did not respond') {
    try {
      await api.callService(domain, service, entity_id, data);
    } catch {
      fail(failMsg);
      r.refresh();
    }
  }

  async function toggleLight(entity_id: string, wasOn: boolean) {
    const set = (on: boolean) =>
      r.mutate((d) => ({
        ...d,
        lights: d.lights.map((l) => (l.entity_id === entity_id ? { ...l, on, state: on ? 'on' : 'off' } : l)),
      }));
    set(!wasOn);
    try {
      await api.callService('light', wasOn ? 'turn_off' : 'turn_on', entity_id);
    } catch {
      set(wasOn);
      fail('Light did not respond');
    }
  }

  async function allLights(on: boolean) {
    const targets = (r.data?.lights ?? []).filter((l) => l.on !== on && l.state !== 'unavailable');
    await Promise.all(targets.map((l) => toggleLight(l.entity_id, l.on)));
  }

  async function toggleFan(entity_id: string, wasOn: boolean) {
    const set = (on: boolean) =>
      r.mutate((d) => ({
        ...d,
        fans: d.fans.map((f) => (f.entity_id === entity_id ? { ...f, on, state: on ? 'on' : 'off' } : f)),
      }));
    set(!wasOn);
    try {
      await api.callService('fan', wasOn ? 'turn_off' : 'turn_on', entity_id);
    } catch {
      set(wasOn);
      fail('Fan did not respond');
    }
  }

  async function activateScene(entity_id: string) {
    setFlash(entity_id);
    window.setTimeout(() => setFlash((f) => (f === entity_id ? null : f)), 1200);
    try {
      await api.callService('scene', 'turn_on', entity_id);
    } catch {
      setFlash(null);
      fail('Scene failed');
    }
  }

  async function setTemperature(c: ClimateInfo, delta: number) {
    if (c.target === null) return;
    const next = Math.round((c.target + delta) * 10) / 10;
    const set = (t: number) =>
      r.mutate((d) => ({ ...d, climate: d.climate.map((x) => (x.entity_id === c.entity_id ? { ...x, target: t } : x)) }));
    set(next);
    try {
      await api.callService('climate', 'set_temperature', c.entity_id, { temperature: next });
    } catch {
      set(c.target);
      fail('Thermostat did not respond');
    }
  }

  return { r, error, flash, activateScene, toggleLight, allLights, toggleFan, call, setTemperature };
}

/** Two-tap confirmation for doors and locks. */
function useConfirm(timeoutMs = 4000) {
  const [armed, setArmed] = useState<string | null>(null);
  useEffect(() => {
    if (!armed) return;
    const t = window.setTimeout(() => setArmed(null), timeoutMs);
    return () => window.clearTimeout(t);
  }, [armed, timeoutMs]);
  return {
    armed,
    /** Returns true when the action should run now. */
    tap(key: string): boolean {
      if (armed === key) {
        setArmed(null);
        return true;
      }
      setArmed(key);
      return false;
    },
  };
}

/* ------------------------------------------------------------------ */
/* Sections                                                            */
/* ------------------------------------------------------------------ */

export function SectionLabel({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex min-h-[28px] items-center justify-between">
      <span className="text-xs font-medium text-white/50">{children}</span>
      {action}
    </div>
  );
}

export function ErrorNote({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <div className="mt-2 rounded-lg bg-rose-500/15 px-3 py-2 text-xs text-rose-100" role="alert">
      {error}
    </div>
  );
}

function Switch({ on, tone = 'amber' }: { on: boolean; tone?: 'amber' | 'sky' }) {
  const bg = on ? (tone === 'amber' ? 'bg-amber-300/80' : 'bg-sky-300/80') : 'bg-white/15';
  return (
    <span className={`relative h-6 w-11 shrink-0 rounded-full ${bg}`}>
      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white ${on ? 'left-[22px]' : 'left-0.5'}`} />
    </span>
  );
}

export function ScenesSection({ c, cols = 2 }: { c: ControlsApi; cols?: 2 | 3 }) {
  const scenes = c.r.data?.scenes ?? [];
  if (scenes.length === 0) return null;
  return (
    <div className={`grid gap-1.5 ${cols === 3 ? 'grid-cols-3' : 'grid-cols-2'}`}>
      {scenes.map((s) => (
        <button
          key={s.entity_id}
          type="button"
          disabled={!s.available}
          onClick={() => void c.activateScene(s.entity_id)}
          className={`pressable touch flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[13px] font-medium leading-tight ${
            c.flash === s.entity_id ? 'bg-accent/40 text-white' : 'glass-chip text-white/85'
          } disabled:opacity-40`}
        >
          <SparkIcon size={16} className="shrink-0 text-indigo-200" />
          <span className="line-clamp-2 break-words">{s.label}</span>
        </button>
      ))}
    </div>
  );
}

export function LightsSection({ c, showLabel = true }: { c: ControlsApi; showLabel?: boolean }) {
  const lights = c.r.data?.lights ?? [];
  if (lights.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      {(showLabel || lights.length > 1) && (
        <SectionLabel
          action={
            lights.length > 1 && (
              <div className="flex gap-1">
                <button type="button" className="pressable glass-chip touch px-3 text-xs text-white/70" onClick={() => void c.allLights(true)}>
                  All on
                </button>
                <button type="button" className="pressable glass-chip touch px-3 text-xs text-white/70" onClick={() => void c.allLights(false)}>
                  All off
                </button>
              </div>
            )
          }
        >
          {showLabel ? 'Lights' : ''}
        </SectionLabel>
      )}
      {lights.map((l) => (
        <button
          key={l.entity_id}
          type="button"
          role="switch"
          aria-checked={l.on}
          disabled={l.state === 'unavailable'}
          onClick={() => void c.toggleLight(l.entity_id, l.on)}
          className={`pressable flex min-h-[52px] items-center gap-3 rounded-xl px-3 text-left ${
            l.on ? 'bg-amber-200/15' : 'glass-chip'
          } disabled:opacity-40`}
        >
          <BulbIcon size={22} className={l.on ? 'text-amber-200' : 'text-white/40'} />
          <span className="flex-1 truncate text-[15px] text-white">{l.label}</span>
          <span className="text-xs tabular-nums text-white/50">
            {l.on ? (l.brightnessPct !== null ? `${l.brightnessPct}%` : 'On') : 'Off'}
          </span>
          <Switch on={l.on} />
        </button>
      ))}
    </div>
  );
}

export function FansSection({ c }: { c: ControlsApi }) {
  const fans = c.r.data?.fans ?? [];
  if (fans.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <SectionLabel>Fans</SectionLabel>
      {fans.map((f) => (
        <button
          key={f.entity_id}
          type="button"
          role="switch"
          aria-checked={f.on}
          disabled={f.state === 'unavailable'}
          onClick={() => void c.toggleFan(f.entity_id, f.on)}
          className={`pressable flex min-h-[52px] items-center gap-3 rounded-xl px-3 text-left ${
            f.on ? 'bg-sky-300/15' : 'glass-chip'
          } disabled:opacity-40`}
        >
          <FanIcon size={22} className={f.on ? 'text-sky-200' : 'text-white/40'} />
          <span className="flex-1 truncate text-[15px] text-white">{f.label}</span>
          <span className="text-xs tabular-nums text-white/50">
            {f.on ? (f.percentage ? `${Math.round(f.percentage)}%` : 'On') : 'Off'}
          </span>
          <Switch on={f.on} tone="sky" />
        </button>
      ))}
    </div>
  );
}

const MODE_LABEL: Record<string, string> = { off: 'Off', heat: 'Heat', cool: 'Cool', heat_cool: 'Auto', auto: 'Auto', dry: 'Dry', fan_only: 'Fan' };

export function ClimateSection({ c, compact = false }: { c: ControlsApi; compact?: boolean }) {
  const climate = c.r.data?.climate ?? [];
  if (climate.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      {climate.map((cl) => {
        const dead = cl.mode === 'unavailable';
        return (
          <div key={cl.entity_id} className="glass-chip flex flex-col gap-2 px-3 py-2">
            <div className="flex min-h-[40px] items-center gap-3">
              <ThermoIcon size={22} className="text-sky-200" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[15px] text-white">{cl.label}</div>
                <div className="text-xs capitalize text-white/50">
                  {cl.mode.replace(/_/g, ' ')}
                  {cl.action ? ` · ${cl.action.replace(/_/g, ' ')}` : ''}
                </div>
              </div>
              <div className="text-right">
                <div className="text-xl font-semibold tabular-nums text-white">{round(cl.current)}°</div>
                <div className="text-[11px] tabular-nums text-white/50">
                  {cl.target !== null
                    ? `set ${round(cl.target)}°`
                    : cl.targetLow !== null && cl.targetHigh !== null
                      ? `${round(cl.targetLow)}–${round(cl.targetHigh)}°`
                      : ''}
                </div>
              </div>
            </div>
            {!compact && !dead && (
              <div className="flex items-center gap-1.5">
                {cl.target !== null && cl.mode !== 'off' && (
                  <>
                    <button type="button" aria-label="Lower temperature" className="pressable glass-chip touch flex items-center justify-center" onClick={() => void c.setTemperature(cl, -cl.step)}>
                      <MinusIcon size={18} />
                    </button>
                    <button type="button" aria-label="Raise temperature" className="pressable glass-chip touch flex items-center justify-center" onClick={() => void c.setTemperature(cl, cl.step)}>
                      <PlusIcon size={18} />
                    </button>
                  </>
                )}
                <div className="ml-auto flex gap-1">
                  {cl.modes
                    .filter((m) => m in MODE_LABEL)
                    .slice(0, 4)
                    .map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => void c.call('climate', 'set_hvac_mode', cl.entity_id, { hvac_mode: m }, 'Thermostat did not respond')}
                        className={`pressable touch rounded-xl px-2.5 text-xs font-medium ${
                          cl.mode === m ? 'bg-sky-300/25 text-white' : 'glass-chip text-white/60'
                        }`}
                      >
                        {MODE_LABEL[m]}
                      </button>
                    ))}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function MediaSection({ c }: { c: ControlsApi }) {
  const players = c.r.data?.media_players ?? [];
  if (players.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <SectionLabel>Media</SectionLabel>
      {players.map((m) => {
        const dead = m.state === 'unavailable' || m.state === 'off';
        return (
          <div key={m.entity_id} className="glass-chip flex min-h-[56px] items-center gap-2 px-3 py-1.5">
            <SpeakerIcon size={22} className={m.playing ? 'text-emerald-200' : 'text-white/40'} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[15px] text-white">{m.label}</div>
              <div className="truncate text-xs text-white/50">
                {m.title ? `${m.title}${m.artist ? ` · ${m.artist}` : ''}` : m.state.replace(/_/g, ' ')}
                {m.volume !== null ? ` · ${Math.round(m.volume * 100)}%` : ''}
              </div>
            </div>
            <button type="button" disabled={dead} aria-label="Volume down" className="pressable glass-chip touch flex items-center justify-center disabled:opacity-40" onClick={() => void c.call('media_player', 'volume_down', m.entity_id)}>
              <MinusIcon size={16} />
            </button>
            <button type="button" disabled={dead} aria-label="Volume up" className="pressable glass-chip touch flex items-center justify-center disabled:opacity-40" onClick={() => void c.call('media_player', 'volume_up', m.entity_id)}>
              <PlusIcon size={16} />
            </button>
            <button
              type="button"
              disabled={dead}
              aria-label={m.playing ? 'Pause' : 'Play'}
              className="pressable touch flex items-center justify-center rounded-xl bg-white/15 text-white disabled:opacity-40"
              onClick={() => {
                c.r.mutate((d) => ({
                  ...d,
                  media_players: d.media_players.map((x) =>
                    x.entity_id === m.entity_id ? { ...x, playing: !m.playing, state: m.playing ? 'paused' : 'playing' } : x,
                  ),
                }));
                void c.call('media_player', 'media_play_pause', m.entity_id);
              }}
            >
              {m.playing ? <PauseIcon size={18} /> : <PlayIcon size={18} />}
            </button>
          </div>
        );
      })}
    </div>
  );
}

function statusTone(item: HomeInfoItem) {
  return item.attention ? 'text-amber-200' : 'text-white/70';
}

export function GarageLocksSection({ c }: { c: ControlsApi }) {
  const d = c.r.data;
  const confirm = useConfirm();
  if (!d || d.covers.length + d.locks.length === 0) return null;
  const obstructed = d.obstruction_sensors.filter((o) => o.attention && o.state === 'on');

  return (
    <div className="flex flex-col gap-1.5">
      {d.covers.length > 0 && <SectionLabel>Garage</SectionLabel>}
      {obstructed.map((o) => (
        <div key={o.entity_id} className="rounded-xl bg-rose-500/15 px-3 py-2 text-sm text-rose-100" role="alert">
          {o.label}: {o.display}
        </div>
      ))}
      {d.covers.map((cv) => {
        const moving = cv.state === 'opening' || cv.state === 'closing';
        const isOpen = cv.state === 'open' || cv.state === 'opening';
        const service = isOpen ? 'close_cover' : 'open_cover';
        const key = `${cv.entity_id}:${service}`;
        const dead = cv.state === 'unavailable' || cv.state === 'unknown';
        return (
          <div key={cv.entity_id} className={`flex min-h-[56px] items-center gap-3 rounded-xl px-3 ${cv.attention ? 'bg-amber-400/10' : 'glass-chip'}`}>
            <GarageIcon size={22} className={cv.attention ? 'text-amber-300' : 'text-emerald-300/90'} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[15px] text-white">{cv.label}</div>
              <div className={`text-xs ${statusTone(cv)}`}>{cv.display}</div>
            </div>
            {moving && (
              <button type="button" className="pressable glass-chip touch px-3 text-xs font-medium text-white/80" onClick={() => void c.call('cover', 'stop_cover', cv.entity_id)}>
                Stop
              </button>
            )}
            <button
              type="button"
              disabled={dead}
              onClick={() => {
                if (confirm.tap(key)) void c.call('cover', service, cv.entity_id, {}, 'Garage door did not respond');
              }}
              className={`pressable touch min-w-[96px] rounded-xl px-3 text-xs font-semibold disabled:opacity-40 ${
                confirm.armed === key ? 'bg-amber-400/30 text-amber-50' : 'bg-white/15 text-white'
              }`}
            >
              {confirm.armed === key ? 'Tap to confirm' : isOpen ? 'Close' : 'Open'}
            </button>
          </div>
        );
      })}
      {d.locks.length > 0 && <SectionLabel>Locks</SectionLabel>}
      {d.locks.map((l) => {
        const locked = l.state === 'locked';
        const service = locked ? 'unlock' : 'lock';
        const key = `${l.entity_id}:${service}`;
        const dead = l.state === 'unavailable' || l.state === 'unknown';
        return (
          <div key={l.entity_id} className={`flex min-h-[56px] items-center gap-3 rounded-xl px-3 ${l.attention ? 'bg-amber-400/10' : 'glass-chip'}`}>
            <LockIcon size={22} open={!locked} className={l.attention ? 'text-amber-300' : 'text-emerald-300/90'} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[15px] text-white">{l.label}</div>
              <div className={`text-xs ${statusTone(l)}`}>{l.display}</div>
            </div>
            <button
              type="button"
              disabled={dead}
              onClick={() => {
                // Locking is always safe; unlocking needs a second tap.
                if (service === 'lock' || confirm.tap(key)) void c.call('lock', service, l.entity_id, {}, 'Lock did not respond');
              }}
              className={`pressable touch min-w-[96px] rounded-xl px-3 text-xs font-semibold disabled:opacity-40 ${
                confirm.armed === key ? 'bg-amber-400/30 text-amber-50' : 'bg-white/15 text-white'
              }`}
            >
              {confirm.armed === key ? 'Tap to confirm' : locked ? 'Unlock' : 'Lock'}
            </button>
          </div>
        );
      })}
    </div>
  );
}
