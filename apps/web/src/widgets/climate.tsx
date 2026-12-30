import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Card, Skeleton } from '../components/Card';
import { DropIcon, MinusIcon, PlusIcon, ThermoIcon } from '../components/Icons';
import { api } from '../lib/api';
import {
  actionLabel,
  ClimateController,
  formatTemp,
  modeLabel,
  rangeGap,
  presetLabel,
  serverSetpoint,
  type ClimateControllerState,
  type RangeEnd,
  type Setpoint,
} from '../lib/climate';
import { demoClimate } from '../lib/demo';
import type { ClimateCardConfig, ClimateData, ClimateSensorData, ThermostatData, UiConfig } from '../lib/types';
import { useResource } from '../lib/useResource';

export const CLIMATE_TITLE = 'Climate Control';

/** Entity ids the card refetches on (thermostat + temperature + humidity sensors). */
export function climateEntityIds(card: ClimateCardConfig | null | undefined): string[] {
  if (!card) return [];
  const ids: string[] = [];
  if (card.thermostat) ids.push(card.thermostat.entity_id);
  for (const s of card.sensors) {
    ids.push(s.entity_id);
    if (s.humidity_entity) ids.push(s.humidity_entity);
  }
  return ids;
}

/** The card is shown when climate_card has a thermostat or at least one sensor. */
export function climateCardConfigured(config: Pick<UiConfig, 'climateCard'>): boolean {
  const c = config.climateCard;
  return !!c && (c.thermostat !== null || c.sensors.length > 0);
}

export interface ClimateControls {
  controller: ClimateController;
  state: ClimateControllerState;
}

/** Debounced, optimistic thermostat controls over POST /api/climate. */
export function useClimateControls(thermostat: ThermostatData | null, refresh?: () => void, unit = '°F'): ClimateControls {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const ref = useRef<ClimateController | null>(null);
  if (ref.current === null) {
    ref.current = new ClimateController({
      send: async (call) => {
        await api.post('api/climate', call);
        // In case live updates are down.
        for (const ms of [1500, 5000]) window.setTimeout(() => refreshRef.current?.(), ms);
      },
    });
  }
  const c = ref.current;
  useEffect(() => {
    c.setUnit(unit);
  }, [c, unit]);
  const [state, setState] = useState(c.state);
  useEffect(() => {
    setState(c.state);
    return c.subscribe(setState);
  }, [c]);
  useEffect(() => () => c.dispose(), [c]);
  // Feed every new server state (keyed by value so re-renders don't re-observe).
  const key = thermostat ? JSON.stringify(thermostat) : '';
  useEffect(() => {
    c.observe(thermostat);
  }, [key]);
  return { controller: c, state };
}

/** Home view Climate Control card: thermostat (optional) + room sensor grid. */
export function ClimateWidget({ config, className }: { config: UiConfig; className?: string }) {
  const card = config.climateCard ?? null;
  const r = useResource<ClimateData>('api/climate', {
    intervalMs: 60_000,
    entities: climateEntityIds(card),
    fallback: demoClimate,
    enabled: climateCardConfigured(config),
  });
  const thermostat = r.data?.thermostat ?? null;
  const controls = useClimateControls(thermostat, r.refresh, r.data?.unit);
  return (
    <Card title={CLIMATE_TITLE} className={className} status={r.status} updatedAt={r.updatedAt} dense>
      <ClimateBody data={r.data} controls={controls} sensorsConfigured={card?.sensors.length ?? 0} />
    </Card>
  );
}

/** Card body (exported for tests). `controls` null = render without a controller (status only). */
export function ClimateBody({
  data,
  controls,
  sensorsConfigured = 0,
}: {
  data: ClimateData | null;
  controls: ClimateControls | null;
  sensorsConfigured?: number;
}) {
  if (!data) return <Skeleton lines={sensorsConfigured > 0 ? 3 : 2} />;
  const t = data.thermostat;
  return (
    <div className="scroll-y -mr-2 flex min-h-0 flex-col gap-2 pr-2" data-climate-body="">
      {t && <ThermostatSection t={t} unit={data.unit} canControl={data.controls && controls !== null} controls={controls} />}
      {controls?.state.error && (
        <div className="rounded-lg bg-rose-500/15 px-3 py-1.5 text-xs text-rose-100" role="alert">
          {controls.state.error}
        </div>
      )}
      {data.sensors.length > 0 && <SensorGrid sensors={data.sensors} />}
    </div>
  );
}

function PlaceholderRow({ label, text, tone }: { label: string; text: string; tone: 'missing' | 'offline' }) {
  return (
    <div
      className="glass-chip flex min-h-[44px] items-center gap-2.5 px-3"
      data-thermostat={tone}
      role="status"
    >
      <ThermoIcon size={20} className={tone === 'offline' ? 'shrink-0 text-amber-200/80' : 'shrink-0 text-white/35'} />
      <span className="min-w-0 flex-1 truncate text-[14px] text-white/75">{label}</span>
      <span className={`shrink-0 text-[13px] ${tone === 'offline' ? 'text-amber-200/90' : 'text-white/45'}`}>{text}</span>
    </div>
  );
}

const ACTION_TONE: Record<string, string> = {
  heating: 'text-orange-200',
  preheating: 'text-orange-200',
  cooling: 'text-sky-200',
  drying: 'text-sky-200',
  fan: 'text-white/60',
};

function ThermostatSection({
  t,
  unit,
  canControl,
  controls,
}: {
  t: ThermostatData;
  unit: string;
  canControl: boolean;
  controls: ClimateControls | null;
}) {
  if (t.status === 'missing') return <PlaceholderRow label={t.label} text="Thermostat not connected yet" tone="missing" />;
  if (t.status === 'unavailable') return <PlaceholderRow label={t.label} text="Thermostat offline" tone="offline" />;
  const ctl = controls?.controller ?? null;
  // Steppers follow the mode HA reports (heat / cool: one, heat_cool: two, off: none).
  const reported: Setpoint | null = ctl ? ctl.shown(t) : serverSetpoint(t);
  const mode = ctl ? ctl.shownMode(t) : t.hvac_mode;
  const gap = rangeGap(unit);
  // No setpoint taps while a mode change is in flight (the setpoint kind may change).
  const stepping = canControl && (ctl ? ctl.canStep(t) : false);
  const action = actionLabel(t.hvac_action);
  const preset = presetLabel(t.preset_mode);
  const setpoint: Setpoint | null = mode === 'off' || t.hvac_mode === 'off' ? null : reported;
  const dual = mode !== 'off' && setpoint?.kind === 'range';
  const humidity = t.current_humidity !== null && t.current_humidity !== undefined ? `${Math.round(t.current_humidity)}%` : null;
  const parts: Array<{ key: string; node: ReactNode }> = [];
  if (!dual) parts.push({ key: 'label', node: t.label });
  if (action) {
    parts.push({
      key: 'action',
      node: (
        <span className={ACTION_TONE[t.hvac_action ?? ''] ?? 'text-white/50'} data-action={t.hvac_action ?? ''}>
          {action}
        </span>
      ),
    });
  }
  if (!canControl && mode) parts.push({ key: 'mode', node: modeLabel(mode, t.hvac_modes) });
  return (
    <div className="flex flex-col gap-2" data-thermostat="ok" data-dual={dual ? 'true' : undefined} data-mode={mode ?? ''}>
      <div className={`flex min-h-[44px] items-center ${dual ? 'gap-1.5' : 'gap-2'}`} data-thermostat-row="">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-baseline gap-1">
            <span className={`${dual ? 'text-[24px]' : 'text-[34px]'} font-semibold leading-none tabular-nums text-white`} data-current="">
              {formatTemp(t.current_temperature)}
            </span>
            {t.current_temperature !== null && !dual && (
              <span className="text-[13px] font-medium text-white/45" data-unit="">
                {unit.replace('°', '')}
              </span>
            )}
            {humidity && (
              <span className="ml-0.5 flex shrink-0 items-center gap-0.5 text-[12px] tabular-nums text-sky-200/75" data-humidity="">
                <DropIcon size={11} />
                {humidity}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] leading-4 text-white/50">
            <span className="min-w-0 truncate">
              {parts.map((p, i) => (
                <span key={p.key}>
                  {i > 0 && ' · '}
                  {p.node}
                </span>
              ))}
            </span>
            {preset && (
              <span className="shrink-0 rounded-full bg-white/10 px-1.5 text-[10px] font-medium leading-4 text-white/65" data-preset="">
                {preset}
              </span>
            )}
          </div>
        </div>
        {setpoint?.kind === 'single' && (
          <Stepper
            label="Set to"
            value={setpoint.temperature}
            canControl={canControl}
            disabled={!stepping}
            atMin={setpoint.temperature <= t.min_temp}
            atMax={setpoint.temperature >= t.max_temp}
            onStep={(dir) => ctl?.stepSingle(dir)}
            what="temperature"
          />
        )}
        {setpoint?.kind === 'range' &&
          (['low', 'high'] as RangeEnd[]).map((end) => {
            const v = end === 'low' ? setpoint.low : setpoint.high;
            return (
              <Stepper
                key={end}
                label={end === 'low' ? 'Heat' : 'Cool'}
                value={v}
                canControl={canControl}
                disabled={!stepping}
                atMin={end === 'low' ? v <= t.min_temp : v - gap <= setpoint.low}
                atMax={end === 'low' ? v + gap >= setpoint.high : v >= t.max_temp}
                onStep={(dir) => ctl?.stepRange(end, dir)}
                what={end === 'low' ? 'heat setpoint' : 'cool setpoint'}
                narrow
              />
            );
          })}
        {!setpoint && mode === 'off' && <span className="shrink-0 text-[13px] text-white/45">Off</span>}
      </div>
      {canControl && t.hvac_modes.length > 0 && (
        <div className="flex gap-1.5" role="radiogroup" aria-label="Mode">
          {t.hvac_modes.map((m) => {
            const on = m === mode;
            return (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => ctl?.setMode(m)}
                className={`pressable flex min-h-[44px] min-w-0 flex-1 items-center justify-center rounded-xl px-1.5 text-[13px] font-medium ${
                  on ? 'border border-accent/50 bg-accent/25 text-white' : 'glass-chip text-white/60'
                }`}
              >
                <span className="truncate">{modeLabel(m, t.hvac_modes)}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Stepper({
  label,
  value,
  canControl,
  disabled = false,
  atMin,
  atMax,
  onStep,
  what,
  narrow = false,
}: {
  label: string;
  value: number;
  canControl: boolean;
  disabled?: boolean;
  atMin: boolean;
  atMax: boolean;
  onStep: (dir: 1 | -1) => void;
  what: string;
  narrow?: boolean;
}) {
  const btn =
    'pressable glass-chip flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-xl text-white/85 disabled:opacity-35';
  return (
    <div className={`flex shrink-0 items-center ${narrow ? 'gap-0.5' : 'gap-1'}`} data-stepper={what}>
      {canControl && (
        <button type="button" className={btn} aria-label={`Lower ${what}`} disabled={disabled || atMin} onClick={() => onStep(-1)}>
          <MinusIcon size={18} />
        </button>
      )}
      <div className={`${narrow ? 'w-[32px]' : 'w-[52px]'} text-center leading-none`}>
        <div className="text-[10px] font-semibold uppercase tracking-wide text-white/45">{label}</div>
        <div className={`${narrow ? 'text-[16px]' : 'text-[20px]'} mt-0.5 font-semibold tabular-nums text-white`} data-setpoint={what}>
          {formatTemp(value)}
        </div>
      </div>
      {canControl && (
        <button type="button" className={btn} aria-label={`Raise ${what}`} disabled={disabled || atMax} onClick={() => onStep(1)}>
          <PlusIcon size={18} />
        </button>
      )}
    </div>
  );
}

/** Pure: what a sensor cell shows (exported for tests). */
export function sensorView(s: ClimateSensorData): { value: string; note: string | null; dim: boolean; humidity: string | null } {
  if (s.status === 'missing') return { value: '—', note: 'Not connected', dim: true, humidity: null };
  if (s.status === 'unavailable') return { value: '—', note: 'Offline', dim: true, humidity: null };
  const humidity = s.humidity && s.humidity.status === 'ok' && s.humidity.value !== null ? `${Math.round(s.humidity.value)}%` : null;
  return { value: formatTemp(s.temperature), note: null, dim: s.temperature === null, humidity };
}

function SensorGrid({ sensors }: { sensors: ClimateSensorData[] }) {
  return (
    <ul className="grid grid-cols-2 gap-1.5" aria-label="Rooms">
      {sensors.map((s) => {
        const v = sensorView(s);
        return (
          <li
            key={s.entity_id}
            className="glass-chip flex min-h-[44px] min-w-0 flex-col justify-center px-2.5 py-1"
            data-sensor={s.status}
            aria-label={`${s.label}: ${v.note ?? v.value}${v.humidity ? `, humidity ${v.humidity}` : ''}`}
          >
            <span className="truncate text-[11px] leading-[14px] text-white/55">{s.label}</span>
            <span className="flex min-w-0 items-baseline gap-1.5 leading-5">
              <span className={`text-[16px] font-semibold tabular-nums ${v.dim ? 'text-white/30' : 'text-white'}`}>{v.value}</span>
              {v.note && (
                <span className={`truncate text-[11px] ${s.status === 'unavailable' ? 'text-amber-200/75' : 'text-white/40'}`}>{v.note}</span>
              )}
              {v.humidity && (
                <span className="flex shrink-0 items-center gap-0.5 text-[12px] tabular-nums text-sky-200/75">
                  <DropIcon size={11} />
                  {v.humidity}
                </span>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
