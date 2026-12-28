import { Card, Empty, Skeleton } from '../components/Card';
import { DoorIcon, GarageIcon, LockIcon, ShieldIcon, ThermoIcon } from '../components/Icons';
import { demoHomeInfo } from '../lib/demo';
import type { HomeInfoData, HomeInfoItem, PersonInfo, UiConfig } from '../lib/types';
import { useResource } from '../lib/useResource';

export function homeInfoEntities(config: UiConfig): string[] {
  return [
    ...config.homeInfo,
    ...config.covers,
    ...config.locks,
    ...config.obstruction_sensors,
    ...config.telemetry_sensors,
    ...config.safety_sensors,
    ...config.persons,
  ].map((e) => e.entity_id);
}

function ItemIcon({ item }: { item: HomeInfoItem }) {
  const cls = item.attention ? 'text-amber-300' : 'text-emerald-300/90';
  if (item.domain === 'lock') return <LockIcon size={18} open={item.state !== 'locked'} className={cls} />;
  if (item.domain === 'cover') return <GarageIcon size={18} className={cls} />;
  if (item.domain === 'sensor') return <ThermoIcon size={18} className="text-sky-200" />;
  return <DoorIcon size={18} className={cls} />;
}

function StatusTile({ item }: { item: HomeInfoItem }) {
  return (
    <li className={`flex min-h-[44px] min-w-0 items-center gap-2 rounded-xl px-2.5 py-1 ${item.attention ? 'bg-amber-400/10' : 'glass-chip'}`}>
      <ItemIcon item={item} />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate text-[12px] text-white/55">{item.label}</span>
        <span className={`block truncate text-[14px] font-medium ${item.attention ? 'text-amber-200' : 'text-white/90'}`}>{item.display}</span>
      </span>
    </li>
  );
}

function SafetyTile({ items }: { items: HomeInfoItem[] }) {
  const alerts = items.filter((i) => i.attention);
  const ok = alerts.length === 0;
  return (
    <li
      className={`flex min-h-[44px] min-w-0 items-center gap-2 rounded-xl px-2.5 py-1 ${ok ? 'glass-chip' : 'bg-rose-500/15'}`}
      title={items.map((i) => `${i.label}: ${i.display}`).join('\n')}
    >
      <ShieldIcon size={18} className={ok ? 'text-emerald-300/90' : 'text-rose-300'} />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate text-[12px] text-white/55">Safety</span>
        <span className={`block truncate text-[14px] font-medium ${ok ? 'text-white/90' : 'text-rose-100'}`}>
          {ok ? 'All clear' : alerts.map((a) => `${a.label} ${a.display.toLowerCase()}`).join(', ')}
        </span>
      </span>
    </li>
  );
}

function Person({ p }: { p: PersonInfo }) {
  const initials = p.label
    .split(/\s+/)
    .map((w) => w.charAt(0))
    .join('')
    .slice(0, 2)
    .toUpperCase();
  return (
    <div className="flex min-w-0 items-center gap-1" title={`${p.label}: ${p.display}`}>
      <span
        className={`relative flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${
          p.home ? 'bg-emerald-400/20 text-emerald-100' : 'bg-white/10 text-white/55'
        }`}
      >
        {initials}
        <span
          className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-ink-900 ${
            p.home ? 'bg-emerald-400' : 'bg-white/30'
          }`}
        />
      </span>
      <span className="min-w-0 leading-tight">
        <span className="block truncate text-[12px] text-white/80">{p.label}</span>
        <span className="block truncate text-[11px] text-white/45">{p.display}</span>
      </span>
    </div>
  );
}

/**
 * Home status card: who's home, garage, locks, safety summary, telemetry and
 * any extra status tiles. Dinner tonight / family note live in the header.
 */
export function HomeInfoWidget({ config, className }: { config: UiConfig; className?: string }) {
  const r = useResource<HomeInfoData>('api/home-info', {
    intervalMs: 60_000,
    entities: homeInfoEntities(config),
    fallback: demoHomeInfo,
  });
  const d = r.data;
  const status: HomeInfoItem[] = d
    ? [
        ...d.garage.covers,
        ...d.garage.obstruction_sensors.filter((o) => o.attention),
        ...d.locks,
        ...d.items,
      ]
    : [];
  const empty =
    d && status.length + d.persons.length + d.telemetry_sensors.length + d.safety_sensors.length === 0;

  return (
    <Card title="Home" className={className} status={r.status} updatedAt={r.updatedAt}>
      {!d ? (
        <Skeleton lines={2} />
      ) : empty ? (
        <Empty>Nothing configured</Empty>
      ) : (
        <div className="scroll-y -mr-2 flex min-h-0 flex-1 flex-col gap-2 pr-2">
          {d.persons.length > 0 && (
            <div className={`grid gap-1.5 ${d.persons.length > 4 ? 'grid-cols-3' : 'grid-cols-4'}`}>
              {d.persons.map((p) => (
                <Person key={p.entity_id} p={p} />
              ))}
            </div>
          )}
          {(status.length > 0 || d.safety_sensors.length > 0) && (
            <ul className="grid grid-cols-2 gap-1.5">
              {status.map((item) => (
                <StatusTile key={item.entity_id} item={item} />
              ))}
              {d.safety_sensors.length > 0 && <SafetyTile items={d.safety_sensors} />}
            </ul>
          )}
          {d.telemetry_sensors.length > 0 && (
            <ul className="grid grid-cols-4 gap-1.5">
              {d.telemetry_sensors.map((t) => (
                <li key={t.entity_id} className="glass-chip flex min-w-0 flex-col items-center justify-center px-1 py-1.5 text-center">
                  <span className="max-w-full truncate text-[15px] font-semibold tabular-nums text-white">{t.display}</span>
                  <span className="max-w-full truncate text-[11px] text-white/50">{t.label}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}
