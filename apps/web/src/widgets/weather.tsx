import { Card, Empty, Skeleton } from '../components/Card';
import { DropIcon, WeatherIcon, WindIcon } from '../components/Icons';
import { demoWeather } from '../lib/demo';
import { conditionLabel, localDayKey, round, weekdayShort } from '../lib/format';
import type { UiConfig, WeatherData } from '../lib/types';
import { useResource } from '../lib/useResource';

export function WeatherWidget({ config, className }: { config: UiConfig; className?: string }) {
  const entity = config.weather?.entity_id;
  const r = useResource<WeatherData>('api/weather', {
    intervalMs: 10 * 60_000,
    entities: entity ? [entity] : [],
    fallback: demoWeather,
  });
  const w = r.data;
  const chips = w ? forecastChips(w, config.weather?.forecast === 'hourly') : [];

  return (
    <Card title="Weather" className={className} status={r.status} updatedAt={r.updatedAt}>
      {!w ? (
        <Skeleton lines={2} />
      ) : !w.available ? (
        <Empty>Weather unavailable</Empty>
      ) : (
        <div className="flex flex-1 flex-col justify-between gap-3">
          <div className="flex items-center gap-4">
            <WeatherIcon condition={w.condition} size={64} />
            <div className="min-w-0">
              <div className="text-[44px] font-semibold leading-none tabular-nums text-white">
                {round(w.temperature)}
                <span className="align-top text-2xl text-white/60">{w.temperatureUnit}</span>
              </div>
              <div className="mt-1 truncate text-sm text-white/70">{conditionLabel(w.condition)}</div>
            </div>
            <div className="ml-auto flex flex-col gap-1 text-xs text-white/60">
              {w.humidity !== null && (
                <span className="flex items-center gap-1">
                  <DropIcon size={14} /> {round(w.humidity)}%
                </span>
              )}
              {w.windSpeed !== null && (
                <span className="flex items-center gap-1">
                  <WindIcon size={14} /> {round(w.windSpeed)} {w.windSpeedUnit ?? ''}
                </span>
              )}
            </div>
          </div>
          <div className="grid grid-cols-5 gap-1.5">
            {chips.map((f) => (
              <div key={f.key} className="glass-chip flex flex-col items-center gap-0.5 py-2">
                <span className="text-[11px] font-medium text-white/60">{f.label}</span>
                <WeatherIcon condition={f.condition} size={28} />
                <span className="text-sm font-semibold tabular-nums text-white">
                  {f.high !== null ? `${round(f.high)}°` : f.low !== null ? `${round(f.low)}°` : '–'}
                </span>
                {f.high !== null && f.low !== null && (
                  <span className="text-[11px] tabular-nums text-white/45">{round(f.low)}°</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </Card>
  );
}

interface Chip {
  key: string;
  label: string;
  condition: string;
  high: number | null;
  low: number | null;
}

/**
 * Five forecast chips: hours when the config asks for hourly, otherwise one
 * chip per date from `daily` (merges twice_daily day/night periods), falling
 * back to the raw forecast for older payloads.
 */
function forecastChips(w: WeatherData, hourly: boolean): Chip[] {
  if (!hourly && w.daily && w.daily.length > 0) {
    const today = localDayKey(new Date());
    return w.daily
      .filter((d) => d.date >= today)
      .slice(0, 5)
      .map((d) => {
        const [y, m, day] = d.date.split('-').map(Number) as [number, number, number];
        return {
          key: d.date,
          label: weekdayShort(new Date(y, m - 1, day)),
          condition: d.condition ?? 'unknown',
          high: d.high,
          low: d.low,
        };
      });
  }
  return w.forecast.slice(0, 5).map((f) => {
    const d = new Date(f.datetime);
    return {
      key: f.datetime,
      label: hourly ? d.toLocaleTimeString(undefined, { hour: 'numeric' }) : weekdayShort(d),
      condition: f.condition,
      high: f.temperature,
      low: f.templow,
    };
  });
}
